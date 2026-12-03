"""IPA/APK inventory worker. Reads JSON on stdin; never executes package code."""
import base64
import collections
import hashlib
import io
import json
import pathlib
import re
import struct
import sys
import zipfile
import zlib

from package_codec import decrypt, unwrap
from package_crypto import scan_crypto, public_crypto, script_text
from package_layout import detect_package, logical_path, game_asset, runtime_script, embedded_archive
from elf import elf_info
from macho import macho_info
from extract import extract_package


def sha(data):
    return hashlib.sha256(data).hexdigest()


def expand_uuid(value):
    base, separator, tail = value.partition('@')
    if len(base) not in (22, 23):
        return value
    prefix = 2 if len(base) == 22 else 5
    try:
        text = base[:prefix] + base64.b64decode(base[prefix:] + ('A' if prefix == 5 else '') + '===').hex()[:32 - prefix]
        if not re.fullmatch('[0-9a-fA-F]{32}', text):
            return value
        return '-'.join((text[:8], text[8:12], text[12:16], text[16:20], text[20:])) + (separator + tail if separator else '')
    except (ValueError, TypeError):
        return value


def native_info(data):
    return elf_info(data) if data.startswith(b'\x7fELF') else macho_info(data)


def category(name, layout, archive_name):
    if '/_CodeSignature/' in '/' + name or name.endswith('.mobileprovision') or layout['format'] == 'apk' and name.startswith('META-INF/'):
        return 'signing'
    if layout['executable'] and name == layout['executable']:
        return 'host-executable'
    if name.startswith('Frameworks/'):
        return 'framework'
    if name.startswith('PlugIns/'):
        return 'extension'
    if layout['format'] == 'apk' and archive_name.startswith('lib/') and name.endswith('.so'):
        return 'native-library'
    if layout['cocos'] and game_asset(layout, archive_name):
        suffix = pathlib.PurePosixPath(name).suffix.lower()
        if suffix in ('.png', '.jpg', '.jpeg', '.webp', '.astc', '.pvr', '.ktx', '.ktx2', '.pkm', '.etc', '.basis'):
            return 'game-image'
        return {'.ttf': 'game-font', '.otf': 'game-font', '.mp3': 'game-audio', '.wav': 'game-audio', '.ogg': 'game-audio', '.m4a': 'game-audio', '.atlas': 'spine-atlas', '.jsc': 'javascript', '.js': 'javascript'}.get(suffix, 'game-data')
    if layout['format'] == 'apk':
        if name.endswith('.dex'):
            return 'android-dex'
        if name.startswith('res/') or name in ('resources.arsc', 'AndroidManifest.xml'):
            return 'android-resource'
    return 'app-other'


def resource_type(name, data):
    suffix = pathlib.PurePosixPath(name).suffix.lower()
    if data.startswith((b'\x89PNG', b'\xff\xd8\xff', b'GIF87a', b'GIF89a')) or suffix in ('.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.heic', '.heif', '.avif', '.svg', '.ico', '.astc', '.pvr', '.ktx', '.ktx2', '.pkm', '.etc', '.basis'):
        return 'image'
    for kind, extensions in {'font': ('.ttf', '.otf', '.ttc', '.woff', '.woff2'),
                             'audio': ('.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.caf', '.aiff'),
                             'video': ('.mp4', '.mov', '.webm', '.m4v'),
                             'document': ('.pdf', '.html', '.txt', '.xml', '.json'),
                             'data': ('.dat', '.bin', '.pak', '.ucas', '.utoc', '.assetbundle', '.unity3d', '.uasset', '.atlas')}.items():
        if suffix in extensions:
            return kind
    return None


def inventory(spec, work, options):
    package_file = pathlib.Path(spec['file']).resolve()
    label = spec['label']
    maximum = options.get('maxFileBytes', 256 * 1024 * 1024)
    total_limit = options.get('maxTotalBytes', 2 * 1024 * 1024 * 1024)
    if any(not isinstance(value, int) or isinstance(value, bool) or value <= 0 for value in (maximum, total_limit)):
        raise ValueError('Inventory limits must be positive integers')
    records, scripts, errors, configs = [], [], [], []
    consumed = 0
    keys = [spec['scriptKey']] if spec.get('scriptKey') else []
    crypto = None
    (work / label).mkdir(parents=True, exist_ok=True, mode=0o700)
    print('Reading ' + label + ' package...', file=sys.stderr, flush=True)

    def save_script(name, data, encoding):
        if name.endswith('.jsc') and not script_text(data):
            plain = None
            for key in keys:
                try:
                    candidate = decrypt(data, key, maximum)
                except (OSError, EOFError, ValueError, zlib.error):
                    candidate = None
                if candidate is not None:
                    # A verified key also decrypts minified libraries containing
                    # literal control characters that are unsuitable as probes.
                    try:
                        candidate.decode('utf8')
                    except UnicodeError:
                        continue
                    plain = candidate
                    break
            if plain is None:
                errors.append({'file': name, 'kind': 'script-decode', 'message': 'Unsupported or encrypted script; no verified decoder/key is available'})
                return None
            data, encoding = plain, encoding + '+xxtea'
        try:
            data.decode('utf8')
        except UnicodeError:
            errors.append({'file': name, 'kind': 'script-decode', 'message': 'Decoded script is not UTF-8'})
            return None
        destination = work / label / (sha(name.encode()) + '.js')
        destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        destination.write_bytes(data)
        destination.chmod(0o600)
        scripts.append({'path': name, 'decodedFile': str(destination), 'bytes': len(data), 'sha256': sha(data), 'encoding': encoding})
        return data, encoding

    with zipfile.ZipFile(package_file) as archive:
        layout = detect_package(archive, maximum)
        root = layout['root']
        errors.extend(layout['errors'])
        if not keys:
            crypto = scan_crypto(archive, layout, options)
            keys = [row['key'] for row in crypto['keys']]
            consumed += crypto['scanBytes']
            print(label + ' key discovery: ' + str(len(keys)) + ' verified key(s).', file=sys.stderr, flush=True)
        for entry in archive.infolist():
            if entry.is_dir() or not entry.filename.startswith(root):
                continue
            name = logical_path(layout, entry.filename)
            if entry.file_size > maximum or consumed + entry.file_size > total_limit:
                errors.append({'file': name, 'kind': 'coverage-limit', 'message': 'File skipped due to configured unpack limits'})
                continue
            try:
                raw = archive.read(entry)
            except (RuntimeError, NotImplementedError, zipfile.BadZipFile) as error:
                errors.append({'file': name, 'kind': 'archive-entry-unreadable', 'message': str(error)})
                records.append({'path': name, 'archivePath': entry.filename, 'category': category(name, layout, entry.filename), 'bytes': entry.file_size, 'sha256': None, 'decodedSha256': None, 'encoding': 'unreadable'})
                continue
            consumed += len(raw)
            try:
                decoded, encoding = unwrap(raw, maximum)
            except (OSError, EOFError, ValueError, zlib.error):
                errors.append({'file': name, 'kind': 'resource-decode', 'message': 'Gzip wrapper could not be decoded'})
                decoded, encoding = raw, 'decode-failed'
            if runtime_script(layout, entry.filename):
                result = save_script(name, decoded, encoding)
                if result is not None:
                    decoded, encoding = result
            record = {'path': name, 'archivePath': entry.filename, 'category': category(name, layout, entry.filename), 'bytes': len(raw), 'sha256': sha(raw), 'decodedBytes': len(decoded), 'decodedSha256': sha(decoded), 'encoding': encoding}
            record['resourceType'] = resource_type(name, decoded)
            if record['category'] == 'app-other' and record['resourceType']:
                record['category'] = record['resourceType']
            if options.get('native', True):
                try:
                    native = native_info(raw)
                except ValueError as error:
                    errors.append({'file': name, 'kind': 'native-parse', 'message': str(error)})
                    native = None
                if native:
                    record['native'] = native
            records.append(record)
            if layout['cocos'] and game_asset(layout, entry.filename) and re.search(r'(?:^|/)(?:cc\.)?config(?:\.[^/]*)?\.json$', name):
                try:
                    configs.append((name, json.loads(decoded)))
                except (ValueError, UnicodeError):
                    errors.append({'file': name, 'kind': 'config-decode', 'message': 'Bundle config is not readable JSON'})
            if embedded_archive(layout, entry.filename) and zipfile.is_zipfile(io.BytesIO(raw)):
                with zipfile.ZipFile(io.BytesIO(raw)) as nested:
                    for inner in nested.infolist():
                        if inner.is_dir() or not inner.filename.endswith(('.jsc', '.js')):
                            continue
                        if inner.file_size > maximum or consumed + inner.file_size > total_limit:
                            errors.append({'file': '@embedded/' + inner.filename, 'kind': 'coverage-limit', 'message': 'Embedded script skipped due to unpack limits'})
                            continue
                        inner_name = '@embedded/' + name + '/' + inner.filename
                        try:
                            value = nested.read(inner)
                            consumed += len(value)
                            value, mode = unwrap(value, maximum)
                            save_script(inner_name, value, mode)
                        except (RuntimeError, NotImplementedError, zipfile.BadZipFile, ValueError, OSError, EOFError, zlib.error) as error:
                            errors.append({'file': inner_name, 'kind': 'embedded-script-decode', 'message': str(error)})
    names = collections.defaultdict(set)
    for file, config in configs:
        if not isinstance(config, dict):
            errors.append({'file': file, 'kind': 'config-layout', 'message': 'Unsupported Cocos config layout'})
            continue
        uuids = config.get('uuids', [])
        if not isinstance(uuids, list) or not isinstance(config.get('paths', {}), dict):
            errors.append({'file': file, 'kind': 'config-layout', 'message': 'Unsupported Cocos config layout'})
            continue
        bundle = config.get('name') or pathlib.PurePosixPath(file).parent.name
        for index, item in config.get('paths', {}).items():
            if not str(index).isdigit() or int(index) >= len(uuids) or not isinstance(item, list) or not item:
                continue
            value = expand_uuid(uuids[int(index)]).split('@')[0]
            names[value].add(bundle + '/' + item[0])
    for record in records:
        stem = pathlib.PurePosixPath(record['path']).name.split('.')[0].split('@')[0]
        record['resourceUuid'] = expand_uuid(stem) if layout['cocos'] else None
        record['resources'] = sorted(names.get(record['resourceUuid'], []))
    print('Read ' + label + ': ' + str(len(records)) + ' files, ' + str(len(scripts)) + ' decoded script files, ' + str(len(errors)) + ' coverage issues.', file=sys.stderr, flush=True)
    digest = sha(package_file.read_bytes())
    return {'label': label, 'file': str(package_file), 'fileSha256': digest, 'packageType': layout['format'],
            **({'ipa': str(package_file), 'ipaSha256': digest} if layout['format'] == 'ipa' else {}),
            'metadata': layout['metadata'], 'engines': layout['engines'], 'files': records, 'scripts': scripts, 'errors': errors,
            'crypto': public_crypto(crypto) if crypto else {'keySource': 'manual'}}


def main():
    request = json.load(sys.stdin)
    if request.get('command') == 'extract':
        with zipfile.ZipFile(request['file']) as archive:
            print(json.dumps(extract_package(archive, request['out'], request.get('options', {})), ensure_ascii=False))
        return
    if request.get('command') == 'inspect':
        work = pathlib.Path(request['work'])
        result = inventory({'file': request['file'], 'label': 'package'}, work, request.get('options', {}))
        print(json.dumps(result, ensure_ascii=False))
        return
    if request.get('command') == 'crypto-info':
        package_file = pathlib.Path(request['file']).resolve()
        with zipfile.ZipFile(package_file) as archive:
            options = request.get('options', {})
            layout = detect_package(archive, options.get('maxFileBytes', 256 * 1024 * 1024))
            result = scan_crypto(archive, layout, options)
        print(json.dumps({'file': str(package_file), 'packageType': layout['format'], 'metadata': layout['metadata'], 'engines': layout['engines'], **result}, ensure_ascii=False))
        return
    work = pathlib.Path(request['work'])
    work.mkdir(parents=True, exist_ok=True, mode=0o700)
    result = {side: inventory(request[side], work, request.get('options', {})) for side in ('left', 'right')}
    destination = work / 'inventory.json'
    destination.write_text(json.dumps(result, ensure_ascii=False), encoding='utf8')
    destination.chmod(0o600)
    print(str(destination))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, zipfile.BadZipFile, struct.error, RuntimeError, NotImplementedError) as error:
        print('Package inventory failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
