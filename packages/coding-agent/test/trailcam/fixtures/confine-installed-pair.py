"""Restrict installed programs to the runtime, the packed pair, and disposable fixture data.

The release runner independently isolates network, process and filesystem namespaces.
The guard narrows the candidate's access further inside that environment.
"""
import argparse
import ctypes
import json
import os
import platform
import sys
import sysconfig

parser = argparse.ArgumentParser()
parser.add_argument('--write', action='append', default=[])
parser.add_argument('--write-id', nargs=2, action='append', default=[], metavar=('PATH', 'DEV:INO'))
parser.add_argument('--read', action='append', default=[])
parser.add_argument('command', nargs=argparse.REMAINDER)
options = parser.parse_args()
command = options.command[1:] if options.command[:1] == ['--'] else []
pins = dict(options.write_id)
writable = [*options.write, *pins]
if not writable or not command or not all(os.path.isabs(p) for p in [*options.read, *writable, command[0]]):
    parser.error('expected absolute paths and -- /absolute/program [args]')
read = [*options.read, sys.executable, '/usr/bin/env', '/bin/bash', '/bin/sh',
        '/usr/share/terminfo', '/usr/share/zoneinfo', '/dev/null', '/dev/tty',
        '/dev/random', '/dev/urandom', '/etc/localtime', sysconfig.get_path('stdlib')]
# Never re-resolve a candidate-writable path and then authorize its new target.
def open_root(path):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY | os.O_CLOEXEC
    fd = os.open('/', flags)
    for part in path.split('/')[1:]:
        if part in ('', '.', '..'):
            sys.exit('invalid writable root')
        child = os.open(part, flags, dir_fd=fd)
        os.close(fd)
        fd = child
    st = os.fstat(fd)
    if path in pins and pins[path] != f'{st.st_dev}:{st.st_ino}':
        sys.exit('writable root changed')
    return fd

roots = {p: open_root(p) for p in writable}
if sys.platform == 'darwin':
    read += ['/System/Library', '/usr/lib', '/usr/share/locale']
    def rules(paths):
        return ' '.join(('(subpath ' if os.path.isdir(p) else '(literal ') +
                        json.dumps(p if p in roots else os.path.realpath(p)) + ')' for p in paths if os.path.exists(p))
    policy = ('(version 1)(allow default)(deny file-read-data)(deny file-write*)'
              f'(allow file-read-data {rules(read + writable)})(allow file-write* '
              f'{rules(writable + ["/dev/null", "/dev/tty"])})')
    os.execv('/usr/bin/sandbox-exec', ['sandbox-exec', '-p', policy, *command])
if sys.platform == 'linux':
    # JSC's allocator consults its own mappings when reserving the VM's address space. A /proc/self rule
    # binds to this guard's pid only, so a Bun child (the CLI's worker daemon) would abort without its own
    # /proc/<pid>. Landlock still refuses ptrace-mode reads (environ, mem, maps) of processes outside the sandbox.
    read += ['/proc', '/sys/kernel/mm/transparent_hugepage/enabled', '/sys/devices/system/cpu/online']
if sys.platform != 'linux' or platform.machine() not in ('x86_64', 'aarch64'):
    sys.exit('Installed-pair gate requires macOS sandbox-exec or Linux x86_64/aarch64 Landlock ABI >= 3')
read += [p for p in ('/lib/' + sysconfig.get_config_var('MULTIARCH'), '/lib64', '/etc/ld.so.cache',
                     '/usr/lib/locale') if os.path.exists(p)]
lib = ctypes.CDLL(None, use_errno=True)


def call(f, *args):
    result = f(*args)
    if result < 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
    return result


# linux/uapi/linux/landlock.h; ABI 3 includes REFER and TRUNCATE.
execute, write_file, read_file, read_dir = 1, 2, 4, 8
access = (1 << 15) - 1
if call(lib.syscall, 444, 0, 0, 1) < 3:
    sys.exit('Landlock ABI >= 3 required')
attr = ctypes.c_uint64(access)
fd = call(lib.syscall, 444, ctypes.byref(attr), ctypes.sizeof(attr), 0)


class PathRule(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('access', ctypes.c_uint64), ('parent', ctypes.c_int32)]


# The engine opens ancestor directories to inspect their ownership and ACLs. Directory
# names are visible inside the outer minimal mount namespace; unlisted file contents are not.
for path, rights in [('/', read_dir)] + [(p, access) for p in writable] + [(p, execute | read_file | read_dir) for p in read] + [('/dev/null', write_file), ('/dev/tty', write_file)]:
    if path not in roots and not os.path.exists(path):
        continue
    if path not in roots and not os.path.isdir(path):
        rights &= execute | read_file | write_file
    parent = roots[path] if path in roots else os.open(path, os.O_PATH | os.O_CLOEXEC)
    call(lib.syscall, 445, fd, 1, ctypes.byref(PathRule(rights, parent)), 0)
    os.close(parent)
call(lib.prctl, 38, 1, 0, 0, 0)  # PR_SET_NO_NEW_PRIVS
call(lib.syscall, 446, fd, 0)
os.close(fd)
os.execv(command[0], command)
