"""Extract original package entries after validating the complete output layout."""
import os
import pathlib
import shutil
import stat

from package_layout import detect_package


def extract_package(archive, destination, options):
    root = pathlib.Path(destination).absolute()
    if root.exists() or root.is_symlink():
        raise ValueError('Extraction output already exists: ' + str(root))
    maximum = options.get('maxFileBytes', 256 * 1024 * 1024)
    total_limit = options.get('maxTotalBytes', 2 * 1024 * 1024 * 1024)
    if any(not isinstance(value, int) or isinstance(value, bool) or value <= 0 for value in (maximum, total_limit)):
        raise ValueError('Extraction limits must be positive integers')
    layout = detect_package(archive, maximum)
    files, seen, total = [], set(), 0
    for entry in archive.infolist():
        name = entry.filename
        relative = pathlib.PurePosixPath(name)
        if not relative.parts or name.startswith('/') or '\\' in name or '..' in relative.parts or any(':' in part for part in relative.parts):
            raise ValueError('Unsafe archive path: ' + name)
        normalized = str(relative)
        if normalized in ('.', '') or normalized.casefold() in seen:
            raise ValueError('Duplicate or empty archive path: ' + name)
        seen.add(normalized.casefold())
        mode = entry.external_attr >> 16
        if stat.S_ISLNK(mode) or stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR):
            raise ValueError('Archive links or special files cannot be extracted: ' + name)
        if entry.flag_bits & 1:
            raise ValueError('ZIP-encrypted entry requires an unsupported password: ' + name)
        if entry.file_size > maximum or total + entry.file_size > total_limit:
            raise ValueError('Extraction exceeds configured size limits: ' + name)
        total += entry.file_size
        if not entry.is_dir():
            files.append((entry, relative))
    file_names = {str(relative).casefold() for _, relative in files}
    for normalized in seen:
        parents = pathlib.PurePosixPath(normalized).parents
        if any(str(parent) in file_names for parent in parents):
            raise ValueError('Archive file/directory path conflict: ' + normalized)
    root.mkdir(parents=True, mode=0o700)
    written = 0
    try:
        for entry in archive.infolist():
            if entry.is_dir():
                root.joinpath(*pathlib.PurePosixPath(entry.filename).parts).mkdir(parents=True, exist_ok=True, mode=0o700)
        for entry, relative in files:
            target = root.joinpath(*relative.parts)
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            remaining = entry.file_size
            with archive.open(entry) as source, target.open('xb') as output:
                while True:
                    chunk = source.read(min(1024 * 1024, remaining + 1))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    written += len(chunk)
                    if remaining < 0 or written > total_limit:
                        raise ValueError('Archive size differs from its directory entry')
                    output.write(chunk)
            if remaining:
                raise ValueError('Truncated archive entry: ' + entry.filename)
            os.chmod(target, 0o700 if entry.external_attr >> 16 & 0o111 else 0o600)
    except Exception:
        shutil.rmtree(root)
        raise
    return {'fileCount': len(files), 'bytes': written, 'directory': str(root), 'packageType': layout['format'], 'metadata': layout['metadata'], 'engines': layout['engines']}
