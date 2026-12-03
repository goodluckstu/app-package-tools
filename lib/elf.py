"""Bounded ELF32/ELF64 section and segment parsing for Android native libraries."""
import hashlib
import struct


def parse_elf(data):
    if data[:4] != b'\x7fELF':
        return None
    if len(data) < 16 or data[4] not in (1, 2) or data[5] not in (1, 2):
        raise ValueError('Unsupported or truncated ELF identification')
    wide, endian = data[4] == 2, '<' if data[5] == 1 else '>'
    header_format = endian + ('HHIQQQIHHHHHH' if wide else 'HHIIIIIHHHHHH')
    if len(data) < 16 + struct.calcsize(header_format):
        raise ValueError('Truncated ELF header')
    header = struct.unpack_from(header_format, data, 16)
    if header[0] not in (2, 3) or header[2] != 1:
        raise ValueError('Expected an ELF executable or shared library')
    phoff, shoff, phsize, phcount, shsize, shcount, names_index = header[4], header[5], *header[8:]
    section_format = endian + ('IIQQQQIIQQ' if wide else 'IIIIIIIIII')
    program_format = endian + ('IIQQQQQQ' if wide else 'IIIIIIII')
    section_bytes, program_bytes = struct.calcsize(section_format), struct.calcsize(program_format)

    def section(index):
        offset = shoff + index * shsize
        if shsize < section_bytes or offset + section_bytes > len(data):
            raise ValueError('ELF section table exceeds file bounds')
        return struct.unpack_from(section_format, data, offset)

    if shoff:
        zero = section(0)
        if shcount == 0:
            shcount = zero[5]
        if names_index == 0xffff:
            names_index = zero[6]
        if phcount == 0xffff:
            phcount = zero[7]
    if shcount > 65536 or phcount > 65536:
        raise ValueError('ELF header count exceeds supported limits')
    if shcount and (not shoff or shoff + shsize * shcount > len(data)):
        raise ValueError('ELF section table exceeds file bounds')
    if phcount and (phsize < program_bytes or phoff + phsize * phcount > len(data)):
        raise ValueError('ELF program table exceeds file bounds')
    names = b''
    if shcount and names_index:
        if names_index >= shcount:
            raise ValueError('Invalid ELF section name table index')
        row = section(names_index)
        if row[4] + row[5] > len(data):
            raise ValueError('ELF section name table exceeds file bounds')
        names = data[row[4]:row[4] + row[5]]
    sections = []
    for index in range(shcount):
        row = section(index)
        if row[1] not in (0, 8) and row[4] + row[5] > len(data):
            raise ValueError('ELF section exceeds file bounds')
        end = names.find(b'\0', row[0]) if row[0] < len(names) else -1
        name = names[row[0]:end].decode('utf8', errors='replace') if end >= 0 else ''
        sections.append({'name': name, 'type': row[1], 'flags': row[2], 'offset': row[4], 'bytes': row[5]})
    segments = []
    for index in range(phcount):
        row = struct.unpack_from(program_format, data, phoff + index * phsize)
        kind, flags, offset, length = (row[0], row[1], row[2], row[5]) if wide else (row[0], row[6], row[1], row[4])
        if offset + length > len(data):
            raise ValueError('ELF segment exceeds file bounds')
        segments.append({'type': kind, 'flags': flags, 'offset': offset, 'bytes': length})
    return {'architecture': {183: 'arm64', 40: 'arm', 62: 'x86_64', 3: 'x86'}.get(header[1], str(header[1])),
            'bits': 64 if wide else 32, 'endian': endian, 'sections': sections, 'segments': segments}


def elf_string_ranges(parsed):
    ranges = [(row['offset'], row['bytes']) for row in parsed['sections']
              if row['type'] == 1 and row['flags'] & 2 and not row['flags'] & 4]
    if not ranges:
        # Section headers can be stripped; readable, non-executable load segments
        # still contain native string constants.
        ranges = [(row['offset'], row['bytes']) for row in parsed['segments']
                  if row['type'] == 1 and row['flags'] & 4 and not row['flags'] & 1]
    return ranges


def elf_info(data):
    parsed = parse_elf(data)
    if not parsed:
        return None
    result = {'format': 'ELF', 'architecture': parsed['architecture'], 'bits': parsed['bits'],
              'uuid': None, 'buildId': None, 'encrypted': False, 'codeSection': None, 'sections': {}}
    for row in parsed['sections']:
        if row['type'] in (0, 8) or not row['name']:
            continue
        value = data[row['offset']:row['offset'] + row['bytes']]
        result['sections'][row['name']] = {'bytes': len(value), 'sha256': hashlib.sha256(value).hexdigest()}
        if row['name'] == '.text':
            result['codeSection'] = '.text'
        if row['type'] == 7:
            offset = 0
            while offset + 12 <= len(value):
                name_size, desc_size, kind = struct.unpack_from(parsed['endian'] + 'III', value, offset)
                name_start, desc_start = offset + 12, offset + 12 + ((name_size + 3) & ~3)
                end = desc_start + ((desc_size + 3) & ~3)
                if end > len(value):
                    break
                if kind == 3 and value[name_start:name_start + name_size].rstrip(b'\0') == b'GNU':
                    result['buildId'] = value[desc_start:desc_start + desc_size].hex()
                offset = end
    return result
