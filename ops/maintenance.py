#!/usr/bin/env python3
"""Production maintenance: verified snapshots, narrow retention, observable health."""
import argparse
from contextlib import closing
import datetime as dt
import fcntl
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
from urllib.parse import urlsplit
import sqlite3
import subprocess
import sys
import tempfile
import tarfile
import time
import zlib

STATE = Path('/var/lib/lawebs-maintenance')
BACKUPS = STATE / 'backups'
DATABASES = {
    'on-your-way': '/root/OnYourWay/backend/prisma/prod.db',
    'sos': '/root/sos-landing-standalone/data/analytics.db',
    'server-monitor': '/root/ServerMonitor/backend/monitor.db',
    'koralevents': '/opt/koralevents/shared/data/koral.sqlite',
    'koralevents2': '/opt/koralevents2/shared/data/koral.sqlite',
    'seder': '/var/lib/seder/seder.db',
    'dfus-suppliers': '/var/lib/dfus-reuven/store/suppliers.db',
    'yomuledet': '/var/lib/yomuledet/yomuledet.db',
    'bestpresent-en': '/var/lib/bestpresent-en/bestpresent.db',
    'bestpresent': '/var/lib/bestpresent/bestpresent.db',
}
ASSETS = {
    'maavar-encrypted': Path('/opt/maavar/shared/export'),
    'manager': Path('/root/Manager_Site/data'),
    'seder-whatsapp-auth': Path('/var/lib/seder/whatsapp-auth'),
    'koral-uploads': Path('/opt/koralevents/shared/uploads'),
    'koral2-uploads': Path('/opt/koralevents2/shared/uploads'),
    'dfus-store': Path('/var/lib/dfus-reuven/store'),
    'dfus-legacy-quotes': Path('/var/lib/dfus-reuven/quotes'),
    'yomuledet-uploads': Path('/var/lib/yomuledet/uploads'),
    'bestpresent-en-uploads': Path('/var/lib/bestpresent-en/uploads'),
    'bestpresent-uploads': Path('/var/lib/bestpresent/uploads'),
    'ball-coaster-library': Path('/var/lib/private/ball-coaster'),
}
# Their apps never write into a file they have finished: a new one takes its place. A copy made while files
# come and go holds all the others whole, which is not so for a store that is rewritten in place.
WRITTEN_ONCE = {'koral-uploads', 'koral2-uploads', 'yomuledet-uploads', 'bestpresent-uploads', 'bestpresent-en-uploads'}
FREE_FLOOR = 512 * 1024**2
BACKUP_BUDGET = 2 * 1024**3
AUTH_KEY = Path('/root/.server-monitor-auth-key')
AUTH_KEY_BACKUP = Path('/root/server-monitor-key-backups/auth.key')
SERVICES = ['nginx', 'ssh', 'pm2-root', 'koralevents', 'koralevents2', 'fail2ban']
# BestPresent's own domain is its catalog address; its first one, under lawebs.co.il, is checked here.
URLS = ['https://alenu.co.il/', 'https://lawebs.co.il/', 'https://lawebs.co.il/Koralevents2/api/health',
        'https://lawebs.co.il/Koralevents/api/health', 'https://vee-app.co.il/', 'https://lawebs.co.il/bestpresent/']
EXPECTED_PM2 = {'dfus-reuven-live', 'manager-site', 'on-your-way-backend',
                'on-your-way-frontend', 'pinhas-ratzon-form', 'seder-live',
                'seder-whatsapp', 'seder-calendar', 'server-monitor', 'sos-landing-standalone',
                'video-library-api'}
TRACKER_URLS = ['https://pinhasratzon.co.il/', 'https://www.dfusreuven.co.il/',
                'https://lawebs.co.il/', 'https://lawebs.co.il/Koralevents',
                'https://lawebs.co.il/Koralevents2', 'https://alenu.co.il/', 'https://alenu.co.il/miluim', 'https://lawebs.co.il/cv/',
                'https://lawebs.co.il/PizzaManager/p/oven-demo/']
GROWTH_URLS = ['https://pinhasratzon.co.il/',
               'https://lawebs.co.il/', 'https://lawebs.co.il/Koralevents', 'https://lawebs.co.il/Koralevents2',
               'https://lawebs.co.il/seder', 'https://vee-app.co.il/', 'https://vee-app.co.il/OnYourWay',
               'https://lawebs.co.il/pdf-studio/', 'https://www.dfusreuven.co.il/',
               'https://miryamzelig.co.il/', 'https://sosbaderech.co.il/',
               'https://alenu.co.il/', 'https://alenu.co.il/miluim', 'https://lawebs.co.il/cv/']

MONITOR_LOG = '/var/log/nginx/monitor_host_access.log'
UNOWNED_HOST_REQUESTS = 40
# Not sites of their own. A leading dot is every name under that domain: each BestPresent gift may have one.
INFRASTRUCTURE_HOSTS = {'monitor.vee-app.co.il', '63.250.61.126.sslip.io', '.bestpresent.co.il', '.bestpresent.gift'}

def run(args, timeout=60):
    p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if p.returncode:
        raise RuntimeError(f'{args[0]} failed ({p.returncode}): {p.stderr[-800:]}')
    return p.stdout.strip()

def write_json(path, data):
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as f:
        temp = Path(f.name)
        f.write(json.dumps(data, indent=2) + '\n')
    temp.replace(path)

def sha256(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

# Large snapshots are stored as <name>.sqlite.gz; restore with `gunzip -k` before use.
COMPRESSED_DATABASES = {'server-monitor'}


def compress_verified(path):
    """Gzip a verified snapshot and keep only the archive once it decompresses to identical bytes."""
    archive = path.with_name(path.name + '.gz')
    with path.open('rb') as src, gzip.open(archive, 'wb', compresslevel=6) as dst:
        shutil.copyfileobj(src, dst, 1024 * 1024)
    digest = hashlib.sha256()
    with gzip.open(archive, 'rb') as f:
        while chunk := f.read(1024 * 1024):
            digest.update(chunk)
    if digest.hexdigest() != sha256(path):
        archive.unlink()
        raise RuntimeError(f'Compressed backup verification failed: {path.name}')
    path.unlink()
    return archive


# GNU tar's two complaints about a folder in use, both with exit status 1. "File shrank ...; padding
# with zeros" is also status 1 and is not among them: that copy is damaged.
FOLDER_IN_USE = re.compile(r'tar: .*: (?:file changed as we read it|File removed before we read it)')


def archive_folder(source, dest, excludes=(), written_once=False):
    """Archive a folder its app may be writing to; returns tar's complaints about what changed meanwhile.

    The snapshot is one for all apps, so one write at 03:00 must not cost everyone the night's backup:
    whatever ends with exit status 1 is tried again after a pause, for a quiet copy. Only a folder whose files
    are written once is kept although it changed again, and only when FOLDER_IN_USE is all tar had to say.
    """
    command = ['tar', *excludes, '-czf', str(dest), '-C', str(source), '.']
    for pause in (0, 2, 20):
        time.sleep(pause)
        # The C locale keeps the messages in English; names in them may be any bytes.
        p = subprocess.run(command, capture_output=True, encoding='utf-8', errors='replace', timeout=180,
                           env={**os.environ, 'LC_ALL': 'C'})
        if p.returncode != 1:
            break
        complaints = [line for line in p.stderr.split('\n') if line]
        if pause and written_once and complaints and all(map(FOLDER_IN_USE.fullmatch, complaints)):
            return complaints
    if p.returncode:
        raise RuntimeError(f'tar failed ({p.returncode}): {p.stderr[-800:]}')
    return []


def read_back(path):
    """Read an archive to its very end. gzip's checksum comes after tar's end marker, where tarfile stops, and
    nothing before it notices a changed bit in a picture, which gzip stores as it is."""
    try:
        with gzip.open(path) as stream:
            with tarfile.open(fileobj=stream, mode='r|', bufsize=1024 * 1024) as archive:
                for member in archive:
                    if member.isfile():
                        f = archive.extractfile(member)
                        while f.read(1024 * 1024):
                            pass
            while stream.read(1024 * 1024):
                pass
    except (OSError, EOFError, zlib.error, tarfile.TarError) as exc:
        raise RuntimeError(f'Backup archive damaged: {path.name}: {exc}') from exc


def source_bytes():
    """What a snapshot copies, before compression. A missing path counts nothing here; it fails the snapshot itself."""
    files = [Path(source + suffix) for source in DATABASES.values() for suffix in ('', '-wal')]
    for folder in ASSETS.values():
        files.extend(Path(base) / name for base, _, names in os.walk(folder) for name in names)
    total = 0
    for path in files:
        try:
            total += path.lstat().st_size
        except OSError:
            pass  # gone meanwhile, or no WAL
    return total


def snapshot():
    size = source_bytes()
    if shutil.disk_usage('/').free < size + FREE_FLOOR:
        raise RuntimeError(f'Less than {(size + FREE_FLOOR) // 1024**2} MiB free ({size // 1024**2} MiB to copy); backup refused')
    stamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    staging = BACKUPS / ('.partial-' + stamp)
    staging.mkdir(mode=0o700)
    try:
        # Keep the TOTP encryption key out of general database/PC backup manifests.
        if AUTH_KEY.exists():
            if AUTH_KEY.is_symlink() or AUTH_KEY.stat().st_size != 32:
                raise RuntimeError('Invalid ServerMonitor authentication key')
            AUTH_KEY_BACKUP.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if AUTH_KEY_BACKUP.parent.is_symlink() or AUTH_KEY_BACKUP.is_symlink():
                raise RuntimeError('Unsafe authentication key backup path')
            AUTH_KEY_BACKUP.parent.chmod(0o700)
            with tempfile.NamedTemporaryFile(dir=AUTH_KEY_BACKUP.parent, delete=False) as key_copy:
                temp_key = Path(key_copy.name)
                key_copy.write(AUTH_KEY.read_bytes())
            temp_key.chmod(0o600)
            if sha256(temp_key) != sha256(AUTH_KEY):
                temp_key.unlink()
                raise RuntimeError('Authentication key backup verification failed')
            temp_key.replace(AUTH_KEY_BACKUP)
        for name, source in DATABASES.items():
            if not Path(source).is_file():
                raise RuntimeError(f'Missing required database: {source}')
            dest = staging / (name + '.sqlite')
            deadline = time.monotonic() + 120
            def progress(status, remaining, total):
                if time.monotonic() > deadline:
                    raise TimeoutError(f'Backup timed out: {name}')
            with closing(sqlite3.connect(Path(source).as_uri() + '?mode=ro', uri=True)) as src:
                with closing(sqlite3.connect(dest)) as dst:
                    src.backup(dst, pages=256, progress=progress, sleep=0.1)
                    if dst.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                        raise RuntimeError(f'Backup integrity failure: {name}')
            if name in COMPRESSED_DATABASES:
                compress_verified(dest)
        changed = {}
        for name, source in ASSETS.items():
            if not source.is_dir():
                raise RuntimeError(f'Missing required assets: {source}')
            dest = staging / (name + '.tar.gz')
            # SQLite gets its own online snapshot; never restore a live WAL copy
            # from the file archive over the verified suppliers snapshot.
            excludes = ['--exclude=./suppliers.db', '--exclude=./suppliers.db-wal', '--exclude=./suppliers.db-shm'] if name == 'dfus-store' else []
            changes = archive_folder(source, dest, excludes, name in WRITTEN_ONCE)
            read_back(dest)
            if changes:
                changed[name] = changes
        if changed:
            # Travels with the snapshot, to the PC too: which of these copies is the doubtful one, and which files in it.
            write_json(staging / 'changed-while-copied.json', {name + '.tar.gz': changes for name, changes in changed.items()})
        manifest = {p.name: {'bytes': p.stat().st_size, 'sha256': sha256(p)}
                    for p in staging.iterdir() if p.is_file()}
        write_json(staging / 'manifest.json', manifest)
        final = BACKUPS / stamp
        staging.rename(final)
        write_json(STATE / 'backup-status.json', {'completed': time.time(), 'path': str(final), 'files': manifest,
                                                  'changed_while_copied': {name: len(changes) for name, changes in changed.items()}})
        prune_snapshots()
        return str(final)
    except BaseException:
        if staging.exists():
            shutil.rmtree(staging)
        raise

def prune_snapshots():
    previous = sorted((p for p in BACKUPS.iterdir() if re.fullmatch(r'\d{8}T\d{6}Z', p.name)
                       and p.is_dir() and not p.is_symlink() and (p / 'manifest.json').is_file()))
    sizes = {p: sum(f.stat().st_size for f in p.iterdir() if f.is_file()) for p in previous}
    total = sum(sizes.values())
    removed = []
    for p in previous:
        created = dt.datetime.strptime(p.name, '%Y%m%dT%H%M%SZ').replace(tzinfo=dt.timezone.utc).timestamp()
        age = time.time() - created
        if age <= 7 * 86400 or p in previous[-7:]:
            continue
        ack = STATE / 'pc-acknowledgements' / (p.name + '.json')
        acknowledged = False
        if ack.is_file():
            acknowledged = json.loads(ack.read_text()).get('manifest_sha256') == sha256(p / 'manifest.json')
        if acknowledged or age > 30 * 86400 or total > BACKUP_BUDGET:
            if p.resolve().parent != BACKUPS.resolve():
                raise RuntimeError('Unsafe backup retention path')
            shutil.rmtree(p)
            total -= sizes[p]
            removed.append({'snapshot': p.name, 'pc_verified': acknowledged})
    write_json(STATE / 'retention-status.json', {'checked': time.time(), 'bytes': total,
               'removed': removed, 'over_budget': total > BACKUP_BUDGET})

RELEASE_BASES = [Path('/opt') / name for name in ('koralevents', 'koralevents2', 'maavar', 'lawebs-portfolio',
                                                  'cv-manager', 'pizza-manager-platform', 'desk', 'allsee',
                                                  'yomuledet', 'whatsapp-bot', 'bestpresent', 'bestpresent-en')]
BUILD_ROOTS = [Path(p) for p in (
    '/root/OnYourWay/frontend', '/root/sos-landing-standalone',
    '/root/DfusReuven-live', '/root/Seder', '/root/PDFStudio')]
NPX_ROOT = Path('/root/.npm/_npx')
# Commit-named releases, or timestamp-named ones (20261017T202728Z, 20261011-162324).
RELEASE_NAME = re.compile(r'[0-9a-f]{40}(?:-[A-Za-z0-9-]+)?|\d{8}(?:T\d{6}Z|-\d{6})')
LIVE_COPY_ROOTS = [Path(p) for p in ('/root/Seder', '/root/DfusReuven-live')]
# Only dated, explicitly named deployment artifacts qualify. Keep three per family,
# the most recent day, and anything referenced by a process or a current dependency.
RETENTION_GROUPS = [
    (Path('/root'), r'Seder\.previous-\d{8}-\d{6}-[0-9a-f]{8}', 3),
    (Path('/root'), r'(?:LibiDiamonds|DfusReuven)-live\.rollback(?:-\d{8}[A-Za-z0-9-]*)?', 0, 7 * 86400),
    (Path('/root/Seder.releases'), r'\d{8}-\d{6}-[0-9a-f]{8}', 3),
    (Path('/root/deployment-backups/seder'), r'\d{8}-\d{6}-[0-9a-f]{8}', 3),
    (Path('/root/deployment-backups'), r'pinhas-[A-Za-z0-9-]+-\d{8}', 3),
    (Path('/root/deployment-backups'), r'pdf-studio-\d{8}-\d{6}\.tar\.gz', 3),
    (Path('/root/server-monitor-backups'), r'(?:release-before|daily-check|compact-ui|strong-ui|concise-ui|tech-ui|email-redesign|fleet-console|growth)-\d{8}(?:-\d{6}|T\d{6}Z)', 3),
    (Path('/root/server-monitor-backups'), r'visitor-coverage-\d{8}-\d{6}', 3),
    (Path('/root/server-monitor-backups'), r'growth-coverage-\d{8}-\d{6}', 3),
    (Path('/root/server-monitor-backups'), r'monitor-\d{8}-\d{6}\.db', 3),
    (Path('/root/server-monitor-backups'), r'host-log-before-\d{8}-\d{6}\.conf', 3),
]
LEGACY_BACKUP_ROOT = Path('/root/db_backups')
LEGACY_BACKUP_NAME = re.compile(r'(?:vee_database|on_your_way_prod|sos_landing_analytics|server_monitor|manager_site)_\d{8}_\d{6}\.(?:sqlite|tar)\.gz')

def tree_bytes(path):
    if path.is_symlink():
        return 0
    if path.is_file():
        return path.stat().st_size
    return sum(p.stat().st_size for p in path.rglob('*') if p.is_file() and not p.is_symlink())

def process_paths():
    paths = set()
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            paths.add((proc / 'cwd').resolve(strict=True))
            for argument in (proc / 'cmdline').read_bytes().split(b'\0'):
                if argument.startswith(b'/'):
                    candidate = Path(os.fsdecode(argument))
                    if candidate.exists():
                        paths.add(candidate.resolve(strict=True))
        except (OSError, RuntimeError):
            pass
    return paths

def protected_releases(base, processes):
    root = (base / 'releases').resolve(strict=True)
    current = (base / 'current').resolve(strict=True)
    if current.parent != root:
        raise RuntimeError(f'Unexpected live release: {current}')
    protected = {current}
    for target in [*processes, (current / 'node_modules').resolve(), (current / '.next').resolve()]:
        if target.is_relative_to(root) and target != root:
            protected.add(root / target.relative_to(root).parts[0])
    return root, protected

def remove_candidate(path, boundary, apply):
    # Reject a symlink at the target or anywhere between the boundary and target.
    if path.is_symlink() or boundary.is_symlink() or path.resolve() != path.absolute() or not path.resolve().is_relative_to(boundary.resolve()) or path.resolve() == boundary.resolve():
        raise RuntimeError(f'Unsafe cleanup path: {path}')
    item = {'path': str(path), 'bytes': tree_bytes(path)}
    if apply:
        if path.is_dir():
            shutil.rmtree(path)
        else:
            path.unlink()
    return item

def deployment_order(path):
    # Renaming a checkout preserves its old directory mtime; use the release name.
    stamp = re.search(r'(?<!\d)(\d{8})(?:[-T](\d{6}))?(?:Z)?', path.name)
    if not stamp:
        return path.stat().st_mtime
    try:
        return dt.datetime.strptime(stamp[1] + (stamp[2] or '000000'), '%Y%m%d%H%M%S').replace(tzinfo=dt.timezone.utc).timestamp()
    except ValueError:
        return None

def prune_deployment_artifacts(processes, apply):
    candidates, errors = [], []
    protected = set(processes)
    for live in LIVE_COPY_ROOTS:
        for target in (live, live / 'node_modules', live / '.next', live / 'public'):
            if target.exists():
                protected.add(target.resolve())
    for group in RETENTION_GROUPS:
        boundary, pattern, keep = group[:3]
        minimum_age = group[3] if len(group) > 3 else 86400
        if not boundary.is_dir() or boundary.is_symlink():
            continue
        versions = sorted((p for p in boundary.iterdir() if re.fullmatch(pattern, p.name)
                           and not p.is_symlink() and (p.is_file() or p.is_dir()) and deployment_order(p) is not None),
                          key=lambda p: (deployment_order(p), p.stat().st_mtime), reverse=True)
        for target in versions[keep:]:
            if target.stat().st_mtime >= time.time() - minimum_age or any(p == target or p.is_relative_to(target) for p in protected):
                continue
            try:
                candidates.append(remove_candidate(target, boundary, apply))
            except Exception as exc:
                errors.append(str(exc))
    # These databases/assets now have verified snapshots in the single backup store.
    if LEGACY_BACKUP_ROOT.is_dir() and not LEGACY_BACKUP_ROOT.is_symlink():
        for target in LEGACY_BACKUP_ROOT.iterdir():
            if (LEGACY_BACKUP_NAME.fullmatch(target.name) and target.is_file() and not target.is_symlink()
                    and target.stat().st_mtime < time.time() - 7 * 86400):
                try:
                    candidates.append(remove_candidate(target, LEGACY_BACKUP_ROOT, apply))
                except Exception as exc:
                    errors.append(str(exc))
    return candidates, errors

def cleanup(apply=False, releases=True):
    candidates, errors = [], []
    # Avoid touching caches/release staging while a production build is running.
    for command in Path('/proc').glob('[0-9]*/cmdline'):
        try:
            value = command.read_bytes().replace(b'\0', b' ')
            if re.search(rb'(?:next(?:/dist/bin/next)?|vite) +build|npm +run +build', value):
                return {'applied': apply, 'bytes': 0, 'files': [], 'errors': [], 'skipped': 'build in progress'}
        except (OSError, PermissionError):
            pass
    processes = process_paths()
    if releases:
        artifacts, artifact_errors = prune_deployment_artifacts(processes, apply)
        candidates.extend(artifacts)
        errors.extend(artifact_errors)
    for base in RELEASE_BASES:
        if not base.exists():
            continue
        try:
            root, protected = protected_releases(base, processes)
            versions = sorted((p for p in root.iterdir() if RELEASE_NAME.fullmatch(p.name) and p.is_dir() and not p.is_symlink()), key=lambda p: p.stat().st_mtime, reverse=True)
            keep = protected | set(versions[:3])
            if releases:
                for version in versions:
                    if version not in keep and version.stat().st_mtime < time.time() - 86400:
                        candidates.append(remove_candidate(version, root, apply))
            incoming = base / 'incoming'
            if releases and incoming.is_dir() and not incoming.is_symlink():
                files = sorted((p for p in incoming.iterdir() if re.fullmatch('(?:' + RELEASE_NAME.pattern + r')\.tar\.gz', p.name) and p.is_file() and not p.is_symlink()), key=lambda p:p.stat().st_mtime, reverse=True)
                protected_hashes = {p.name[:40] for p in keep} | {p.name for p in keep}
                for archive in files[3:]:
                    stem = archive.name[:-len('.tar.gz')]
                    if archive.name[:40] not in protected_hashes and stem not in protected_hashes and archive.stat().st_mtime < time.time() - 86400:
                        candidates.append(remove_candidate(archive, incoming, apply))
            # Only compiler caches; preserve runtime image and fetch caches.
            for version in versions:
                if not version.exists():
                    continue
                for kind in ('webpack', 'swc'):
                    cache = version / '.next/cache' / kind
                    if cache.exists():
                        candidates.append(remove_candidate(cache, root, apply))
        except Exception as exc:
            errors.append(str(exc))
    for base in BUILD_ROOTS:
        for kind in ('webpack', 'swc'):
            cache = base / '.next/cache' / kind
            try:
                if cache.exists():
                    candidates.append(remove_candidate(cache, base, apply))
            except Exception as exc:
                errors.append(str(exc))
    # NPX installations are disposable but keep recently used and running entries.
    npx = NPX_ROOT
    if npx.is_dir() and not npx.is_symlink():
        for directory in npx.iterdir():
            if directory.is_dir() and not directory.is_symlink() and directory.stat().st_mtime < time.time() - 7 * 86400 and not any(p.is_relative_to(directory) for p in processes):
                try:
                    candidates.append(remove_candidate(directory, npx, apply))
                except Exception as exc:
                    errors.append(str(exc))
    return {'applied': apply, 'bytes': sum(p['bytes'] for p in candidates), 'files': candidates, 'errors': errors}

DEPENDENCY_DIRS = ('node_modules', '.next/node_modules', '.next/standalone/node_modules')

def dedupe_release_dependencies(apply=True):
    """Hard-link identical files across the immutable dependency trees of retained releases."""
    if not shutil.which('hardlink'):
        return [{'skipped': 'hardlink unavailable'}]
    results = []
    for base in RELEASE_BASES:
        root = base / 'releases'
        if not root.is_dir() or root.is_symlink():
            continue
        targets = [release / name for release in sorted(root.iterdir())
                   if RELEASE_NAME.fullmatch(release.name) and release.is_dir() and not release.is_symlink()
                   for name in DEPENDENCY_DIRS
                   if (release / name).is_dir() and not (release / name).is_symlink()]
        if len(targets) < 2:
            continue
        args = ['nice', '-n', '19', 'ionice', '-c3', 'hardlink', '--ignore-time', '--quiet', *(['--dry-run'] if not apply else []), *map(str, targets)]
        try:
            run(args, timeout=900)
            results.append({'base': str(base), 'ok': True})
        except Exception as exc:
            results.append({'base': str(base), 'ok': False, 'error': str(exc)})
    return results

def housekeeping():
    results = []
    commands = [(['journalctl', '--rotate'], 30), (['journalctl', '--vacuum-time=7d', '--vacuum-size=200M'], 60), (['apt-get', 'clean'], 60)]
    cache = Path('/root/.npm/_cacache')
    disk = shutil.disk_usage('/')
    fs = os.statvfs('/')
    available = fs.f_bavail * fs.f_frsize
    disk_percent = 100 * disk.used / (disk.used + available)
    if cache.is_dir() and not cache.is_symlink() and (disk_percent >= 70 or tree_bytes(cache) > 128 * 1024**2):
        commands.append((['npm', 'cache', 'clean', '--force'], 120))
    for args, timeout in commands:
        try:
            run(args, timeout=timeout)
            results.append({'command': args[:2], 'ok': True})
        except Exception as exc:
            results.append({'command': args[:2], 'ok': False, 'error': str(exc)})
    return results

def catalog_health(pm2_status, db_path=Path('/root/ServerMonitor/backend/monitor.db')):
    """Check the declarative catalog without relying on traffic or copying user data."""
    errors, warnings = [], []
    with closing(sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True)) as db:
        rows = db.execute('SELECT name,pm2_name,systemd_unit,url,health_url,alerts_enabled FROM apps').fetchall()
    registered = {row[1] for row in rows if row[1]}
    for name, status in pm2_status.items():
        if status == 'online' and name not in registered and name != 'pm2-logrotate':
            errors.append(f'Running PM2 process missing from monitor catalog: {name}')
    for name, process, unit, public_url, health_url, alerts in rows:
        if process and pm2_status.get(process) != 'online':
            message = f'Catalog runtime not online: {name} ({process})'
            (warnings if alerts == 0 else errors).append(message)
        if unit:
            try:
                run(['systemctl', 'is-active', unit], timeout=10)
            except Exception:
                errors.append(f'Catalog service not active: {name} ({unit})')
        for url in {public_url, health_url} - {None, ''}:
            try:
                landed = run(['curl', '--silent', '--show-error', '--location', '--fail', '--max-time', '10', '--output', '/dev/null',
                              '--write-out', '%{url_effective}', url], timeout=15)
                moved = moved_host(url, landed)
                if url == public_url and moved:
                    errors.append(f'Site moved: {name} now answers at {moved}; update its catalog address and measurement')
            except Exception:
                errors.append(f'Catalog HTTP check failed: {name}')
    warnings.extend(unowned_hosts(rows_hosts(db_path)))
    return errors, warnings

def bare_host(url):
    return (urlsplit(url).hostname or '').lower().removeprefix('www.')

def moved_host(url, landed):
    """The new host when a site now answers somewhere else; www and http redirects are not moves."""
    before, after = bare_host(url), bare_host(str(landed).strip())
    return after if after and after != before else ''

def rows_hosts(db_path):
    with closing(sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True)) as db:
        rows = db.execute('SELECT url,health_url,log_host FROM apps').fetchall()
    owned = set()
    for url, health_url, log_host in rows:
        owned.update(bare_host(value) for value in (url, health_url) if value)
        owned.update(host.strip().lower().removeprefix('www.') for host in (log_host or '').split('|'))
    return owned - {''}

def unowned_hosts(owned, log=MONITOR_LOG, minimum=UNOWNED_HOST_REQUESTS):
    """A real domain getting traffic that no monitored site owns is traffic nobody is measuring."""
    try:
        with open(log, 'rb') as source:
            source.seek(0, 2)
            source.seek(max(0, source.tell() - 1024 * 1024))
            lines = source.read().decode('utf8', 'replace').splitlines()[1:]
    except OSError:
        return []
    counts = {}
    for line in lines:
        match = re.search(r'"([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})"\s*$', line)
        # Only pages actually served count: a retired domain's 410s and http-to-https redirects are accounted for.
        if match and re.search(r'" 2\d\d ', line):
            host = match.group(1).removeprefix('www.')
            counts[host] = counts.get(host, 0) + 1
    return [f'No monitored site owns {host} ({count} recent requests)' for host, count in sorted(counts.items())
            if count >= minimum and host not in owned and not infrastructure(host)]

def infrastructure(host):
    return host in INFRASTRUCTURE_HOSTS or any(name.startswith('.') and host.endswith(name) for name in INFRASTRUCTURE_HOSTS)

def updates_status(simulate=None, now=None):
    """Pending package updates from a simulated upgrade (no lock, nothing installed), once a day.
    unattended-upgrades installs security fixes on its own, so security updates still pending two
    days later mean it is not working."""
    now = now or time.time()
    output = simulate() if simulate else run(['apt-get', '-s', '-o', 'Debug::NoLocking=1', 'upgrade'], timeout=180)
    installs = [line for line in output.splitlines() if line.startswith('Inst ')]
    security = sum(1 for line in installs if '-security' in line)
    try:
        previous = json.loads((STATE / 'updates.json').read_text())
    except Exception:
        previous = {}
    since = (previous.get('security_since') or now) if security else None
    status = {'checked': now, 'pending': len(installs), 'security': security, 'security_since': since}
    write_json(STATE / 'updates.json', status)
    return status

def daily():
    try:
        run(['bash', '/root/ServerMonitor/ops/update-city-db.sh'], timeout=150)
    except Exception as exc:
        print(f'City database refresh: {exc}')
    before = shutil.disk_usage('/').free
    # Cache cleanup must work even when free space is too low for a snapshot.
    pre = cleanup(True, releases=False)
    routine = housekeeping()
    try:
        updates_status()
    except Exception as exc:
        routine.append({'ok': False, 'error': f'Update check: {exc}'})
    location = snapshot()
    changed = json.loads((STATE / 'backup-status.json').read_text())['changed_while_copied']
    post = cleanup(True, releases=True)
    dedupe = dedupe_release_dependencies()
    result = {'completed': time.time(), 'backup': location, 'changed_while_copied': changed, 'pre_cleanup': pre,
              'cleanup': post, 'housekeeping': routine, 'dependency_dedupe': dedupe,
              'net_freed_bytes': shutil.disk_usage('/').free - before}
    write_json(STATE / 'daily-status.json', result)
    errors = pre['errors'] + post['errors'] + [x['error'] for x in routine if not x['ok']] + [x['error'] for x in dedupe if 'error' in x]
    if errors:
        raise RuntimeError('Maintenance partially failed: ' + '; '.join(errors))
    (STATE / 'daily-failure.json').unlink(missing_ok=True)
    write_summary(result)
    return result

def write_summary(result=None, error=None):
    lines = ['Server Cleanup Summary', 'Updated: ' + dt.datetime.now(dt.timezone.utc).isoformat()]
    if error:
        lines.append('ERROR: ' + str(error))
    else:
        lines += ['Verified backup: ' + result['backup'],
                  'Changed while copied: ' + (', '.join(sorted(result['changed_while_copied'])) or 'nothing'),
                  f"Net freed: {result['net_freed_bytes'] / 1024**2:.1f} MiB",
                  f"Removed items: {len(result['pre_cleanup']['files']) + len(result['cleanup']['files'])}",
                  'Current releases, newest three versions and running-process releases preserved.']
    Path('/var/log/server_cleanup_summary.log').write_text('\n'.join(lines) + '\n')

def visitor_health(db_path=Path('/root/ServerMonitor/backend/monitor.db'), now=None):
    errors = []
    now = time.time() if now is None else now
    try:
        with closing(sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True)) as db:
            rows = db.execute('SELECT a.name, a.log_path, s.last_ingested_at FROM apps a LEFT JOIN visitor_ingestion_state s ON s.app_id=a.id WHERE a.analytics_enabled=1').fetchall()
        for name, log_path, last in rows:
            if not log_path or not Path(log_path).is_file():
                errors.append(f'Visitor log missing: {name}')
            if not last:
                errors.append(f'Visitor ingestion not initialized: {name}')
            elif now - dt.datetime.strptime(last, '%Y-%m-%d %H:%M:%S').replace(tzinfo=dt.timezone.utc).timestamp() > 300:
                errors.append(f'Visitor ingestion stalled: {name}')
        # Browsers reach the site but the shared log records no page: a server block is
        # writing to its own access log only (see ops/ensure-monitor-logging.py).
        week = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=7)).isoformat()
        with closing(sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True)) as db:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            gaps = [] if not {'browser_signals', 'visitor_events'} <= tables else db.execute('''SELECT a.name FROM apps a WHERE a.analytics_enabled = 1
                AND (SELECT COUNT(*) FROM browser_signals b WHERE b.app_id = a.id AND b.automation_hint = 0 AND b.occurred_at >= ?) >= 20
                AND NOT EXISTS (SELECT 1 FROM visitor_events e WHERE e.app_id = a.id AND e.is_page_view = 1 AND e.occurred_at >= ?)''', (week, week)).fetchall()
        errors.extend(f'Server log records no pages: {name}' for (name,) in gaps)
        with closing(sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True)) as db:
            if 'source_outcomes' in tables:
                state = db.execute("SELECT value FROM monitor_metadata WHERE key='desk-outcomes'").fetchone()
                if not state or json.loads(state[0]).get('status') != 'ok':
                    errors.append('Desk attribution export unavailable')
    except Exception as exc:
        errors.append(f'Visitor ingestion check failed: {exc}')
    return errors

CHECKER_FAULT = re.compile(r'did not complete|could not finish|runtime budget')


def last_verified(result):
    """When the browser last actually reached the sites (older results lack `verified`)."""
    return result.get('verified', 0 if result.get('errors') else result.get('checked', 0))


def browser_health(force=False, warnings=None):
    result_path = STATE / 'browser-check.json'
    try:
        result = json.loads(result_path.read_text())
    except (FileNotFoundError, ValueError):
        result = {}
    started = time.time() * 1000
    if force or started - result.get('checked', 0) >= 6 * 3600000:
        prior = result
        try:
            # systemd serializes starts and bounds the entire Chromium process tree.
            run(['systemctl', 'start', 'lawebs-browser-check.service'], timeout=210)
        except Exception:
            try:
                result = json.loads(result_path.read_text())
            except (FileNotFoundError, ValueError):
                result = {}
            if result.get('checked', 0) < started or not result.get('errors'):
                write_json(result_path, {'checked': time.time() * 1000, 'verified': last_verified(prior), 'errors': [
                    'Browser check did not complete; inspect lawebs-browser-check.service'],
                    'failures': [{'check': 'runner', 'area': 'checker', 'site': None}], 'checks': []})
    try:
        result = json.loads(result_path.read_text())
    except (FileNotFoundError, ValueError):
        return ['Portfolio/monitor browser check result missing']
    errors, now = [], time.time() * 1000
    failures = result.get('failures')
    if failures is None:
        failures = [{'area': 'checker' if CHECKER_FAULT.search(text) else 'unknown'} for text in result.get('errors', [])]
    sites = sorted({item.get('site') for item in failures if item.get('area') == 'site' and item.get('site')})
    screens = sorted({item.get('check') for item in failures if item.get('area') == 'monitor' and item.get('check')})
    if sites:
        errors.append('Site browser check failed: ' + ', '.join(sites))
    if screens:
        errors.append('Monitor dashboard check failed: ' + ', '.join(screens[:3]))
    if any(item.get('area') == 'unknown' for item in failures):
        errors.append('Portfolio/monitor browser or tracking check failed; see browser-check.json')
    if any(item.get('area') == 'checker' for item in failures):
        # A checker fault is not a site outage; it alerts once the sites go unverified for two runs.
        hours = (now - last_verified(result)) / 3600000
        if force or hours > 13:
            errors.append(f'Browser check has not completed for {min(int(hours), 999)} hours')
        elif warnings is not None:
            warnings.append('Browser check could not run; sites were not verified this time')
    if now - result.get('checked', 0) > 7 * 3600000:
        errors.append('Portfolio/monitor browser check is stale')
    return errors


def backup_health(now=None):
    """The newest snapshot's age and the folders that kept changing under it, and what all the snapshots take."""
    errors, warnings = [], []
    try:
        last = json.loads((STATE / 'backup-status.json').read_text())
        if (now or time.time()) - last['completed'] > 36 * 3600:
            errors.append('Last successful backup is older than 36 hours')
        if last.get('changed_while_copied'):
            warnings.append('Newest backup was copied while these changed: ' + ', '.join(sorted(last['changed_while_copied'])))
    except Exception:
        errors.append('No successful verified backup recorded')
    try:
        kept = json.loads((STATE / 'retention-status.json').read_text())
        if kept['over_budget']:
            warnings.append(f"Backups take {kept['bytes'] / 1024**3:.1f} GiB, over their budget of {BACKUP_BUDGET // 1024**3} GiB")
    except (FileNotFoundError, ValueError, KeyError, TypeError):
        pass
    return errors, warnings


def health():
    errors, warnings = [], []
    disk = shutil.disk_usage('/')
    fs = os.statvfs('/')
    available = fs.f_bavail * fs.f_frsize
    used = round(100 * disk.used / (disk.used + available), 1)
    if used >= 90:
        errors.append(f'Disk usage {used}%')
    elif used >= 80:
        warnings.append(f'Disk usage {used}%')
    for service in SERVICES:
        try:
            run(['systemctl', 'is-active', service])
        except Exception:
            errors.append(f'Service not active: {service}')
    try:
        apps = json.loads(run(['/usr/bin/pm2', 'jlist']))
        statuses = {p['name']: p['pm2_env']['status'] for p in apps}
        for name in EXPECTED_PM2:
            if statuses.get(name) != 'online':
                errors.append(f'PM2 process not online: {name}')
        catalog_errors, catalog_warnings = catalog_health(statuses)
        errors.extend(catalog_errors)
        warnings.extend(catalog_warnings)
    except Exception as exc:
        errors.append(f'PM2 inspection: {exc}')
    for url in URLS:
        try:
            code = run(['curl', '--silent', '--show-error', '--location', '--fail',
                        '--retry', '1', '--max-time', '20', '--output', '/dev/null',
                        '--write-out', '%{http_code}', url])
            if code != '200':
                errors.append(f'HTTP {code}: {url}')
        except Exception:
            errors.append(f'HTTP check failed: {url}')
    errors.extend(visitor_health())
    errors.extend(browser_health(warnings=warnings))
    for url in set(TRACKER_URLS + GROWTH_URLS):
        try:
            html = run(['curl', '--silent', '--show-error', '--location', '--fail', '--compressed', '--max-time', '10', url], timeout=15)
            if url in TRACKER_URLS and 'src="/.well-known/server-monitor-visitor.js"' not in html:
                errors.append(f'Browser tracker missing: {url}')
            if url in GROWTH_URLS and 'src="/.well-known/server-monitor-growth.js"' not in html:
                errors.append(f'Growth tracker missing: {url}')
        except Exception:
            errors.append(f'Browser tracker check failed: {url}')
    for cert in Path('/etc/letsencrypt/live').glob('*/cert.pem'):
        try:
            run(['openssl', 'x509', '-checkend', str(21 * 86400), '-noout', '-in', str(cert)])
        except Exception:
            errors.append(f'Certificate expires within 21 days: {cert.parent.name}')
    backup_errors, backup_warnings = backup_health()
    errors.extend(backup_errors)
    warnings.extend(backup_warnings)
    try:
        failed = json.loads((STATE / 'daily-failure.json').read_text())
        errors.append('Last maintenance failed: ' + failed['error'])
    except FileNotFoundError:
        pass
    mem = dict((line.split(':')[0], int(line.split()[1]) * 1024) for line in Path('/proc/meminfo').read_text().splitlines() if len(line.split()) >= 2)
    if mem.get('MemAvailable', 0) < 128 * 1024**2:
        warnings.append('Available RAM below 128 MiB; no automatic process termination or cache drops')
    if Path('/var/run/reboot-required').exists():
        warnings.append('OS reboot required; manual maintenance window needed')
    try:
        updates = json.loads((STATE / 'updates.json').read_text())
        if updates.get('security') and time.time() - updates['security_since'] > 2 * 86400:
            warnings.append(f"Security updates pending for over two days: {updates['security']}")
    except (FileNotFoundError, ValueError, KeyError, TypeError):
        updates = None
    result = {'checked': time.time(), 'disk_used_percent': used, 'free_bytes': disk.free, 'memory_available_bytes': mem.get('MemAvailable'), 'swap_used_bytes': mem.get('SwapTotal', 0) - mem.get('SwapFree', 0),
              'updates': updates, 'errors': errors, 'warnings': warnings}
    write_json(STATE / 'health.json', result)
    print(json.dumps(result, indent=2), flush=True)
    return bool(errors)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['daily', 'health', 'plan', 'browser'])
    args = parser.parse_args()
    os.umask(0o077)
    STATE.mkdir(mode=0o700, exist_ok=True)
    BACKUPS.mkdir(mode=0o700, exist_ok=True)
    with (STATE / (args.mode + '.lock')).open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('Another run already holds the lock')
        if args.mode == 'browser':
            errors = browser_health(force=True)
            print(json.dumps({'errors': errors}), flush=True)
            return int(bool(errors))
        if args.mode == 'plan':
            print(json.dumps(cleanup(False), indent=2))
            return 0
        if args.mode == 'daily':
            try:
                result = daily()
                print(json.dumps(result, indent=2), flush=True)
            except Exception as exc:
                write_json(STATE / 'daily-failure.json', {'failed': time.time(), 'error': str(exc)})
                write_summary(error=exc)
                raise
        return int(health())

if __name__ == '__main__':
    sys.exit(main())
