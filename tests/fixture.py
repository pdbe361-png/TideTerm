"""Disposable SSH server on loopback only. Never executes shell input."""
from pathlib import Path
import paramiko, tempfile, os, socket, sys, json, secrets, threading, time, logging, stat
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
file_io_lock=threading.Lock()
file_io_active=0
file_io_peak=0
file_sftp_opened=0
def measured_io(operation):
    global file_io_active, file_io_peak
    with file_io_lock:
        file_io_active+=1
        file_io_peak=max(file_io_peak,file_io_active)
    try:return operation()
    finally:
        with file_io_lock:file_io_active-=1

class FileHandle(paramiko.SFTPHandle):
    def read(self,offset,length):
        if len(read_offsets)<3:read_offsets.append(offset)
        def operation():
            if stall_files:
                for _ in range(100):
                    if not stall_files:break
                    time.sleep(.04)
            if slow_files:time.sleep(file_delay)
            return paramiko.SFTPHandle.read(self,offset,length)
        return measured_io(operation)
    def write(self,offset,data):
        if len(write_offsets)<3:write_offsets.append(offset)
        def operation():
            if slow_files:time.sleep(file_delay)
            return paramiko.SFTPHandle.write(self,offset,data)
        return measured_io(operation)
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
    owners={}
    link_targets={}
    deny_owner=False
    deploy_rename_unknown=False
    mode_links=set()
    mode_denied=set()
    mode_changes=[]
    def __init__(self,server,*args,**kwargs):
        global file_sftp_opened
        super().__init__(server,*args,**kwargs)
        with file_io_lock:file_sftp_opened+=1
    def chattr(self,name,attr):
        target=str(self.local(name))
        has_owner=attr.st_uid is not None and attr.st_gid is not None
        if has_owner and self.deny_owner:return paramiko.SFTP_PERMISSION_DENIED
        if attr.st_mode is None and not has_owner:return paramiko.SFTP_FAILURE
        if attr.st_mode is not None:
            if target in self.mode_denied:return paramiko.SFTP_PERMISSION_DENIED
            self.mode_changes.append(name)
            self.modes[target]=attr.st_mode&0o777
        if has_owner:self.owners[target]=(attr.st_uid,attr.st_gid)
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
        source,destination=self.local(old),self.local(new)
        source.replace(destination)
        for mapping in (self.modes,self.owners):
            mapping.pop(str(destination),None)
            if str(source) in mapping:mapping[str(destination)]=mapping.pop(str(source))
        if self.deploy_rename_unknown and old.endswith('.upload') and '.tideterm-deploy-' in old:
            return paramiko.SFTP_FAILURE
        return paramiko.SFTP_OK

    def remove(self,name):
        target=self.local(name)
        target.unlink()
        self.modes.pop(str(target),None)
        self.owners.pop(str(target),None)
        return paramiko.SFTP_OK

    def local(self, name):
        target = (sandbox / self.canonicalize(name).lstrip('/')).resolve()
        if not target.is_relative_to(sandbox):
            raise PermissionError(13, 'outside fixture')
        return target

    def canonicalize(self,name):
        normalized=super().canonicalize(name)
        for link,target in self.link_targets.items():
            if normalized==link or normalized.startswith(link+'/'):
                return target+normalized[len(link):]
        return normalized

    def list_folder(self, name):
        if native:hint_requests.append("paths")
        try:
            return [self.attributes(p,p.name) for p in self.local(name).iterdir()]
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)

    def attributes(self,target,filename=None):
        attr=paramiko.SFTPAttributes.from_stat(target.stat(),filename)
        if '/'+target.relative_to(sandbox).as_posix() in self.link_targets:attr.st_mode=stat.S_IFLNK|0o777
        if str(target) in self.mode_links:attr.st_mode=stat.S_IFLNK|0o777
        if str(target) in self.modes:attr.st_mode=(attr.st_mode&~0o777)|self.modes[str(target)]
        if str(target) in self.owners:attr.st_uid,attr.st_gid=self.owners[str(target)]
        return attr

    def stat(self, name):
        try:
            return self.attributes(self.local(name))
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)
    def lstat(self,name):
        raw=super().canonicalize(name)
        if raw in self.link_targets:
            return self.attributes(sandbox/raw.lstrip('/'))
        return self.stat(name)

    def open(self, name, flags, attr):
        try:
            target=self.local(name)
            was_absent=not target.exists()
            fd = os.open(target, flags | getattr(os, 'O_BINARY', 0))
            if was_absent and (flags&os.O_CREAT) and attr.st_mode is not None:
                self.modes[str(target)]=attr.st_mode&0o777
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
            src=self.local(old)
            src.rename(dst)
            for mapping in (self.modes,self.owners):
                if str(src) in mapping:mapping[str(dst)]=mapping.pop(str(src))
            return paramiko.SFTP_OK
        except OSError as e:
            return paramiko.SFTPServer.convert_errno(e.errno)

allowed=None
forwarded=0
direct_destinations=[]
remote_lock=threading.Lock()
remote_listeners={}
reject_remote=False
remote_spoof_origin=False
remote_cancel_delay=0

def bridge_socket(channel,test_endpoint):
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

def bridge(channel,port):
    try:
        with socket.create_connection(('127.0.0.1',port),timeout=4) as test_endpoint:
            bridge_socket(channel,test_endpoint)
    finally: channel.close()

def close_remote(t,port):
    with remote_lock: listener=remote_listeners.pop((t,port),None)
    if listener:
        try: listener.close()
        except OSError: pass

def remote_client(t,client,origin,port):
    try:
        with client:
            source=('198.51.100.5',origin[1]) if remote_spoof_origin else origin
            channel=t.open_forwarded_tcpip_channel(source,('127.0.0.1',port))
            try: bridge_socket(channel,client)
            finally: channel.close()
    except (OSError,EOFError,paramiko.SSHException): pass

def remote_serve(t,listener,port):
    listener.settimeout(.2)
    try:
        while t.is_active():
            try: client,origin=listener.accept()
            except socket.timeout: continue
            except OSError: break
            threading.Thread(target=remote_client,args=(t,client,origin,port),daemon=True).start()
    finally: close_remote(t,port)

def remote_ports():
    with remote_lock: return sorted(p for t,p in remote_listeners)

def extra_channels(t,server):
    # Paramiko's channel registry uses weak references. Keep accepted session
    # channels alive until their subsystem/exec handler has finished.
    channels={}
    while t.is_active():
        ch=t.accept(.2)
        if ch and ch.chanid in server.direct:
            threading.Thread(target=bridge,args=(ch,server.direct.pop(ch.chanid)),daemon=True).start()
        elif ch:
            channels[ch.chanid]=ch
        for chanid,channel in list(channels.items()):
            if channel.closed:channels.pop(chanid,None)

deployments=0
actions=[]
batch_lock=threading.Lock()
batch_requests=[]
batch_active=0
batch_peak=0
batch_delay=.35
batch_faults={}
deploy_lock=threading.Lock()
deploy_requests=[]
deploy_faults={}
deploy_delay=.08
def respond(channel,out=b'',err=b'',status=0):
    try:
        time.sleep(.03)
        if out:channel.sendall(out)
        if err:channel.sendall_stderr(err)
        if status is not None:channel.send_exit_status(status)
        channel.shutdown_write()
    except (OSError,EOFError):pass
    finally:channel.close()

def deployment(server,channel):
    # Check fixed test payloads. Never interpret shell code received from the client.
    global deployments
    body=b''
    while part:=channel.recv(32768):body+=part
    if b'# TIDETERM_DEPLOY_' in body:
        deploy_reply(channel,body)
        return
    if body.startswith(b'TIDE_TARGET_ID='):
        batch_reply(server,channel,body)
        return
    deployments+=1
    if body==b'printf ok\n':respond(channel,b'deployed OK')
    elif body==b'exit 7\n':respond(channel,b'',b'fixture failed',7)
    elif body==b'sleep 8\n':
        time.sleep(8)
        respond(channel)
    else:respond(channel,b'',b'unknown input',95)

def deploy_reply(channel,body):
    # Recognize synthetic deployment probes and script markers only. No remote
    # shell, network request or client-supplied command is executed here.
    if b'# TIDETERM_DEPLOY_PREFLIGHT' in body:kind='preflight'
    elif b'# TIDETERM_DEPLOY_HEALTH ' in body:
        kind='health-'+body.split(b'# TIDETERM_DEPLOY_HEALTH ',1)[1].splitlines()[0].decode()
    elif b'fixture-before' in body:kind='before'
    elif b'fixture-rollback' in body:kind='rollback'
    else:kind='script'
    with deploy_lock:
        fault=deploy_faults.get(kind,'')
        delay=deploy_delay
        entry={'kind':kind,'started':time.monotonic()}
        deploy_requests.append(entry)
        if fault=='once':
            deploy_faults.pop(kind,None)
    try:
        until=time.monotonic()+delay
        while time.monotonic()<until and not channel.closed:time.sleep(.02)
        if channel.closed:return
        if fault=='unknown':respond(channel,b'fixture ambiguous',status=None)
        elif fault=='timeout':
            while not channel.closed and time.monotonic()<until+16:time.sleep(.05)
        elif fault in ('fail','once'):respond(channel,b'fixture failure',b'probe failed',7)
        elif kind=='preflight':
            exits={'system':21,'path':22,'permission':23,'disk':24,'service':25,'port':26}
            if fault in exits:respond(channel,status=exits[fault])
            elif fault=='malformed':respond(channel,b'bad protocol')
            else:
                free=b'1' if fault=='lowDisk' else b'10485760'
                respond(channel,b'TIDE_DEPLOY_PREFLIGHT\tLinux\t1000\t'+free+b'\n')
        elif kind.startswith('health-'):respond(channel,b'fixture health OK')
        else:respond(channel,b'fixture script OK fixture-deploy-secret',b'fixture stderr')
    finally:
        with deploy_lock:entry['ended']=time.monotonic()

def batch_reply(server,channel,body):
    # The test service never interprets received shell text. It only recognizes
    # fixture markers and records bounded metadata for the scheduler assertions.
    global batch_active,batch_peak
    with batch_lock:
        target=server.monitor_id
        fault=batch_faults.get(target,'')
        delay=batch_delay
        entry={'target':target,'started':time.monotonic(),'quoted':b"TIDE_PARAM_TEXT='x'\\'';$(printf injected)'\n" in body,'override':b"TIDE_PARAM_TEXT='override'\n" in body}
        batch_requests.append(entry);batch_active+=1;batch_peak=max(batch_peak,batch_active)
    try:
        until=time.monotonic()+delay
        while time.monotonic()<until and not channel.closed:time.sleep(.025)
        if channel.closed:return
        if fault=='unknown':respond(channel,b'batch result without status',status=None)
        elif fault=='fail':respond(channel,b'batch output',b'batch fixture failure',7)
        elif fault=='timeout':
            while not channel.closed and time.monotonic()<until+12:time.sleep(.05)
        else:
            data=b'batch fixture OK'
            if b'fixture-batch-secret' in body:data+=b' fixture-batch-secret'
            respond(channel,data,b'batch stderr sample',0)
    finally:
        with batch_lock:
            entry['ended']=time.monotonic();batch_active-=1

def manager(command):
    container=b'a'*64
    unit=b'orders.service'
    if command==b"LC_ALL=C tmux list-sessions -F '#{session_name}\t#{session_attached}\t#{session_windows}'":
        return b'fixture-ops\t0\t2\nfixture-attached\t1\t1\nbad;unsafe\t0\t1\n'
    if command==b'LC_ALL=C screen -ls':
        return b'There are screens on:\n\t1234.fixture-session (Detached)\n\t5678.fixture-active (Attached)\n\t7777.bad;unsafe (Detached)\n'
    if command==b"docker ps -a --no-trunc --format '{{.ID}}\\t{{.Names}}\\t{{.State}}\\t{{.Image}}'":
        return container+b'\torders\trunning\tapp:1.0\nbad\tunsupported\tx\tx\n'
    if command==b'LC_ALL=C SYSTEMD_COLORS=0 systemctl list-units --type=service --all --no-legend --no-pager --plain --full':
        return unit+b' loaded active running Test fixture\nbad+item.service loaded inactive stop Other\n'
    if command==b'docker logs --follow --timestamps --tail 200 -- orders':
        return b'2024-01-01T00:00:00Z info docker fixture\n'
    if command==b'journalctl --no-pager --follow -n 200 -o json -u orders.service':
        return b'{"PRIORITY":"4","MESSAGE":"journal fixture"}\n'
    if command in [b'docker logs --tail 80 '+container,b'journalctl --no-pager -n 80 -u '+unit]:
        return b'line 1: fixture logs'
    for operation in (b'start',b'stop',b'restart'):
        if command in [b'docker '+operation+b' '+container,b'systemctl --no-ask-password '+operation+b' '+unit]:
            actions.append(operation.decode())
            return b''
    return None

samples=0
monitor_lock=threading.Lock()
monitor_next_id=0
monitor_requests=[]
monitor_active=0
monitor_peak=0
monitor_cancelled=0
monitor_delay=.20
monitor_exited=set()
monitor_faults={}

def monitor_reply(server,channel,part):
    global monitor_active,monitor_peak,monitor_cancelled
    with monitor_lock:
        monitor_requests.append({'target':server.monitor_id,'part':part,'at':time.monotonic()})
        monitor_active+=1
        monitor_peak=max(monitor_peak,monitor_active)
        delay=monitor_delay
        fault=monitor_faults.get(server.monitor_id,'')
        exited=server.monitor_id in monitor_exited
        if part=='base':
            server.monitor_samples+=1
        n=server.monitor_samples
    try:
        # The timeout test targets the nine-second base sample deadline. A separate
        # details sample may already be queued when that fault is enabled.
        until=time.monotonic()+(12 if fault=='stall' and part=='base' else delay)
        while time.monotonic()<until and not channel.closed:
            time.sleep(.03)
        if channel.closed:
            with monitor_lock:monitor_cancelled+=1
            return
        i=server.monitor_id
        if part=='base':
            if fault=='invalid':
                data=b'TIDETERM_MONITOR_BASE\t1\ncpu\t1\t5\t4\nend\n'
            elif fault=='oversized':
                data=b'TIDETERM_MONITOR_BASE\t1\n'+b'x'*100000
            else:
                data=(
                    f'TIDETERM_MONITOR_BASE\t1\ncpu\t{n*100}\t{n*75}\t4\n'
                    f'mem\t1000\t{min(900,i*200)}\nswap\t200\t50\n'
                    f'load\t{i}.25\t0.5\t0.2\t2\t80\nuptime\t{1000+n*5}\n'
                    f'kernel\t6.1.0-fixture\nos\tFixture Linux {i}\n'
                    f'net\teth0\t{n*8192}\t{n*2048}\nsection\tnet\tok\n'
                    f'io\tsda\t{n*32}\t{n*16}\nsection\tio\tok\n'
                    f'partition\t/dev/sda1\t1000\t600\t400\t/\n'
                    f'partition\t/dev/sdb1\t2000\t400\t1600\t/data\nsection\tpartitions\tok\nend\n'
                ).encode()
        else:
            cid=format(i,'064x')
            container='exited' if exited else 'running'
            service='failed' if exited else 'active'
            sub='dead' if exited else 'running'
            data=(
                f'TIDETERM_MONITOR_DETAILS\t1\nprocess\t{100+i}\ttest\tR\t14.5\t3.2\t4096\tworker-{i}\n'
                f'process\t{200+i}\ttest\tS\t1.0\t10.0\t8192\tcache-{i}\nsection\tprocesses\tok\n'
                f'port\ttcp\tLISTEN\t127.0.0.1:{8000+i}\nsection\tports\tok\n'
                f'container\t{cid}\tcontainer-{i}\t{container}\tfixture:1\t{container}\nsection\tcontainers\tok\n'
                + (f'container_stat\t{cid}\t12.5%\t10MiB / 100MiB\t10%\t1kB / 2kB\t3kB / 4kB\t2\n' if not exited else '')
                + f'section\tcontainerStats\tok\nservice\torders-{i}.service\tloaded\t{service}\t{sub}\tFixture orders\nsection\tservices\tok\nend\n'
            ).encode()
    finally:
        with monitor_lock:monitor_active-=1
    respond(channel,data)

hint_requests=[]
deny_hints=False
hint_delay=0
echo_delay=0
def delayed_hint(channel,results,delay):
    time.sleep(delay)
    if not channel.closed:respond(channel,results)
class Server(paramiko.ServerInterface):
    def check_channel_exec_request(self, channel, command):
        if command.startswith(b"/bin/sh -c '") and b"TIDETERM_MONITOR_BASE" in command:
            threading.Thread(target=monitor_reply,args=(self,channel,'base'),daemon=True).start()
            return True
        if command.startswith(b"/bin/sh -c '") and b"TIDETERM_MONITOR_DETAILS" in command:
            threading.Thread(target=monitor_reply,args=(self,channel,'details'),daemon=True).start()
            return True
        if command==b'sh -se':
            threading.Thread(target=deployment,args=(self,channel),daemon=True).start()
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
    def __init__(self, transport):
        global monitor_next_id
        self.transport=transport
        self.direct={}
        self.opened = threading.Event()
        self.auth = ''
        self.monitor_samples=0
        with monitor_lock:
            monitor_next_id+=1
            self.monitor_id=monitor_next_id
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
        if not allowed or destination[1]!=allowed or destination[0] not in ('127.0.0.1','dynamic-target.invalid'):
            return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        self.direct[chanid]=allowed
        forwarded+=1
        direct_destinations.append(destination)
        return paramiko.OPEN_SUCCEEDED
    def check_port_forward_request(self,address,port):
        if reject_remote or address!='127.0.0.1': return False
        listener=socket.socket()
        try:
            listener.bind(('127.0.0.1',port))
            listener.listen(32)
        except OSError:
            listener.close()
            return False
        bound=listener.getsockname()[1]
        with remote_lock: remote_listeners[(self.transport,bound)]=listener
        threading.Thread(target=remote_serve,args=(self.transport,listener,bound),daemon=True).start()
        return bound
    def cancel_port_forward_request(self,address,port):
        if remote_cancel_delay: time.sleep(remote_cancel_delay)
        if address=='127.0.0.1': close_remote(self.transport,port)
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
        server=Server(t)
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
                        if cmd==b'jsonlog':
                            logs=[
                                {'level':'info','message':'Generating types (no error)','timestamp':'2026-12-19 03:29:40'},
                                {'level':'warn','message':'中文测试 '+('wrapped data '*16)+'done','timestamp':'2026-12-19 03:29:42','id':900719925474099312345},
                            ]
                            for item in logs:
                                data=(json.dumps(item,ensure_ascii=False,separators=(',',':'))+'\r\n').encode()
                                for offset in range(0,len(data),13):ch.sendall(data[offset:offset+13])
                            ch.sendall(b'BUILD_READY {"boot":12,"enabled":false,"mode":"verify"}\r\nERROR ordinary fixture\r\n')
                        if cmd==b'jsonlive':
                            ch.sendall(b'{"level":"info","message":"LIVE FIRST"}\r\n')
                            time.sleep(1.6)
                            ch.sendall(b'{"level":"error","message":"LIVE SECOND"}\r\n')
                        if cmd==b'json-alt':
                            ch.sendall(b'\x1b[?1049hFULLSCREEN JSON FIXTURE')
                            time.sleep(1.4)
                            ch.sendall(b'\x1b[?1049l')
                        if cmd==b'multiline-highlight':
                            ch.sendall(plain_prompt+b'cd /root &&\r\n> echo \'continued sample\' --check | sha256sum -c\r\nORDINARY_CONTINUATION_OUTPUT\r\n')
                        status=b'' if cmd==b'unknown' else b'7' if cmd==b'fail' else b'0'
                        if not assisted:
                            ch.sendall(b'sample output\r\n'+prompt)
                            continue
                        ch.sendall(b'sample output\r\n\x1b]133;D;'+status+b'\x07'+prompt)
                continue
            if data==b'BURST':
                for _ in range(128):ch.sendall((b'x'*62+b'\r\n')*256)
                ch.sendall(b'END_BURST\r\n')
            elif data==b'JSONBURST':
                start=time.monotonic()
                for batch in range(160):
                    ch.sendall(b''.join((json.dumps({'seq':n,'level':'warn' if n%8==0 else 'info','message':'json streaming fixture','ok':n%8!=0},separators=(',',':'))+'\r\n').encode() for n in range(batch*100,(batch+1)*100)))
                    time.sleep(max(0,start+(batch+1)*.05-time.monotonic()))
                ch.sendall(b'JSON_STREAM_END\r\n')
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
        with remote_lock: ports=[p for owner,p in remote_listeners if owner is t]
        for p in ports: close_remote(t,p)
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
    if cmd=='deployRenameUnknown':Remote.deploy_rename_unknown=True
    if cmd=='deployRenameNormal':Remote.deploy_rename_unknown=False
    if cmd=='autoOwner':
        Remote.owners[str(sandbox/'auto-config.yaml')]=(1201,1202)
        Remote.modes[str(sandbox/'auto-config.yaml')]=0o640
    if cmd=='denyOwner':Remote.deny_owner=True
    if cmd=='allowOwner':Remote.deny_owner=False
    if cmd.startswith('fileLink '):
        _,name,target=cmd.split(' ',2)
        Remote.link_targets[name]=target
        (sandbox/name.lstrip('/')).touch()
    if cmd=='modeFixture':
        Remote.mode_changes.clear()
        Remote.mode_links.add(str(sandbox/'chmod-tree'/'link'))
        Remote.mode_denied.add(str(sandbox/'chmod-tree'/'denied'))
        for name,mode in [('chmod-tree',0o755),('chmod-tree/sub',0o700),('chmod-tree/a.txt',0o600),('chmod-tree/sub/b.txt',0o600),('chmod-tree/denied',0o600)]:
            Remote.modes[str(sandbox/name)]=mode
    if cmd=='modeStats':
        emit({'changes':Remote.mode_changes,'modes':{str(Path(name).relative_to(sandbox)).replace('\\','/'):mode for name,mode in Remote.modes.items()}})
        continue
    if cmd=='ownerStats':
        emit({'owners':{str(Path(name).relative_to(sandbox)).replace('\\','/'):owner for name,owner in Remote.owners.items()}})
        continue
    if cmd=='stallFiles':stall_files=True
    if cmd=='slowFiles':slow_files=True;file_delay=.015
    if cmd=='moderateFiles':slow_files=True;file_delay=.10
    if cmd=='lagFiles':slow_files=True;file_delay=.424
    if cmd=='fastFiles':slow_files=False;stall_files=False
    if cmd=='fileIoReset':
        with file_io_lock:file_io_peak=file_io_active
    if cmd=='fileIoStats':
        with file_io_lock:emit({'active':file_io_active,'peak':file_io_peak,'opened':file_sftp_opened})
        continue
    if cmd=='offsetReset':read_offsets.clear();write_offsets.clear()
    if cmd=='offsets':
        emit({'read':read_offsets,'write':write_offsets})
        continue
    if cmd=='noMonitor':monitor_supported=False
    if cmd=='batchStats':
        with batch_lock:emit({'requests':list(batch_requests),'active':batch_active,'peak':batch_peak})
        continue
    if cmd=='deployStats':
        with deploy_lock:emit({'requests':list(deploy_requests)})
        continue
    if cmd=='deployReset':
        with deploy_lock:deploy_requests.clear();deploy_faults.clear()
    if cmd.startswith('deployFault '):
        _,kind,fault=cmd.split()
        with deploy_lock:deploy_faults[kind]=fault
    if cmd.startswith('deployDelay '):
        with deploy_lock:deploy_delay=float(cmd.split()[1])
    if cmd.startswith('deployOriginal '):
        _,name=cmd.split(' ',1)
        Remote.modes[str(sandbox/name)]=0o640
        Remote.owners[str(sandbox/name)]=(1201,1202)
    if cmd=='batchReset':
        with batch_lock:batch_requests.clear();batch_peak=batch_active;batch_faults.clear()
    if cmd.startswith('batchDelay '):
        with batch_lock:batch_delay=float(cmd.split()[1])
    if cmd.startswith('batchFault '):
        _,target,fault=cmd.split()
        with batch_lock:batch_faults[int(target)]=fault
    if cmd=='monitorStats':
        with monitor_lock:
            emit({'requests':list(monitor_requests),'active':monitor_active,'peak':monitor_peak,'cancelled':monitor_cancelled,'auth':len(requests)})
        continue
    if cmd.startswith('monitorExit '):
        with monitor_lock:monitor_exited.add(int(cmd.split()[1]))
    if cmd.startswith('monitorFault '):
        _,target,fault=cmd.split()
        with monitor_lock:monitor_faults[int(target)]=fault
    if cmd.startswith('monitorDelay '):
        with monitor_lock:monitor_delay=float(cmd.split()[1])
    if cmd.startswith('allow '):allowed=int(cmd.split()[1])
    if cmd=='rejectRemote':reject_remote=True
    if cmd=='permitRemote':reject_remote=False
    if cmd=='spoofRemoteOrigin':remote_spoof_origin=True
    if cmd=='normalRemoteOrigin':remote_spoof_origin=False
    if cmd.startswith('remoteCancelDelay '):remote_cancel_delay=float(cmd.split()[1])
    if cmd=='rotate':host=paramiko.RSAKey.generate(2048)
    if cmd=='rejectNew':reject_new=True
    if cmd=='acceptNew':reject_new=False
    if cmd in ('dropOne','dropNewest'):
        active=[t for t in transports if t.is_active()]
        if active:active[0 if cmd=='dropOne' else -1].close()
    if cmd=='drop':
        for t in list(transports):t.close()
    emit({'hints':hint_requests,'probes':probes,'typed':len(native_bytes),'deployments':deployments,'actions':actions,'forwarded':forwarded,'remotePorts':remote_ports(),'directDestinations':direct_destinations,'samples':samples,'paste_ok':shell_data==b'pwd\rpwd','auth':len(requests),'ctrl':count,'active':sum(t.is_active() for t in transports),'accepted':accepted,'rejected':rejected})
listener.close()
for t in list(transports):t.close()
for attempt in range(30):
    try:
        root.cleanup()
        break
    except PermissionError:
        if attempt==29:raise
        time.sleep(.1)
