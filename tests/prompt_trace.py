"""Record a fixed, local Bash/Readline conversation. Never run SSH input."""
import json
import os
import pty
import select
import signal
import tempfile
import time

with tempfile.TemporaryDirectory() as home:
    child, fd = pty.fork()
    if child == 0:
        os.chdir(home)
        os.execve('/bin/bash', ['bash', '--noprofile', '--norc', '-i'], {
            'TERM': 'xterm-256color', 'HOME': home, 'HISTFILE': '/dev/null',
            'INPUTRC': '/dev/null', 'PATH': '/usr/bin:/bin', 'LC_ALL': 'C',
            'PS1': r'\[\e[32m\][lab@node ~]\[\e[0m\]$ ',
        })
    try:
        trace = []
        for keys, end in [
            (b'', b'$ '),
            (b'echo Tide-demo', b'Tide-demo'),
            (b'\r', b'$ '),
            (b'echo Ti', b'echo Ti'),
        ]:
            if keys:
                os.write(fd, keys)
            data = b''
            until = time.monotonic() + 3
            while not data.removesuffix(b'\x1b[K').endswith(end):
                if time.monotonic() > until:
                    raise RuntimeError(f'Bash PTY timeout step {len(trace)}: {data!r}')
                if select.select([fd], [], [], .25)[0]:
                    data += os.read(fd, 4096)
            trace.append([keys.hex(), data.hex()])
        print(json.dumps(trace))
    finally:
        os.kill(child, signal.SIGKILL)
        os.waitpid(child, 0)
        os.close(fd)
