"""Mach-O 32/64-bit and universal binary parsing without executing native code."""
import hashlib
import struct

MAGICS = (b'\xce\xfa\xed\xfe', b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xce', b'\xfe\xed\xfa\xcf',
          b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf', b'\xbe\xba\xfe\xca', b'\xbf\xba\xfe\xca')


def macho_slices(data, depth=0):
    if depth > 4:
        raise ValueError('Nested universal Mach-O headers exceed limit')
    magic = data[:4]
    if magic in MAGICS[4:]:
        endian = '>' if magic in MAGICS[4:6] else '<'
        wide = magic in (MAGICS[5], MAGICS[7])
        if len(data) < 8:
            raise ValueError('Truncated universal Mach-O header')
        count = struct.unpack_from(endian + 'I', data, 4)[0]
        if count > 64:
            raise ValueError('Too many Mach-O architectures')
        for index in range(count):
            position = 8 + index * (32 if wide else 20)
            if position + (32 if wide else 20) > len(data):
                raise ValueError('Truncated universal Mach-O architecture table')
            row = struct.unpack_from(endian + ('iiQQII' if wide else 'iiIII'), data, position)
            if row[2] < 8 + count * (32 if wide else 20) or not row[3] or row[2] + row[3] > len(data):
                raise ValueError('Mach-O architecture exceeds file bounds')
            yield from macho_slices(data[row[2]:row[2] + row[3]], depth + 1)
    elif magic in MAGICS[:4]:
        yield data


def parse_macho(data):
    if data[:4] not in MAGICS[:4]:
        return None
    wide = data[:4] in (MAGICS[1], MAGICS[3])
    endian = '<' if data[:4] in MAGICS[:2] else '>'
    header_size = 32 if wide else 28
    if len(data) < header_size:
        raise ValueError('Truncated Mach-O header')
    cpu, subtype, _, count, command_size, _ = struct.unpack_from(endian + 'iiIIII', data, 4)
    if count > 10000 or header_size + command_size > len(data):
        raise ValueError('Mach-O load commands exceed file bounds')
    result = {'format': 'Mach-O', 'bits': 64 if wide else 32,
              'architecture': {0x100000c: 'arm64', 12: 'arm', 0x1000007: 'x86_64', 7: 'x86'}.get(cpu, str(cpu)),
              'cpuSubtype': subtype, 'uuid': None, 'encrypted': False, 'encryptedRanges': [], 'sections': []}
    position, end = header_size, header_size + command_size
    for _ in range(count):
        if position + 8 > end:
            raise ValueError('Truncated Mach-O load command')
        command, size = struct.unpack_from(endian + 'II', data, position)
        if size < 8 or position + size > end:
            raise ValueError('Invalid Mach-O load command bounds')
        if command == 0x1b and size >= 24:
            value = data[position + 8:position + 24].hex()
            result['uuid'] = '-'.join((value[:8], value[8:12], value[12:16], value[16:20], value[20:])).upper()
        elif command in (0x21, 0x2c) and size >= 20:
            start, length, cryptid = struct.unpack_from(endian + 'III', data, position + 8)
            if cryptid:
                result['encrypted'] = True
                result['encryptedRanges'].append((start, start + length))
        elif command in (1, 0x19):
            segment_wide = command == 0x19
            segment_size, section_size = (72, 80) if segment_wide else (56, 68)
            if size < segment_size:
                raise ValueError('Truncated Mach-O segment')
            section_count = struct.unpack_from(endian + 'I', data, position + (64 if segment_wide else 48))[0]
            if segment_size + section_count * section_size > size:
                raise ValueError('Mach-O section table exceeds load command')
            for index in range(section_count):
                row = struct.unpack_from(endian + ('16s16sQQIIIIIIII' if segment_wide else '16s16sIIIIIIIII'), data, position + segment_size + index * section_size)
                flags = row[8]
                if flags & 0xff in (1, 12, 18):
                    continue
                if row[4] + row[3] > len(data):
                    raise ValueError('Mach-O section exceeds file bounds')
                section_name = row[0].rstrip(b'\0').decode(errors='replace')
                segment_name = row[1].rstrip(b'\0').decode(errors='replace')
                result['sections'].append({'name': segment_name + '/' + section_name, 'offset': row[4], 'bytes': row[3], 'cstring': flags & 0xff == 2 or section_name == '__cstring'})
        position += size
    return result


def macho_info(data):
    if data[:4] not in MAGICS:
        return None
    slices = [(native, parse_macho(native)) for native in macho_slices(data)]
    slices.sort(key=lambda pair: {'arm64': 0, 'arm': 1, 'x86_64': 2, 'x86': 3}.get(pair[1]['architecture'], 4))
    if not slices:
        return None
    native, parsed = slices[0]
    return {**{key: value for key, value in parsed.items() if key not in ('sections', 'encryptedRanges')},
            'codeSection': '__TEXT/__text',
            'sections': {row['name']: {'bytes': row['bytes'], 'sha256': hashlib.sha256(native[row['offset']:row['offset'] + row['bytes']]).hexdigest()} for row in parsed['sections']}}
