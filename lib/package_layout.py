"""Generic package metadata and optional engine-specific logical asset paths."""
import json
import plistlib
import re
import struct
import zlib
import zipfile
import xml.etree.ElementTree as ET
from package_codec import unwrap


def with_profile(archive, layout, maximum):
    entries = [entry for entry in archive.infolist() if entry.filename.startswith(layout['root'])]
    names = [entry.filename[len(layout['root']):] for entry in entries]
    signals = {
        'cocos': r'(?:^|/)(?:libcocos[^/]*\.so|cocos-js|cocos2d-js|cocos\.framework)(?:/|$)',
        'unity': r'(?:^|/)(?:libunity\.so|libil2cpp\.so|UnityFramework\.framework|assets/bin/Data|Data/Managed)(?:/|$)',
        'unreal': r'(?:^|/)(?:libUE4\.so|libUnreal\.so)|\.(?:pak|ucas|utoc)$',
        'flutter': r'(?:^|/)(?:libflutter\.so|flutter_assets)(?:/|$)',
        'react-native': r'(?:^|/)(?:index\.android\.bundle|main\.jsbundle)$'
    }
    engines = [{'name': engine, 'evidence': [name for name in names if re.search(pattern, name)][:5]}
               for engine, pattern in signals.items() if any(re.search(pattern, name) for name in names)]
    if not any(row['name'] == 'cocos' for row in engines):
        probes = [entry for entry in entries if re.search(r'(?:^|/)(?:cc\.)?config(?:\.[^/]*)?\.json$', entry.filename)]
        for entry in probes[:4]:
            if entry.file_size > min(maximum, 256 * 1024) or entry.flag_bits & 1:
                continue
            try:
                data, _ = unwrap(archive.read(entry), min(maximum, 256 * 1024))
                config = json.loads(data)
                if isinstance(config, dict) and isinstance(config.get('uuids'), list) and isinstance(config.get('paths'), dict):
                    engines.append({'name': 'cocos', 'evidence': [entry.filename[len(layout['root']):]]})
                    break
            except (ValueError, OSError, EOFError, UnicodeError, zlib.error, RuntimeError, NotImplementedError, zipfile.BadZipFile):
                continue
    return {**layout, 'engines': engines, 'cocos': any(row['name'] == 'cocos' for row in engines)}


def android_manifest(data):
    android = '{http://schemas.android.com/apk/res/android}'
    if data.startswith(b'\xef\xbb\xbf'):
        data = data[3:]
    if data.lstrip().startswith(b'<'):
        root = ET.fromstring(data)
        attrs = {key.removeprefix(android): value for key, value in root.attrib.items()}
        application = root.find('application')
        label = application.get(android + 'label') if application is not None else None
        return attrs, label
    if len(data) < 8 or struct.unpack_from('<H', data)[0] != 3:
        raise ValueError('Unsupported AndroidManifest.xml encoding')
    _, header_size, total = struct.unpack_from('<HHI', data)
    if header_size < 8 or total > len(data) or total < header_size:
        raise ValueError('Invalid Android binary XML bounds')
    strings, attrs, label, offset = [], {}, None, header_size

    def text(index):
        if index >= len(strings):
            raise ValueError('Invalid Android binary XML string index')
        return strings[index]

    while offset + 8 <= total:
        kind, size, length = struct.unpack_from('<HHI', data, offset)
        end = offset + length
        if size < 8 or length < size or end > total:
            raise ValueError('Invalid Android binary XML chunk')
        if kind == 1:
            if size < 28:
                raise ValueError('Truncated Android string pool')
            count, _, flags, start, _ = struct.unpack_from('<IIIII', data, offset + 8)
            if offset + size + count * 4 > end or start < size + count * 4 or start > length:
                raise ValueError('Invalid Android string pool bounds')

            def read_length(position, wide):
                step, mask = (2, 0x8000) if wide else (1, 0x80)
                if position + step > end:
                    raise ValueError('Truncated Android string length')
                value = int.from_bytes(data[position:position + step], 'little')
                position += step
                if value & mask:
                    if position + step > end:
                        raise ValueError('Truncated Android string length')
                    value = ((value & (mask - 1)) << (16 if wide else 8)) | int.from_bytes(data[position:position + step], 'little')
                    position += step
                return value, position

            strings = []
            for index in range(count):
                position = offset + start + struct.unpack_from('<I', data, offset + size + index * 4)[0]
                length_chars, position = read_length(position, not flags & 0x100)
                if flags & 0x100:
                    length_chars, position = read_length(position, False)
                    byte_length, encoding = length_chars, 'utf8'
                else:
                    byte_length, encoding = length_chars * 2, 'utf-16le'
                if position + byte_length > end:
                    raise ValueError('Android string exceeds string pool')
                strings.append(data[position:position + byte_length].decode(encoding))
        elif kind == 0x102:
            base = offset + size
            if size < 16 or base + 20 > end:
                raise ValueError('Truncated Android element')
            tag = text(struct.unpack_from('<I', data, base + 4)[0])
            start, stride, count = struct.unpack_from('<HHH', data, base + 8)
            if stride < 20 or base + start + stride * count > end:
                raise ValueError('Invalid Android attribute bounds')
            found = {}
            for index in range(count):
                position = base + start + stride * index
                _, name, raw, _, _, value_type, value = struct.unpack_from('<IIIHBBI', data, position)
                if raw != 0xffffffff:
                    value = text(raw)
                elif value_type == 3:
                    value = text(value)
                elif value_type == 1:
                    value = '@0x%08x' % value
                elif value_type == 18:
                    value = 'true' if value else 'false'
                else:
                    value = str(value)
                found[text(name)] = value
            if tag == 'manifest':
                attrs = found
            elif tag == 'application':
                label = found.get('label')
        offset = end
    return attrs, label


def detect_package(archive, maximum=256 * 1024 * 1024):
    names = set(archive.namelist())
    roots = [name[:-len('Info.plist')] for name in names if re.fullmatch(r'Payload/[^/]+\.app/Info\.plist', name)]
    if len(roots) == 1 and 'AndroidManifest.xml' not in names:
        root = roots[0]
        if archive.getinfo(root + 'Info.plist').file_size > maximum:
            raise ValueError('Info.plist exceeds maxFileBytes')
        info = plistlib.loads(archive.read(root + 'Info.plist'))
        return with_profile(archive, {'format': 'ipa', 'root': root, 'executable': info.get('CFBundleExecutable', ''),
                'metadata': {**{key: info.get(key) for key in ('CFBundleDisplayName', 'CFBundleIdentifier', 'CFBundleShortVersionString', 'CFBundleVersion', 'CFBundleExecutable', 'MinimumOSVersion', 'DTSDKName')},
                             'packageId': info.get('CFBundleIdentifier'), 'version': info.get('CFBundleShortVersionString'), 'versionCode': info.get('CFBundleVersion'), 'displayName': info.get('CFBundleDisplayName')}, 'errors': []}, maximum)
    if not roots and 'AndroidManifest.xml' in names:
        errors, attrs, label = [], {}, None
        try:
            if archive.getinfo('AndroidManifest.xml').file_size > maximum:
                raise ValueError('AndroidManifest.xml exceeds maxFileBytes')
            attrs, label = android_manifest(archive.read('AndroidManifest.xml'))
        except (ValueError, UnicodeError, struct.error, ET.ParseError, RuntimeError, NotImplementedError, zipfile.BadZipFile) as error:
            errors.append({'file': 'AndroidManifest.xml', 'kind': 'manifest-metadata', 'message': str(error)})
        return with_profile(archive, {'format': 'apk', 'root': '', 'executable': '', 'metadata': {'packageId': attrs.get('package'), 'version': attrs.get('versionName'), 'versionCode': attrs.get('versionCode'), 'displayName': label}, 'errors': errors}, maximum)
    raise ValueError('Expected an IPA with exactly one Payload/*.app/Info.plist, or an APK with AndroidManifest.xml')


def logical_path(layout, archive_name):
    name = archive_name[len(layout['root']):]
    return name[len('assets/'):] if layout['format'] == 'apk' and layout['cocos'] and name.startswith('assets/') else name


def game_asset(layout, archive_name):
    return archive_name[len(layout['root']):].startswith('assets/')


def runtime_script(layout, archive_name):
    name = logical_path(layout, archive_name)
    return name.endswith(('.js', '.jsc', '.mjs', '.cjs', '.jsbundle')) or name.endswith('/index.android.bundle')


def embedded_archive(layout, archive_name):
    return '/' not in logical_path(layout, archive_name) or game_asset(layout, archive_name)
