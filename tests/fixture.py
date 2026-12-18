"""Disposable SSH server on loopback only. Never executes shell input."""
from pathlib import Path
import paramiko, tempfile, os, socket, sys, json, secrets, threading, time, logging
logging.getLogger('paramiko').setLevel(logging.CRITICAL)
root = tempfile.TemporaryDirectory(prefix='tideterm-fixture-')
path = Path(root.name)
host = paramiko.RSAKey.generate(2048)
client = paramiko.RSAKey.generate(2048)
client.write_private_key_file(str(path/'test.pem'))
password = secrets.token_hex(12)
count = 0
silence=False
probes=0
shell_data = bytearray()
trace = []
native = False
theme = False
lag = False
native_bytes = bytearray()
requests = []
transports = []
reject_new = False
accepted = 0
rejected = 0

sandbox = path/'remote'
sandbox.mkdir()
(sandbox/'资料').mkdir()

atomic_supported=True
monitor_supported=True
slow_files=False
file_delay=.015
stall_files=False
read_offsets=[]
write_offsets=[]
class FileHandle(paramiko.SFTPHandle):
    def read(self,offset,length):
        if len(read_offsets)<3:read_offsets.append(offset)
        if stall_files:
            for _ in range(100):
                if not stall_files:break
                time.sleep(.04)
        if slow_files:time.sleep(file_delay)
        return super().read(offset,length)
    def write(self,offset,data):
        if len(write_offsets)<3:write_offsets.append(offset)
        if slow_files:time.sleep(file_delay)
        return super().write(offset,data)
class AtomicServer(paramiko.SFTPServer):
    def _send_server_version(self):
        _, data = self._read_packet()
        msg = paramiko.Message()
        msg.add_int(3)
        if atomic_supported:
            msg.add_string("posix-rename@openssh.com")
            msg.add_string("1")
        self._send_packet(paramiko.sftp.CMD_VERSION, msg)
        return int.from_bytes(data[:4], "big")

class Remote(paramiko.SFTPServerInterface):
    modes={}
    def chattr(self,name,attr):
        if attr.st_mode is None:return paramiko.SFTP_FAILURE
        self.modes[str(self.local(name))]=attr.st_mode&0o777
        return paramiko.SFTP_OK

    def rmdir(self,name):
        try:
            self.local(name).rmdir()
            return paramiko.SFTP_OK
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)

    def mkdir(self,name,attr):
        try:
            self.local(name).mkdir()
            return paramiko.SFTP_OK
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)

    def posix_rename(self,old,new):
        self.local(old).replace(self.local(new))
        return paramiko.SFTP_OK

    def remove(self,name):
        self.local(name).unlink()
        return paramiko.SFTP_OK

    def local(self, name):
        target = (sandbox / self.canonicalize(name).lstrip('/')).resolve()
        if not target.is_relative_to(sandbox):
            raise PermissionError(13, 'outside fixture')
        return target

    def list_folder(self, name):
        if native:hint_requests.append("paths")
        try:
            return [paramiko.SFTPAttributes.from_stat(p.stat(), p.name) for p in self.local(name).iterdir()]
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)

    def stat(self, name):
        try:
            target=self.local(name)
            attr=paramiko.SFTPAttributes.from_stat(target.stat())
            if str(target) in self.modes:attr.st_mode=(attr.st_mode&~0o777)|self.modes[str(target)]
            return attr
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)
    lstat = stat

    def open(self, name, flags, attr):
        try:
            fd = os.open(self.local(name), flags | getattr(os, 'O_BINARY', 0))
            h = FileHandle(flags)
            if flags & os.O_WRONLY:
                h.writefile = os.fdopen(fd, 'wb', buffering=0)
            else:
                h.readfile = os.fdopen(fd, 'rb', buffering=0)
            return h
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)

    def rename(self, old, new):
        try:
            dst = self.local(new)
            if dst.exists(): return paramiko.SFTP_FAILURE
            self.local(old).rename(dst)
            return paramiko.SFTP_OK
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)

allowed=None
forwarded=0
def bridge(channel,port):
    try:
        with socket.create_connection(('127.0.0.1',port),timeout=4) as test_endpoint:
            test_endpoint.settimeout(None)
            def copy(src,dst,done):
                try:
                    while data:=src.recv(16384): dst.sendall(data)
                except (OSError,EOFError): pass
                finally:
                    try: done()
                    except (OSError,EOFError): pass
            a=threading.Thread(target=copy,args=(channel,test_endpoint,lambda:test_endpoint.shutdown(socket.SHUT_WR)),daemon=True)
            a.start()
            copy(test_endpoint,channel,channel.shutdown_write)
            a.join(2)
    finally: channel.close()

def extra_channels(t,server):
    while t.is_active():
        ch=t.accept(.2)
        if ch and ch.chanid in server.direct:
            threading.Thread(target=bridge,args=(ch,server.direct.pop(ch.chanid)),daemon=True).start()

deployments=0
actions=[]
def respond(channel,out=b'',err=b'',status=0):
    try:
        time.sleep(.03)
        if out:channel.sendall(out)
        if err:channel.sendall_stderr(err)
        if status is not None:channel.send_exit_status(status)
        channel.shutdown_write()
    except (OSError,EOFError):pass
    finally:channel.close()

def deployment(channel):
    # Check fixed test payloads. Never interpret shell code received from the client.
    global deployments
    body=b''
    while part:=channel.recv(32768):body+=part
    deployments+=1
    if body==b'printf ok\n':respond(channel,b'deployed OK')
    elif body==b'exit 7\n':respond(channel,b'',b'fixture failed',7)
    elif body==b'sleep 8\n':
        time.sleep(8)
        respond(channel)
    else:respond(channel,b'',b'unknown input',95)

def manager(command):
    container=b'a'*64
    unit=b'orders.service'
    if command==b"docker ps -a --no-trunc --format '{{.ID}}\\t{{.Names}}\\t{{.State}}\\t{{.Image}}'":
        return container+b'\torders\trunning\tapp:1.0\nbad\tunsupported\tx\tx\n'
    if command==b'LC_ALL=C SYSTEMD_COLORS=0 systemctl list-units --type=service --all --no-legend --no-pager --plain --full':
        return unit+b' loaded active running Test fixture\nbad+item.service loaded inactive stop Other\n'
    if command in [b'docker logs --tail 80 '+container,b'journalctl --no-pager -n 80 -u '+unit]:
        return b'line 1: fixture logs'
    for operation in (b'start',b'stop',b'restart'):
        if command in [b'docker '+operation+b' '+container,b'systemctl --no-ask-password '+operation+b' '+unit]:
            actions.append(operation.decode())
            return b''
    return None

samples=0
hint_requests=[]
deny_hints=False
hint_delay=0
echo_delay=0
def delayed_hint(channel,results,delay):
    time.sleep(delay)
    if not channel.closed:respond(channel,results)
class Server(paramiko.ServerInterface):
    def check_channel_exec_request(self, channel, command):
        if command==b'sh -se':
            threading.Thread(target=deployment,args=(channel,),daemon=True).start()
            return True
        if command.startswith(b"/bin/sh -c 'LC_ALL=C; export LC_ALL; IFS=:;"):
            hint_requests.append('commands')
            threading.Thread(target=delayed_hint,args=(channel,b'docker\ntide-remote-tool\ntide-remote-tool\ntide-remote;unsafe\nbad\x1b[2J\n',hint_delay),daemon=True).start()
            return True
        if command==b"docker ps -a --format '{{.Names}}\\t{{.State}}'":
            hint_requests.append('containers')
            threading.Thread(target=respond,args=(channel,b'api-live\trunning\napi-old\texited\napi-pause\tpaused\napi-no;run\trunning\n'),daemon=True).start()
            return True
        if command==b"LC_ALL=C SYSTEMD_COLORS=0 systemctl --no-pager --no-legend --plain --full list-units --type=service --all":
            hint_requests.append('services')
            data=b'orders.service loaded active running Orders\norders-worker@1.service loaded inactive dead Worker\nord;err.service loaded active running\nord.socket loaded active running\n'
            args=(channel,b'',b'permission denied',1) if deny_hints else (channel,data)
            threading.Thread(target=respond,args=args,daemon=True).start()
            return True
        response=manager(command)
        if response is not None:
            threading.Thread(target=respond,args=(channel,response),daemon=True).start()
            return True
        if not monitor_supported or b'/proc/net/dev' not in command:return False
        global samples
        samples+=1
        def send_sample():
            time.sleep(.02)
            channel.sendall(f'cpu {samples*100} {samples*75}\nmem 100 25\ndisk 100 40\nnet {samples*4096} {samples*512}\n'.encode())
            channel.send_exit_status(0)
            channel.shutdown_write()
            channel.close()
        threading.Thread(target=send_sample,daemon=True).start()
        return True
    def __init__(self):
        self.direct={}
        self.opened = threading.Event()
        self.auth = ''
    def check_global_request(self, kind, msg):
        global probes
        if kind=='keepalive@openssh.com':
            probes+=1
            if silence:time.sleep(4)
        return False
    def get_allowed_auths(self, username):
        return 'password,publickey,keyboard-interactive'
    def check_auth_password(self, username, value):
        self.auth='password'
        requests.append(self.auth)
        return paramiko.AUTH_SUCCESSFUL if value==password else paramiko.AUTH_FAILED
    def check_auth_publickey(self, username, key):
        self.auth='key'
        requests.append(self.auth)
        return paramiko.AUTH_SUCCESSFUL if key==client else paramiko.AUTH_FAILED
    def check_auth_interactive(self, username, submethods):
        self.auth='interactive'
        requests.append(self.auth)
        return paramiko.InteractiveQuery('Verification','Temporary test only',('Token',False))
    def check_auth_interactive_response(self, responses):
        return paramiko.AUTH_SUCCESSFUL if responses==[password] else paramiko.AUTH_FAILED
    def check_channel_direct_tcpip_request(self,chanid,origin,destination):
        global forwarded
        if not allowed or destination!=('127.0.0.1',allowed):
            return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        self.direct[chanid]=allowed
        forwarded+=1
        return paramiko.OPEN_SUCCEEDED
    def check_channel_request(self, kind, chanid):
        return paramiko.OPEN_SUCCEEDED if kind=='session' else paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
    def check_channel_pty_request(self,channel,term,width,height,pw,ph,modes):
        return term==b'xterm-256color' and width>0 and height>0
    def check_channel_window_change_request(self,channel,width,height,pw,ph):
        return True
    def check_channel_shell_request(self,ch):
        self.opened.set()
        return True

def session(sock):
    global count
    t=paramiko.Transport(sock)
    transports.append(t)
    try:
        t.add_server_key(host)
        t.set_subsystem_handler('sftp',AtomicServer,Remote)
        server=Server()
        t.start_server(server=server)
        ch=t.accept(30)
        if ch is None:return
        if ch.chanid in server.direct:
            bridge(ch,server.direct.pop(ch.chanid))
            return
        if not server.opened.wait(10):return
        threading.Thread(target=extra_channels,args=(t,server),daemon=True).start()
        ch.sendall(('TEST '+server.auth+' READY\r\n').encode())
        if trace:
            for expected, response in trace:
                remaining=bytes.fromhex(expected)
                while remaining:
                    chunk=ch.recv(len(remaining))
                    if not chunk or not remaining.startswith(chunk):return
                    remaining=remaining[len(chunk):]
                ch.sendall(bytes.fromhex(response))
            ch.recv(1)
            return
        assisted=False
        incoming=bytearray()
        prompt=b'\x1b]133;A\x07tester$ \x1b]133;B\x07'
        marked_prompt=prompt
        plain_prompt=b'\x1b[32mroot@demo\x1b[0m:~/app# '
        if native:
            prompt=plain_prompt
            if theme:
                prompt='\x1b[32m➜\x1b[0m  repo git:(main) ✗ '.encode()
                ch.sendall('\x1b[32m➜\x1b[0m  repo '.encode())
                time.sleep(.09)
                ch.sendall(b'git:(main) '+ '✗ '.encode())
            else:ch.sendall(prompt)
        while True:
            data=ch.recv(32768)
            if native:native_bytes.extend(data)
            if not data:break
            if b'__tt_prompt' in data:
                assisted=True
                prompt=marked_prompt
                ch.sendall(b'\r\n'+prompt)
                continue
            if (assisted or native) and b'\x04' not in data:
                if b'\x03' in data:
                    ch.sendall(b'^C\r\n'+prompt)
                    incoming.clear()
                # A line editor consumes Escape. Echoing raw ESC followed by ^C
                # would send xterm the start of a privacy-message control string.
                elif native and data==b'\x1b':continue
                elif data in [b'\t',b'\x12']:
                    ch.sendall((b'TAB_OK' if data==b'\t' else b'CTRL_R_OK')+b'\r\n'+prompt)
                    incoming.clear()
                else:
                    if lag and data==b's':time.sleep(0.18)
                    if echo_delay and data.startswith((b's', b'd')):time.sleep(echo_delay)
                    incoming.extend(data)
                    ch.sendall(data.replace(b'\r',b'\r\n'))
                    if b'\r' in data:
                        cmd=incoming.strip()
                        incoming.clear()
                        if not cmd:
                            ch.sendall(prompt)
                            continue
                        if assisted:ch.sendall(b'\x1b]133;C\x07')
                        if theme and cmd==b'two-lines':
                            prompt='\x1b[34m╭─ alice@dev ~/project  main\x1b[0m\r\n╰─❯ '.encode()
                            ch.sendall(prompt)
                            continue
                        if native and cmd==b'to-marked':
                            assisted=True
                            prompt=marked_prompt
                            ch.sendall(b'sample output\r\n'+prompt)
                            continue
                        if native and cmd==b'to-plain':
                            assisted=False
                            prompt=plain_prompt
                            ch.sendall(b'sample output\r\n\x1b]133;D;0\x07'+prompt)
                            continue
                        if cmd==b'cwd-ok':ch.sendall(b'\x1b]7;file://127.0.0.1/%E8%B5%84%E6%96%99\x07')
                        if cmd==b'cwd-bad':ch.sendall(b'\x1b]7;file://different.invalid/forbidden\x07')
                        if cmd==b'slow':time.sleep(0.7)
                        if cmd==b'alt':ch.sendall(b'\x1b[?1049hvim')
                        if cmd==b'sudo':ch.sendall(b'Password: ')
                        if cmd in [b'alt',b'sudo']:continue
                        if cmd==b'long':ch.sendall(b'output\r\n'*2100)
                        status=b'' if cmd==b'unknown' else b'7' if cmd==b'fail' else b'0'
                        if not assisted:
                            ch.sendall(b'sample output\r\n'+prompt)
                            continue
                        ch.sendall(b'sample output\r\n\x1b]133;D;'+status+b'\x07'+prompt)
                continue
            if data==b'BURST':
                for _ in range(128):ch.sendall((b'x'*62+b'\r\n')*256)
                ch.sendall(b'END_BURST\r\n')
            elif data in (b'REPLAY',b'HALFLOG',b'R2LOG'):
                start=time.monotonic()
                for i in range(400 if data==b'R2LOG' else 36000 if data==b'HALFLOG' else 12000):
                    ch.sendall(b''.join((f'{n:08d} '+('a'*69)+'\r\n').encode() for n in range(i*100,(i+1)*100)))
                    time.sleep(max(0,start+(i+1)*.05-time.monotonic()))
                ch.sendall(b'END_REPLAY\r\n')
            elif b'\x04' in data:
                count+=data.count(b'\x04')
                ch.sendall(b'CTRL_D_OK\r\n')
            else:
                shell_data.extend(data)
                ch.sendall(data.replace(b'\r',b'\r\n'))
    except (EOFError,OSError,paramiko.SSHException):
        pass
    finally:
        t.close()
        transports.remove(t)

listener=socket.socket()
listener.bind(('127.0.0.1',0))
listener.listen(32)
def serve():
    global accepted, rejected
    while True:
        try: sock,_=listener.accept()
        except OSError: return
        accepted += 1
        if reject_new:
            rejected += 1
            sock.close()
            continue
        threading.Thread(target=session,args=(sock,),daemon=True).start()
threading.Thread(target=serve,daemon=True).start()
def emit(data): print(json.dumps(data),flush=True)
emit({'port':listener.getsockname()[1],'key':str(path/'test.pem'),'password':password,'root':str(path)})
for line in sys.stdin:
    cmd=line.strip()
    if cmd=='stop':break
    if cmd.startswith('trace '):trace=json.loads(cmd[6:])
    if cmd=='slowHint':hint_delay=.82
    if cmd=='timeoutHint':hint_delay=4.9
    if cmd=='denyHints':deny_hints=True
    if cmd=='native':native=True
    if cmd=='theme':theme=True;native=True
    if cmd=='silence':silence=True
    if cmd=='respond':silence=False
    if cmd=='echo424':echo_delay=.424
    if cmd=='echo1085':echo_delay=1.085
    if cmd=='echoFast':echo_delay=0
    if cmd=='lag':lag=True
    if cmd=='noAtomic':atomic_supported=False
    if cmd=='stallFiles':stall_files=True
    if cmd=='slowFiles':slow_files=True;file_delay=.015
    if cmd=='lagFiles':slow_files=True;file_delay=.424
    if cmd=='fastFiles':slow_files=False;stall_files=False
    if cmd=='offsetReset':read_offsets.clear();write_offsets.clear()
    if cmd=='offsets':
        emit({'read':read_offsets,'write':write_offsets})
        continue
    if cmd=='noMonitor':monitor_supported=False
    if cmd.startswith('allow '):allowed=int(cmd.split()[1])
    if cmd=='rotate':host=paramiko.RSAKey.generate(2048)
    if cmd=='rejectNew':reject_new=True
    if cmd=='acceptNew':reject_new=False
    if cmd in ('dropOne','dropNewest'):
        active=[t for t in transports if t.is_active()]
        if active:active[0 if cmd=='dropOne' else -1].close()
    if cmd=='drop':
        for t in list(transports):t.close()
    emit({'hints':hint_requests,'probes':probes,'typed':len(native_bytes),'deployments':deployments,'actions':actions,'forwarded':forwarded,'samples':samples,'paste_ok':shell_data==b'pwd\rpwd','auth':len(requests),'ctrl':count,'active':sum(t.is_active() for t in transports),'accepted':accepted,'rejected':rejected})
listener.close()
for t in list(transports):t.close()
root.cleanup()
