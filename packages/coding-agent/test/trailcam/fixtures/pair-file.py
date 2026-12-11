"""Access only bounded regular files beneath a fixture directory held by the parent."""
import hashlib
import itertools
import os
import re
import stat
import sys

root, identity, op, name = sys.argv[1:]
parts = name.split('/')
if not parts or any(p in ('', '.', '..') for p in parts):
    sys.exit('invalid fixture-relative path')
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
parent = os.open(root, flags)
st = os.fstat(parent)
if identity != f'{st.st_dev}:{st.st_ino}':
    sys.exit('fixture root changed')
try:
    for part in parts[:-1]:
        if op == 'write':
            try:
                os.mkdir(part, 0o700, dir_fd=parent)
            except FileExistsError:
                pass
        child = os.open(part, flags, dir_fd=parent)
        os.close(parent)
        parent = child
    name = parts[-1]
    if op == 'months':
        fd = os.open(name, flags, dir_fd=parent)
        with os.scandir(fd) as entries:
            for i, entry in enumerate(itertools.islice(entries, 1025)):
                if i == 1024:
                    sys.exit('oversized sketch directory')
                if re.fullmatch(r'[0-9]{4}-(?:0[1-9]|1[0-2])\.md', entry.name):
                    if not entry.is_file(follow_symlinks=False):
                        sys.exit('invalid sketch file')
                    print(entry.name)
        sys.exit(0)
    if op == 'write':
        # Never truncate an existing link; replace the directory entry instead.
        temp = '.pair-' + os.urandom(16).hex()
        fd = os.open(temp, os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY, 0o600, dir_fd=parent)
        with os.fdopen(fd, 'wb') as out:
            out.write(sys.stdin.buffer.read())
        os.replace(temp, name, src_dir_fd=parent, dst_dir_fd=parent)
        sys.exit(0)
    if op == 'sha256' and parts == ['.trailcam', 'essence', 'sketchbook', 'current.md']:
        target = os.readlink(name, dir_fd=parent)
        if not re.fullmatch(r'[0-9]{4}-(?:0[1-9]|1[0-2])\.md', target):
            sys.exit('invalid legacy current-month link')
        name = target
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
except FileNotFoundError:
    if op != 'exists':
        raise
    print('no')
    sys.exit(0)
with os.fdopen(fd, 'rb') as f:
    st = os.fstat(fd)
    limit = 16_384 if op == 'receipt' else 1_048_576
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > limit:
        sys.exit('expected a bounded private regular file')
    if op == 'age':
        os.utime(fd, ns=(1_000_000_000, st.st_mtime_ns))
    elif op == 'atime':
        print(st.st_atime_ns // 1_000_000)
    elif op == 'exists':
        print('yes')
    elif op in ('read', 'receipt', 'sha256'):
        data = f.read(limit + 1)
        if len(data) > limit:
            sys.exit('fixture file grew beyond size limit')
        if op == 'sha256':
            print(hashlib.sha256(data).hexdigest())
        else:
            sys.stdout.buffer.write(data)
    else:
        sys.exit('invalid fixture operation')
