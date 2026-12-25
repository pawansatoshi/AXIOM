"""Provider-independent atomic backup of small state folders; restore only to a new destination."""
import argparse
import hashlib
import os
import shutil
import tempfile
from pathlib import Path

from .backup import pack, unpack


def save(folder, archive):
    folder, archive = Path(folder).resolve(), Path(archive).resolve()
    if not folder.is_dir() or archive.is_relative_to(folder):
        raise ValueError("source must be a directory and archive must be outside it")
    data = pack(folder)
    digest = hashlib.sha256(data).hexdigest()
    archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=archive.parent, delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            f.close()
            os.replace(temp, archive)
        finally:
            temp.unlink(missing_ok=True)
    return digest


def restore(archive, destination, digest):
    data = Path(archive).read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("backup checksum mismatch")
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=False)
    try:
        unpack(data, destination)
    except BaseException:
        shutil.rmtree(destination)
        raise


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="command", required=True)
    s = sub.add_parser("save")
    s.add_argument("folder")
    s.add_argument("archive")
    r = sub.add_parser("restore")
    r.add_argument("archive")
    r.add_argument("destination")
    r.add_argument("sha256")
    a = p.parse_args()
    if a.command == "save":
        print(save(a.folder, a.archive))
    else:
        restore(a.archive, a.destination, a.sha256)


if __name__ == "__main__":
    main()
