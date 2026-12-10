"""Security watch: what happens on the machine that looks like an intrusion, as it happens, into the alert tray.

The audit (core/security.py) says how the machine is set up, when you look. The watch runs every few seconds in the
background and records events: a process that looks like malware (a miner, a program run from /tmp or from memory, a
shell wired to a network socket, one dressed up as a kernel thread), a port that starts answering the network, a
connection to a port backdoors and mining pools use, SSH logins (a burst of failures, a success from an address never
seen before) and changes to the files attackers use to stay (crontabs, authorized_keys, accounts, ld.so.preload).

Each event is one SecurityAlert row by key: seeing the same thing again only updates it. What the machine already
looked like when the watch first ran (its listening ports, its files) is the baseline, kept in a Setting so a restart
doesn't report it again; suspect processes are keyed by pid and start time, so a restart doesn't repeat them either.
"""

import hashlib
import logging
import os
import re
import subprocess
from datetime import timedelta
from pathlib import Path

import psutil
from django.utils import timezone

from . import monitor
from .security import (
    HIGH, LOW, MEDIUM, MINER_NAMES, MINING_POOL_PORTS, RISKY_PORTS, TEMP_DIRS, _host_home, _in_container, _public,
    _read, _wildcard, host_path,
)

log = logging.getLogger(__name__)

BASELINE = 'security_watch'
KEEP_DAYS = 30
KEEP_ROWS = 500

SHELLS = {'sh', 'bash', 'dash', 'zsh', 'ksh', 'ash', 'csh', 'tcsh', 'fish', 'busybox'}
INTERPRETERS = {'python', 'python2', 'python3', 'perl', 'ruby', 'php', 'node', 'lua'}
NET_TOOLS = {'nc', 'ncat', 'netcat', 'nc.openbsd', 'nc.traditional', 'socat', 'telnet'}
# Ports nothing legitimate uses by default, and every exploit kit and old trojan does.
BACKDOOR_PORTS = {
    4444: 'Metasploit’s default', 4445: 'Metasploit’s', 1337: 'a classic backdoor’s', 31337: 'Back Orifice’s',
    12345: 'NetBus’s', 6666: 'IRC botnets’', 6667: 'IRC botnets’', 6697: 'IRC botnets’',
}
# Command lines that only a reverse or bind shell writes.
REVERSE_SHELL = re.compile(
    r'/dev/(tcp|udp)/\S+/\d+'
    r'|\b(nc|ncat|netcat)(\.\w+)?\s.*-\w*[ec]\s'
    r'|\bsocat\b.*\b(exec|system):'
    r'|\bpty\.spawn\('
    r'|\bmkfifo\b.*\|\s*(nc|ncat|netcat|telnet)\b'
    r'|\bfsockopen\(.*\bexec\b'
    r'|socket\.socket\(.*\.connect\(.*(dup2|subprocess)',
    re.IGNORECASE,
)
FAILED_LOGIN = re.compile(r'\b(?:Failed (?:password|publickey)|Invalid user)\b.*\bfrom (\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]+:[0-9a-f:]*)')
ACCEPTED_LOGIN = re.compile(r'\bAccepted (\w+) for (\S+) from (\S+)')
NEW_USER = re.compile(r'\bnew user: name=([^,\s]+)')
FAILURES_TO_ALERT = 10
AUTH_LOGS = ('/var/log/auth.log', '/var/log/secure')
# Files whose new lines are worth knowing about: how attackers keep a way back in after the first break-in.
WATCHED_FILES = ('/etc/crontab', '/etc/ld.so.preload', '/etc/sudoers')
WATCHED_DIRS = ('/etc/cron.d', '/var/spool/cron/crontabs', '/var/spool/cron', '/etc/sudoers.d')


# ---------------------------------------------------------------- the alerts

def raise_alert(key: str, kind: str, severity: str, title: str, detail: str, command: str = '', bump: int = 0) -> bool:
    """Record an event, once per key: a key seen before only moves its time, and adds `bump` to its count (for events
    that repeat, like failed logins). True when the alert is new."""
    from .models import SecurityAlert
    now = timezone.now()
    row = SecurityAlert.objects.filter(key=key[:200]).first()
    if row:
        row.last_at = now
        row.detail = detail
        if bump:
            row.count += bump
            row.title = title
            row.read_at = None  # it got worse: show it again
        row.save()
        return False
    SecurityAlert.objects.create(
        key=key[:200], kind=kind, severity=severity, title=title[:300], detail=detail, command=command,
        count=max(1, bump), first_at=now, last_at=now)
    log.warning('security alert: %s', title)
    return True


def listing(include_dismissed: bool = False) -> dict:
    from .models import SecurityAlert
    rows = SecurityAlert.objects.all()
    if not include_dismissed:
        rows = rows.filter(dismissed_at__isnull=True)
    out = [{
        'id': r.id, 'kind': r.kind, 'severity': r.severity, 'title': r.title, 'detail': r.detail, 'command': r.command,
        'count': r.count, 'first_at': r.first_at.timestamp(), 'last_at': r.last_at.timestamp(),
        'read': r.read_at is not None, 'dismissed': r.dismissed_at is not None,
    } for r in rows[:200]]
    return {'alerts': out, 'watching': _state['ticks'] > 0, 'can_read_logins': _state['logins']}


def mark(action: str, ids: list[int] | None = None) -> None:
    """`read` or `dismiss` the alerts with these ids, or every open one when ids is None."""
    from .models import SecurityAlert
    rows = SecurityAlert.objects.filter(dismissed_at__isnull=True)
    if ids is not None:
        rows = rows.filter(id__in=ids)
    now = timezone.now()
    if action == 'read':
        rows.filter(read_at__isnull=True).update(read_at=now)
    elif action == 'dismiss':
        rows.update(dismissed_at=now, read_at=now)
    else:
        raise ValueError(f'Unknown action: {action}')


def _prune() -> None:
    from .models import SecurityAlert
    SecurityAlert.objects.filter(dismissed_at__lt=timezone.now() - timedelta(days=KEEP_DAYS)).delete()
    old = SecurityAlert.objects.order_by('-last_at').values_list('id', flat=True)[KEEP_ROWS:]
    if old:
        SecurityAlert.objects.filter(id__in=list(old)).delete()


# ---------------------------------------------------------------- what the watch remembers

_state = {'ticks': 0, 'logins': False}


def _baseline() -> dict:
    from .models import Setting
    row = Setting.objects.filter(key=BASELINE).first()
    return row.value if row and isinstance(row.value, dict) else {}


def _save_baseline(value: dict) -> None:
    from .models import Setting
    Setting.objects.update_or_create(key=BASELINE, defaults={'value': value})


# ---------------------------------------------------------------- processes

def _exe(pid: int) -> str:
    try:
        return os.readlink(f'/proc/{pid}/exe')
    except OSError:
        return ''


def _base(name: str) -> str:
    """bash, python3.12 → python3, /usr/bin/nc.openbsd → nc.openbsd: the program, without path or version."""
    name = name.rsplit('/', 1)[-1].lstrip('-')
    return re.sub(r'(?<=[a-z])[\d.]+$', '', name) if name.startswith(('python', 'perl', 'ruby', 'php', 'lua')) else name


def _temp_exe(path: str) -> bool:
    # AppImages run from a mount under /tmp: that is how they are meant to work.
    return path.startswith(TEMP_DIRS) and not path.startswith('/tmp/.mount_')


def _stdio_sockets(pid: int) -> dict[int, tuple[str, int]]:
    """The network peers a process's stdin, stdout or stderr is plugged into: a shell typing to a socket."""
    try:
        conns = psutil.Process(pid).net_connections(kind='inet')
    except (psutil.Error, OSError):
        return {}
    return {c.fd: (c.raddr.ip, c.raddr.port) for c in conns if c.fd in (0, 1, 2) and c.raddr}


def check_processes(processes: list[dict]) -> int:
    new = 0
    for p in processes:
        if p.get('kernel'):
            continue
        pid, name, user = p['pid'], p['name'], p.get('user') or '?'
        key = f'{pid}:{int(p.get("started") or 0)}'
        cmd = p.get('cmdline') or ''
        exe = _exe(pid)
        path = exe.removesuffix(' (deleted)')
        who = f'pid {pid}, run by {user}'
        inspect = f'ls -l /proc/{pid}/exe; ps -o pid,ppid,user,lstart,cmd -p {pid}'
        base = _base(name)
        if base.lower() in MINER_NAMES or Path(path).name.lower() in MINER_NAMES:
            new += raise_alert(
                f'proc:miner:{key}', 'process', HIGH, f'{name} looks like a cryptominer',
                f'{who}, using {p.get("cpu", 0)}% CPU. Its name is a known miner’s, often dropped through an exposed service.',
                f'sudo kill -9 {pid}; sudo crontab -l; crontab -l -u {user}')
        elif path.startswith('/memfd:'):
            new += raise_alert(
                f'proc:memfd:{key}', 'process', HIGH, f'{name} runs from memory, with no file on disk',
                f'{who}. A program loaded straight into memory leaves nothing to scan: a trick of fileless malware.',
                inspect)
        elif _temp_exe(path):
            new += raise_alert(
                f'proc:temp:{key}', 'process', HIGH, f'{name} runs from {path.rsplit("/", 1)[0]}',
                f'{who}. Programs rarely run from a temporary folder; malware dropped through a vulnerable service does.'
                + (' Its file has since been deleted.' if exe.endswith(' (deleted)') else ''), inspect)
        elif cmd.startswith('[') and cmd.rstrip().endswith(']') and exe:
            new += raise_alert(
                f'proc:masquerade:{key}', 'process', HIGH, f'{name} pretends to be a kernel thread',
                f'{who}, from {path}. Its command line is “{cmd[:60]}”, the way kernel threads are listed, but it is '
                'an ordinary program: a disguise malware uses to hide in a process list.', inspect)
        elif REVERSE_SHELL.search(cmd):
            new += raise_alert(
                f'proc:revshell:{key}', 'process', HIGH, f'{name} looks like a reverse shell',
                f'{who}: “{cmd[:160]}”. This command line hands a shell to another machine over the network.',
                f'sudo kill {pid}; {inspect}')
        elif Path(path).name.startswith('.') and path:
            new += raise_alert(
                f'proc:hidden:{key}', 'process', MEDIUM, f'{name} runs from a hidden file',
                f'{who}, from {path}. Programs are rarely kept in hidden files; malware often is.', inspect)
        if base in SHELLS | INTERPRETERS | NET_TOOLS:
            peers = _stdio_sockets(pid)
            if peers:
                ip, port = next(iter(peers.values()))
                new += raise_alert(
                    f'proc:netshell:{key}', 'process', HIGH, f'{name} takes its input from {ip}:{port}',
                    f'{who}. A shell or interpreter wired straight to a network connection is what a reverse or bind '
                    'shell looks like: whoever is at the other end types its commands.', f'sudo kill {pid}; {inspect}')
    return new


# ---------------------------------------------------------------- ports

def check_ports(ports: list[dict], processes: list[dict], known: list[str] | None) -> tuple[int, list[str]]:
    """Ports that start answering. `known` is the baseline (None on the very first run: everything becomes known).
    Returns the alerts raised and the new baseline."""
    by_pid = {p['pid']: p for p in processes}
    new, seen = 0, set()
    for r in ports:
        proc = by_pid.get(r['pid'] or -1, {})
        name = r['process'] or 'an unknown process'
        base = _base(name)
        wide = _wildcard(r['address']) or _public(r['address'])
        ident = f'{r["port"]}/{r["proto"]}:{name}'
        seen.add(ident)
        if base in SHELLS | NET_TOOLS:
            new += raise_alert(
                f'port:shell:{ident}:{r["pid"]}', 'port', HIGH, f'{name} listens on :{r["port"]}',
                f'pid {r["pid"]}{" on every address" if wide else ""}. A shell or netcat waiting for connections is a '
                'bind shell: whoever connects gets a command line on this machine.',
                f'sudo kill {r["pid"]}; ps -o pid,ppid,user,lstart,cmd -p {r["pid"]}' if r['pid'] else '')
            continue
        if known is None or ident in known or not wide:
            continue
        exe = _exe(r['pid']) if r['pid'] else ''
        risky = RISKY_PORTS.get(r['port'])
        root = proc.get('user') == 'root'
        severity = HIGH if risky or _temp_exe(exe) else MEDIUM if root else LOW
        why = (f'{risky} is meant for this machine or a private network, and bots scan for it all day.' if risky else
               'Anyone on the same network can reach it' + (', and it runs as root.' if root else '.'))
        new += raise_alert(
            f'port:new:{ident}', 'port', severity, f'{name} opened :{r["port"]} to the network',
            f'It listens on every address ({r["proto"]}). {why} Expected if you just started it; if not, find out what it is.',
            f'ps -o pid,ppid,user,lstart,cmd -p {r["pid"]}' if r['pid'] else f'sudo ss -lntup "sport = :{r["port"]}"')
    return new, sorted(seen | set(known or []))[-2000:]


# ---------------------------------------------------------------- connections

def check_connections(processes: list[dict]) -> int:
    try:
        conns = psutil.net_connections(kind='inet')
    except (psutil.AccessDenied, OSError):
        return 0
    by_pid = {p['pid']: p for p in processes}
    new = 0
    for c in conns:
        if c.status != psutil.CONN_ESTABLISHED or not c.raddr or not _public(c.raddr.ip):
            continue
        p = by_pid.get(c.pid or -1, {})
        name = p.get('name') or (f'pid {c.pid}' if c.pid else 'an unknown process')
        key = f'{c.pid}:{int(p.get("started") or 0)}:{c.raddr.ip}:{c.raddr.port}'
        inspect = f'ls -l /proc/{c.pid}/exe; cat /proc/{c.pid}/cmdline | tr "\\0" " "' if c.pid else ''
        port = c.raddr.port
        if port in BACKDOOR_PORTS and c.laddr.port != port:
            new += raise_alert(
                f'conn:backdoor:{key}', 'connection', HIGH, f'{name} connects to {c.raddr.ip}:{port}',
                f'Port {port} is {BACKDOOR_PORTS[port]} port. Few honest programs use it; a reverse shell or a bot calling '
                'home does.', inspect)
        elif port in MINING_POOL_PORTS:
            new += raise_alert(
                f'conn:pool:{key}', 'connection', MEDIUM, f'{name} talks to {c.raddr.ip}:{port}',
                f'Port {port} is one mining pools use. It may be harmless, but a hidden miner looks exactly like this.',
                inspect)
        elif _base(name) in NET_TOOLS:
            new += raise_alert(
                f'conn:nettool:{key}', 'connection', MEDIUM, f'{name} is connected to {c.raddr.ip}:{port}',
                'Netcat and socat move raw data or a shell between machines. Expected if you are using it right now.',
                inspect)
    return new


# ---------------------------------------------------------------- logins

def _auth_log() -> Path | None:
    for name in AUTH_LOGS:
        p = host_path(name)
        if p.is_file():
            return p
    return None


def _new_auth_lines(memo: dict) -> list[str] | None:
    """The lines sshd and friends logged since the last tick, from auth.log (by offset, starting over when the file
    is rotated) or else the journal. None when neither can be read."""
    path = _auth_log()
    if path is not None:
        try:
            st = path.stat()
            with path.open('rb') as f:
                start = memo.get('offset', st.st_size) if memo.get('inode') == st.st_ino else (0 if 'inode' in memo else st.st_size)
                if start > st.st_size:
                    start = 0
                f.seek(start)
                data = f.read(2_000_000)
                memo.update(inode=st.st_ino, offset=start + len(data))
            return data.decode(errors='replace').splitlines()
        except OSError:
            return None
    if _in_container():
        return None
    since = memo.get('since')
    now = int(timezone.now().timestamp())
    memo['since'] = now
    if since is None:
        return []
    try:
        res = subprocess.run(
            ['journalctl', '-q', '--no-pager', '-o', 'cat', '--since', f'@{since}', '--until', f'@{now}',
             '_COMM=sshd', '+', '_COMM=sshd-session', '+', '_COMM=useradd'],
            capture_output=True, timeout=10, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return res.stdout.decode(errors='replace').splitlines() if res.returncode == 0 else None


def check_logins(lines: list[str], known_ips: list[str], fails: dict) -> tuple[int, list[str], dict]:
    """Successful SSH logins (as root, or from an address never seen), bursts of failures, accounts created.
    `fails` counts each address's failures today, so an alert comes once FAILURES_TO_ALERT is reached."""
    new = 0
    known = set(known_ips)
    today = timezone.now().strftime('%Y-%m-%d')
    hour = timezone.now().strftime('%Y-%m-%d %H')
    counts: dict[str, int] = fails.get(today, {}) if isinstance(fails.get(today), dict) else {}
    added: dict[str, int] = {}
    for line in lines:
        if m := ACCEPTED_LOGIN.search(line):
            method, user, ip = m.groups()
            if user == 'root':
                new += raise_alert(
                    f'login:root:{ip}:{hour}', 'login', HIGH, f'root logged in over SSH from {ip}',
                    f'By {method}. Logging in straight as root leaves no trace of who it was; make sure it was you.',
                    'last -i | head')
            elif ip not in known:
                new += raise_alert(
                    f'login:new:{user}:{ip}', 'login', MEDIUM if _public(ip) else LOW, f'{user} logged in from {ip}',
                    f'Over SSH, by {method}, from an address never seen logging in here before. Fine if it was you.',
                    'last -i | head')
            known.add(ip)
        elif m := FAILED_LOGIN.search(line):
            added[m.group(1)] = added.get(m.group(1), 0) + 1
        elif m := NEW_USER.search(line):
            new += raise_alert(
                f'login:useradd:{m.group(1)}', 'change', MEDIUM, f'An account was created: {m.group(1)}',
                'Fine if you or a package installer made it; attackers add accounts to keep a way back in.',
                f'id {m.group(1)}')
    for ip, n in added.items():
        before = counts.get(ip, 0)
        counts[ip] = total = before + n
        if total < FAILURES_TO_ALERT:
            continue
        new += raise_alert(
            f'login:fail:{ip}:{today}', 'login', MEDIUM, f'{total} failed SSH logins from {ip} today',
            'Someone is guessing passwords or keys. Harmless while only keys can log in; otherwise block the address '
            'or install fail2ban.', f'sudo ufw deny from {ip}', bump=total if before < FAILURES_TO_ALERT else n)
    # Today's counts only, and at most the 1000 busiest addresses.
    top = dict(sorted(counts.items(), key=lambda kv: -kv[1])[:1000])
    return new, sorted(known)[-500:], {today: top}


# ---------------------------------------------------------------- files attackers use to stay

def _watched_files() -> list[str]:
    files = list(WATCHED_FILES)
    for d in WATCHED_DIRS:
        try:
            files += [f'{d}/{f.name}' for f in host_path(d).iterdir() if f.is_file()]
        except OSError:
            continue
    return files


def _lines(text: str) -> set[str]:
    return {line.strip() for line in text.splitlines() if line.strip() and not line.lstrip().startswith('#')}


def _digest(line: str) -> str:
    return hashlib.sha1(line.encode()).hexdigest()[:12]


def _authorized_keys() -> dict[str, str]:
    """The authorized_keys files to watch, by the name shown, with their text: the user's own and root's."""
    out = {}
    own = _host_home() / '.ssh' / 'authorized_keys'
    try:
        out['~/.ssh/authorized_keys'] = own.read_text(errors='replace')
    except OSError:
        pass
    root = _read('/root/.ssh/authorized_keys')
    if root is not None:
        out['/root/.ssh/authorized_keys'] = root
    return out


def check_files(known: dict[str, list[str]] | None) -> tuple[int, dict[str, list[str]]]:
    """New lines in crontabs, sudoers, ld.so.preload and authorized_keys, and new accounts in /etc/passwd. `known`
    holds each file's line digests (None the first time: what is there becomes the baseline)."""
    texts = {f: _read(f) for f in _watched_files()}
    texts.update(_authorized_keys())
    passwd = _read('/etc/passwd')
    if passwd is not None:
        texts['/etc/passwd'] = '\n'.join(line.split(':')[0] + ':' + (line.split(':')[2] if line.count(':') >= 2 else '')
                                         for line in passwd.splitlines())
    new, seen = 0, {}
    for name, text in texts.items():
        if text is None:
            continue
        lines = _lines(text)
        seen[name] = sorted(_digest(line) for line in lines)
        before = None if known is None else set(known.get(name, []))
        if name == '/etc/ld.so.preload' and lines:
            new += raise_alert(
                f'change:preload:{_digest("".join(sorted(lines)))}', 'change', HIGH, '/etc/ld.so.preload loads a library into every program',
                f'{", ".join(sorted(lines)[:3])}. Rootkits use it to hide files and processes; almost no machine needs it.',
                'cat /etc/ld.so.preload; ls -l $(cat /etc/ld.so.preload)')
            continue
        if before is None:
            continue
        added = [line for line in lines if _digest(line) not in before]
        if not added:
            continue
        if name == '/etc/passwd':
            for line in added:
                user, _, uid = line.partition(':')
                root = uid == '0'
                new += raise_alert(
                    f'change:passwd:{_digest(line)}', 'change', HIGH if root else MEDIUM,
                    f'{user} is a new {"account with root’s rights" if root else "account"}',
                    ('It has user id 0: every right root has. Attackers add one to keep a way back in.' if root else
                     'Fine if you or a package installer made it; attackers add accounts to keep a way back in.'),
                    f'sudo userdel {user}' if root else f'id {user}')
        elif name.endswith('authorized_keys'):
            for line in added:
                comment = line.split()[-1] if len(line.split()) > 2 else 'no comment'
                new += raise_alert(
                    f'change:keys:{name}:{_digest(line)}', 'change', HIGH if name.startswith('/root') else MEDIUM,
                    f'A key can now log in through {name}',
                    f'A new key ({comment}) was added. Whoever holds it can log in without a password: make sure you added it.',
                    f'cat {name}')
        else:
            new += raise_alert(
                f'change:file:{name}:{_digest("".join(sorted(added)))}', 'change', MEDIUM, f'{name} has new lines',
                f'“{added[0][:140]}”{f" and {len(added) - 1} more" if len(added) > 1 else ""}. Scheduled jobs and sudo '
                'rules are how attackers come back after a reboot; fine if you or an install just changed it.',
                f'sudo cat {name}')
    return new, seen


# ---------------------------------------------------------------- the tick

def tick(now: float = 0) -> int:
    """One pass of the watch, run every few seconds from the monitor's thread. Returns the alerts raised."""
    processes = monitor.snapshot('processes') or []
    ports = monitor.snapshot('ports') or []
    if not processes:
        return 0  # the monitor hasn't sampled yet
    base = _baseline()
    first = _state['ticks'] == 0
    new = check_processes(processes)
    new += check_connections(processes)
    # Ports come from the slower loop: wait for its first sample before taking a baseline from it.
    if ports or 'ports' in base:
        n, base['ports'] = check_ports(ports, processes, base.get('ports'))
        new += n
    memo = base.setdefault('auth', {})
    lines = _new_auth_lines(memo)
    _state['logins'] = lines is not None
    if lines:
        n, base['ips'], base['fails'] = check_logins(lines, base.get('ips', []), base.get('fails', {}))
        new += n
    n, base['files'] = check_files(base.get('files'))
    new += n
    _save_baseline(base)
    if first or _state['ticks'] % 360 == 0:
        _prune()
    _state['ticks'] += 1
    return new
