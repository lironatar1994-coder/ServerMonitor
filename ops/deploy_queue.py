#!/usr/bin/env python3
"""Root CLI for one-at-a-time deployments. No daemon, shell parsing or stored commands."""
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

ROOT = Path('/var/lib/lawebs-deploy')
APPS = {'server-monitor', 'dfus-reuven', 'bestpresent-en', 'bestpresent', 'gameprototype'}
MAX_WAIT = 90 * 60
BOOT = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
LEGACY_LOCKS = [Path('/run') / f'{name}-deploy.lock' for name in ('bestpresent', 'bestpresent-en', 'gameprototype')]
LEGACY_LOCKS.append(Path('/var/lock/dfus-reuven-deploy.lock'))


def legacy_busy(paths):
    # An installer started outside the queue may already have its own lock.
    # Probe existing files only and close each descriptor before starting a
    # child: the installer itself acquires the same project lock.
    for path in paths:
        try:
            with path.open('rb') as handle:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except FileNotFoundError:
            continue
        except BlockingIOError:
            return True
    return False


def identity(pid):
    try:
        fields = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
        return None if fields[0] in ('Z', 'X') else f'{BOOT}:{pid}:{fields[19]}'
    except (FileNotFoundError, ProcessLookupError):
        return None


def alive(job):
    for key in ('owner', 'child'):
        value = job.get(key)
        if value and identity(int(value.split(':')[1])) == value:
            return True
    return False


def finish(state, job, result):
    state['active'].remove(job)
    for key in ('owner', 'child'):
        job.pop(key, None)
    job.update(status=result, finished=int(time.time() * 1000))
    state['history'] = [job] + state['history'][:95]


@contextmanager
def locked(root):
    root.mkdir(mode=0o700, exist_ok=True)
    path = root / 'state.json'
    with (root / 'guard').open('a') as guard:
        fcntl.flock(guard, fcntl.LOCK_EX)
        raw = path.read_text() if path.exists() else ''
        state = json.loads(raw) if raw else {'active': [], 'history': []}
        for item in state['active'][:]:
            if not alive(item):
                finish(state, item, 'interrupted')
        yield state
        payload = json.dumps(state, separators=(',', ':'))
        if payload == raw:
            return
        tmp = root / 'state.new'
        with tmp.open('w') as fp:
            os.fchmod(fp.fileno(), 0o600)
            fp.write(payload)
        tmp.replace(path)


def run(app, revision, command, root=ROOT, timeout=MAX_WAIT, interval=1, locks=()):
    if app not in APPS or not re.fullmatch(r'[a-f0-9]{40}|[0-9]{8}-[0-9]{6}', revision) or not command:
        raise ValueError('Invalid project, revision or command')
    ticket = uuid.uuid4().hex
    with locked(root) as state:
        if len(state['active']) >= 24:
            raise RuntimeError('Deployment queue full')
        state['active'].append(dict(ticket=ticket, app=app, revision=revision, owner=identity(os.getpid()),
                                    queued=int(time.time() * 1000), status='waiting'))
        print(f"[deploy] {app} {revision[:12]} position {len(state['active'])}", file=sys.stderr, flush=True)
    deadline = time.monotonic() + timeout
    result = 'failed'
    try:
        while True:
            with locked(root) as state:
                current = state['active'][0]
                if current['ticket'] == ticket and not legacy_busy(locks):
                    current.update(status='running', started=int(time.time() * 1000))
                    # Preserve stdin for installers piped in from tar. No lock handles
                    # are inherited by daemons that may outlive this deployment.
                    child = subprocess.Popen(command, close_fds=True)
                    current['child'] = identity(child.pid)
                    break
            if time.monotonic() >= deadline:
                result = 'expired'
                return 75
            time.sleep(interval)
        code = child.wait()
        result = 'success' if code == 0 else 'failed'
        return code if code >= 0 else 128 - code
    finally:
        with locked(root) as state:
            job = next(item for item in state['active'] if item['ticket'] == ticket)
            # Never release a running installer on an interrupted wait.
            if not job.get('child') or not alive({'child': job['child']}):
                finish(state, job, result)


if __name__ == '__main__':
    if os.geteuid() or len(sys.argv) < 5 or sys.argv[3] != '--':
        sys.exit('Usage as root: lawebs-deploy PROJECT REVISION -- PROGRAM [ARGS...]')
    # A dropped SSH connection must not start the next job over a live child.
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    sys.exit(run(sys.argv[1], sys.argv[2], sys.argv[4:], locks=LEGACY_LOCKS))
