"""Cocos compression and XXTEA decoding shared by inventory and key discovery."""
import gzip
import io
import struct


def unwrap(data, limit):
    start = 0 if data.startswith(b'\x1f\x8b\x08') else data[:64].find(b'\x1f\x8b\x08') if data.startswith(b'\x04\x04') else -1
    if start < 0:
        return data, 'raw'
    with gzip.GzipFile(fileobj=io.BytesIO(data[start:])) as stream:
        result = stream.read(limit + 1)
    if len(result) > limit:
        raise ValueError('Decoded file exceeds maxFileBytes')
    return result, 'gzip' if start == 0 else 'wrapped-gzip'


def decrypt(data, key, limit):
    if not key or len(data) < 8 or len(data) % 4:
        return None
    values = list(struct.unpack('<%dI' % (len(data) // 4), data))
    keys = struct.unpack('<4I', key.encode()[:16].ljust(16, b'\0'))
    count = len(values)
    delta, mask = 0x9e3779b9, 0xffffffff
    total = (6 + 52 // count) * delta & mask
    y = values[0]
    while total:
        e = total >> 2 & 3
        for p in range(count - 1, -1, -1):
            z = values[p - 1] if p else values[count - 1]
            mx = (((z >> 5 ^ y << 2) + (y >> 3 ^ z << 4)) ^ ((total ^ y) + (keys[(p & 3) ^ e] ^ z))) & mask
            values[p] = (values[p] - mx) & mask
            y = values[p]
        total = total - delta & mask
    size = values[-1]
    maximum = (count - 1) * 4
    if not maximum - 3 <= size <= maximum or size > limit:
        return None
    return unwrap(struct.pack('<%dI' % count, *values)[:size], limit)[0]
