"""Read Mach-O/ELF strings and verify Cocos XXTEA keys against IPA/APK scripts."""
import collections
import io
import pathlib
import re
import struct
import zipfile
import zlib

from package_codec import decrypt, unwrap
from package_layout import logical_path, runtime_script, game_asset, embedded_archive
from elf import parse_elf, elf_string_ranges
from macho import MAGICS, macho_slices, parse_macho


def binary_strings(data, name, scan_strings=True):
    """Only inspect string sections; random ciphertext is not a key candidate."""
    candidates, indicators, binaries = [], [], []

    def collect(native, sections, architecture, source, offset_kind, encrypted_ranges=()):
        for start, length in sections:
            for match in re.finditer(rb'(?<![^\x00])[^\x00]{1,256}\x00', native[start:start + length]):
                position = start + match.start()
                if any(position < high and position + len(match[0]) > low for low, high in encrypted_ranges):
                    continue
                raw = match[0][:-1]
                try:
                    value = raw.decode('utf8')
                except UnicodeError:
                    continue
                if not value.isprintable():
                    continue
                evidence = {'binary': name, 'architecture': architecture, 'offset': position, 'offsetKind': offset_kind, 'source': source}
                if re.search(r'xxtea|setXXTEAKey', value, re.I):
                    indicators.append({**evidence, 'algorithm': 'XXTEA'})
                if len(raw) <= 128:
                    priority = 0 if len(raw) == 16 else 1 if len(raw) == 32 else 2
                    candidates.append((priority, value, evidence))

    if data.startswith(b'\x7fELF'):
        parsed = parse_elf(data)
        binaries.append({'path': name, 'format': 'ELF', 'architecture': parsed['architecture'], 'bits': parsed['bits'], 'encrypted': False})
        if scan_strings:
            collect(data, elf_string_ranges(parsed), parsed['architecture'], 'ELF data section or readable load segment', 'ELF file-relative')
        return candidates, indicators, binaries
    for native in macho_slices(data):
        parsed = parse_macho(native)
        sections = [(row['offset'], row['bytes']) for row in parsed['sections'] if row['cstring']]
        binaries.append({'path': name, 'format': 'Mach-O', 'architecture': parsed['architecture'], 'bits': parsed['bits'], 'encrypted': parsed['encrypted']})
        if scan_strings:
            collect(native, sections, parsed['architecture'], 'Mach-O string section', 'Mach-O slice-relative', parsed['encryptedRanges'])
    return candidates, indicators, binaries


def script_text(data):
    if not data or b'\0' in data:
        return False
    try:
        text = data.decode('utf-8-sig')
    except UnicodeError:
        return False
    if any(ord(char) < 32 and char not in '\t\r\n' for char in text):
        return False
    return bool(re.search(r'\b(?:System\.register|function|var|let|const|require|import|export|window|globalThis|console|cc|jsb|module|exports|self)\b|["\']use strict["\']', text))


def scan_crypto(archive, layout, options=None):
    options = options or {}
    root, executable = layout['root'], layout['executable']
    maximum = options.get('maxFileBytes', 256 * 1024 * 1024)
    total_limit = options.get('maxTotalBytes', 2 * 1024 * 1024 * 1024)
    probe_limit = options.get('maxProbeBytes', 1024 * 1024)
    candidate_limit = options.get('maxKeyCandidates', 4096)
    work_limit = options.get('maxKeyWork', 12000000)
    for value in (maximum, total_limit, probe_limit, candidate_limit, work_limit):
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise ValueError('Crypto scan limits must be positive integers')
    report = {'version': 1, 'scope': 'Archive compression, native encryption headers and verified XXTEA scripts', 'algorithms': [], 'keys': [], 'binaries': [], 'binaryIndicators': [],
              'resourceEncodings': {}, 'verification': 'sampled', 'probes': [], 'coverage': list(layout['errors']),
              'scanBytes': 0, 'candidatesTested': 0, 'limits': {'maxFileBytes': maximum, 'maxTotalBytes': total_limit, 'maxProbeBytes': probe_limit, 'maxKeyCandidates': candidate_limit, 'maxKeyWork': work_limit}}
    entries = [entry for entry in archive.infolist() if not entry.is_dir() and entry.filename.startswith(root)]
    encodings = collections.Counter()
    pending, probes, nested_entries, prefixes = [], [], [], {}

    def read(entry, prefix=False):
        amount = min(entry.file_size, 64) if prefix else entry.file_size
        if (not prefix and amount > maximum) or report['scanBytes'] + amount > total_limit:
            report['coverage'].append({'file': logical_path(layout, entry.filename), 'kind': 'crypto-scan-limit', 'message': 'File exceeds crypto scan read limits'})
            return None
        try:
            with archive.open(entry) as stream:
                data = stream.read(amount)
        except (RuntimeError, NotImplementedError, zipfile.BadZipFile) as error:
            report['coverage'].append({'file': logical_path(layout, entry.filename), 'kind': 'archive-entry-unreadable', 'message': str(error)})
            return None
        report['scanBytes'] += len(data)
        return data

    for entry in entries:
        name = logical_path(layout, entry.filename)
        if name.endswith('.jsc') and runtime_script(layout, entry.filename):
            pending.append((entry.file_size, name, entry, None))
        if entry.flag_bits & 1:
            report['algorithms'].append({'algorithm': 'unknown', 'kind': 'zip-entry-encryption', 'status': 'header-detected', 'file': name})
            continue
        prefix = read(entry, True)
        if prefix is None:
            continue
        prefixes[entry.filename] = prefix
        encoding = 'gzip' if prefix.startswith(b'\x1f\x8b\x08') else 'wrapped-gzip' if prefix.startswith(b'\x04\x04') and b'\x1f\x8b\x08' in prefix else 'raw-or-unknown'
        encodings[encoding] += 1
        if embedded_archive(layout, entry.filename) and prefix.startswith(b'PK\x03\x04'):
            nested_entries.append(entry)
    for entry in nested_entries:
        data = read(entry)
        if data is None:
            continue
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as nested:
                sampled = 0
                for inner in sorted(nested.infolist(), key=lambda item: item.file_size):
                    if sampled >= 3:
                        break
                    if not inner.is_dir() and inner.filename.endswith('.jsc'):
                        name = '@embedded/' + logical_path(layout, entry.filename) + '/' + inner.filename
                        if inner.file_size <= min(maximum, probe_limit) and report['scanBytes'] + inner.file_size <= total_limit:
                            value = nested.read(inner)
                            report['scanBytes'] += len(value)
                            pending.append((len(value), name, None, value))
                            sampled += 1
                        else:
                            report['coverage'].append({'file': name, 'kind': 'crypto-probe-limit', 'message': 'Embedded script exceeds probe limits'})
        except (zipfile.BadZipFile, RuntimeError, NotImplementedError):
            report['coverage'].append({'file': logical_path(layout, entry.filename), 'kind': 'crypto-nested-zip', 'message': 'Embedded ZIP could not be read'})
    plain_scripts = []
    for size, name, entry, data in sorted(pending, key=lambda row: row[0]):
        if len(probes) >= 3:
            break
        if size > probe_limit:
            continue
        if data is None:
            data = read(entry)
        if data is None:
            continue
        try:
            data, encoding = unwrap(data, min(maximum, probe_limit))
        except (OSError, EOFError, ValueError, zlib.error):
            report['coverage'].append({'file': name, 'kind': 'crypto-probe-decode', 'message': 'Script wrapper could not be decoded within limits'})
            continue
        if script_text(data):
            plain_scripts.append(name)
        elif len(data) >= 8 and len(data) % 4 == 0:
            probes.append((name, data))
        else:
            report['coverage'].append({'file': name, 'kind': 'unknown-script-encoding', 'message': 'Script is neither recognized JavaScript nor standard XXTEA ciphertext'})
    report['resourceEncodings'] = dict(encodings)
    report['probes'] = [{'file': name, 'bytes': len(data)} for name, data in probes]
    if plain_scripts:
        report['algorithms'].append({'algorithm': 'none', 'kind': 'script-encryption', 'status': 'verified', 'files': plain_scripts})
    for encoding in ('gzip', 'wrapped-gzip'):
        if encodings[encoding]:
            report['algorithms'].append({'algorithm': encoding, 'kind': 'compression', 'status': 'header-detected', 'files': encodings[encoding]})
    tried, remaining, work = set(), set(name for name, _ in probes), 0
    limited = False
    def binary_priority(entry):
        name = entry.filename[len(root):]
        if layout['format'] == 'ipa':
            return (0 if name == executable else 1 if name.startswith('Frameworks/') else 2, name)
        parts = name.split('/')
        abi = {'arm64-v8a': 0, 'armeabi-v7a': 1, 'x86_64': 2, 'x86': 3}.get(parts[1] if len(parts) > 1 else '', 4)
        engine = bool(re.search(r'cocos|javascript|jsb|libgame', parts[-1], re.I))
        return (0 if name.startswith('lib/') and engine else 1 if name.startswith('lib/') else 2, abi, name)

    ordered = sorted(entries, key=binary_priority)
    for entry in ordered:
        prefix = prefixes.get(entry.filename)
        if not prefix or prefix[:4] not in (b'\x7fELF', *MAGICS):
            continue
        data = read(entry)
        if data is None:
            continue
        try:
            candidates, indicators, binaries = binary_strings(data, entry.filename[len(root):], bool(remaining) and not limited)
        except ValueError as error:
            report['coverage'].append({'file': entry.filename[len(root):], 'kind': 'native-parse', 'message': str(error)})
            continue
        report['binaries'].extend(binaries)
        report['binaryIndicators'].extend(indicators[:100])
        if any(binary['encrypted'] for binary in binaries):
            report['algorithms'].append({'algorithm': 'unknown', 'kind': 'native-encryption', 'status': 'header-detected', 'file': entry.filename[len(root):]})
            report['coverage'].append({'file': entry.filename[len(root):], 'kind': 'encrypted-native-code', 'message': 'Mach-O has encrypted ranges; those bytes are excluded from decoding and key discovery'})
        for _, key, evidence in sorted(candidates, key=lambda row: row[0]):
            effective = key.encode()[:16].ljust(16, b'\0')
            if effective in tried:
                continue
            if len(tried) >= candidate_limit:
                limited = True
                break
            validated = []
            for name, sample in probes:
                if name not in remaining:
                    continue
                cost = (len(sample) // 4) * (6 + 52 // (len(sample) // 4))
                if work + cost > work_limit:
                    limited = True
                    break
                tried.add(effective)
                work += cost
                try:
                    plain = decrypt(sample, key, maximum)
                except (OSError, EOFError, ValueError, zlib.error):
                    plain = None
                if script_text(plain):
                    validated.append(name)
            if validated:
                report['keys'].append({'algorithm': 'XXTEA', 'key': key, 'effectiveKeyHex': effective.hex(), 'evidence': evidence, 'validatedFiles': validated})
            remaining.difference_update(validated)
            if not remaining or limited:
                break
    report['candidatesTested'] = len(tried)
    if probes:
        report['algorithms'].append({'algorithm': 'XXTEA' if report['keys'] else 'unknown', 'kind': 'script-encryption', 'status': 'verified' if report['keys'] else 'unresolved', 'verifiedFiles': sorted(set(name for name, _ in probes) - remaining)})
    if limited:
        report['coverage'].append({'kind': 'key-search-limit', 'message': 'Candidate count or XXTEA work budget reached; discovery is incomplete'})
    if remaining:
        report['coverage'].append({'kind': 'key-unresolved', 'files': sorted(remaining), 'message': 'No verified embedded string key for these probes; custom encryption or runtime-constructed keys require separate analysis'})
    if pending and not probes and not plain_scripts:
        report['coverage'].append({'kind': 'no-usable-probe', 'message': 'No script could be tested within the supported formats and probe limits'})
    native_encrypted = any(row['kind'] in ('native-encryption', 'zip-entry-encryption') for row in report['algorithms'])
    report['keySource'] = 'binary' if report['keys'] else 'unresolved' if remaining or pending and not plain_scripts or native_encrypted else 'not-required' if plain_scripts else 'no-supported-scripts'
    return report


def public_crypto(report):
    """Comparison reports retain evidence and fingerprints, without storing keys."""
    import hashlib
    return {**report, 'keys': [{key: value for key, value in row.items() if key not in ('key', 'effectiveKeyHex')} | {'keySha256': hashlib.sha256(bytes.fromhex(row['effectiveKeyHex'])).hexdigest()} for row in report['keys']]}
