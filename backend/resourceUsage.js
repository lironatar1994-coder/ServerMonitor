const fs = require('fs');
const path = require('path');
const { getSystemdSnapshot } = require('./systemd');
const { execFile, execFileSync } = require('child_process');

const STORAGE_CACHE_MS = 30 * 60 * 1000;
let storageCache = { fetchedAt: 0, snapshot: null, pending: null };

const PROJECTS = [
    { id: 'lawebs', name: 'LA webs', path: '/opt/lawebs-portfolio', dependencies: [] },
    { id: 'pinhas', name: 'Pinhas Ratzon', path: '/root/PinhasRatzon', dependencies: ['/root/PinhasRatzon/form-service/node_modules'] },
    { id: 'pinhas-static', name: 'Pinhas Ratzon published', path: '/var/www/PinhasRatzon-domain', dependencies: [] },
    { id: 'koral', name: 'Koral Events', path: '/opt/koralevents2', dependencies: ['/opt/koralevents2/current/node_modules'] },
    { id: 'koral2', name: 'Koral Events 2', path: '/opt/koralevents', dependencies: ['/opt/koralevents/current/node_modules'] },
    { id: 'maavar', name: 'Alenu CRM', path: '/opt/maavar', dependencies: ['/opt/maavar/current/node_modules'] },
    { id: 'cv-manager', name: 'CV Manager', path: '/opt/cv-manager', dependencies: ['/opt/cv-manager/current/node_modules'] },
    { id: 'pizza-manager', name: 'Pizza Manager', path: '/opt/pizza-manager-platform', dependencies: ['/opt/pizza-manager-platform/current/node_modules'] },
    { id: 'pizza-manager-legacy', name: 'Pizza Manager (old static build)', path: '/opt/pizza-manager', type: 'rollback', dependencies: [] },
    { id: 'desk', name: 'Desk', path: '/opt/desk', dependencies: [] },
    { id: 'allsee', name: 'AllSee', path: '/opt/allsee', dependencies: [] },
    { id: 'video-library', name: 'Video Library', path: '/opt/video-library', dependencies: [] },
    { id: 'alenu', name: 'Alenu', path: '/opt/lawebs-alenu', dependencies: [] },
    { id: 'mila-tova', name: 'Mila Tova CV', path: '/opt/mila-tova', dependencies: [] },
    { id: 'ball-coaster', name: 'Ball Coaster', path: '/var/www/ball-coaster', dependencies: [] },
    { id: 'ball-coaster-api', name: 'Ball Coaster library', path: '/opt/ball-coaster-api', dependencies: [] },
    { id: 'ball-coaster-data', name: 'Ball Coaster published coasters', path: '/var/lib/private/ball-coaster', type: 'data' },
    { id: 'yomuledet', name: 'יומולדת', path: '/opt/yomuledet', dependencies: [] },
    { id: 'yomuledet-data', name: 'יומולדת persistent data', path: '/var/lib/yomuledet', type: 'data' },
    { id: 'bestpresent-en', name: 'BestPresent English', path: '/opt/bestpresent-en', dependencies: ['/opt/bestpresent-en/current/node_modules'] },
    { id: 'bestpresent-en-data', name: 'BestPresent English persistent data', path: '/var/lib/bestpresent-en', type: 'data' },
    { id: 'bestpresent', name: 'BestPresent', path: '/opt/bestpresent', dependencies: ['/opt/bestpresent/current/node_modules'] },
    { id: 'bestpresent-data', name: 'BestPresent persistent data', path: '/var/lib/bestpresent', type: 'data' },
    { id: 'whatsapp-bot', name: 'Desk · וואטסאפ', path: '/opt/whatsapp-bot', dependencies: ['/opt/whatsapp-bot/current/node_modules'] },
    { id: 'whatsapp-bot-data', name: 'Desk · וואטסאפ pairing state', path: '/var/lib/whatsapp-bot', type: 'data' },
    { id: 'on-your-way', name: 'On Your Way', path: '/root/OnYourWay', dependencies: ['/root/OnYourWay/backend/node_modules', '/root/OnYourWay/frontend/node_modules', '/root/OnYourWay/admin/node_modules'] },
    { id: 'pdf-studio', name: 'PDF Studio', path: '/root/PDFStudio', dependencies: ['/root/PDFStudio/node_modules'] },
    { id: 'seder', name: 'Seder', path: '/root/Seder', dependencies: ['/root/Seder/node_modules'] },
    { id: 'sos', name: 'SOS Landing', path: '/root/sos-landing-standalone', dependencies: ['/root/sos-landing-standalone/node_modules'] },
    { id: 'server-monitor', name: 'Server Monitor', path: '/root/ServerMonitor', dependencies: ['/root/ServerMonitor/backend/node_modules', '/root/ServerMonitor/frontend/node_modules'] },
    { id: 'manager-site', name: 'Manager Site', path: '/root/Manager_Site', dependencies: ['/root/Manager_Site/node_modules'] },
    { id: 'dfus-reuven-live', name: 'Dfus Reuven', path: '/root/DfusReuven-live', dependencies: [] },
    { id: 'dfus-reuven-data', name: 'Dfus Reuven persistent data', path: '/var/lib/dfus-reuven/store', type: 'data' },
    { id: 'miryam-zelig', name: 'Miryam Zelig', path: '/root/Miryam_Zelig', dependencies: [] }
];

const OTHER_STORAGE = [
    { id: 'maintenance-backups', name: 'Verified daily backups', path: '/var/lib/lawebs-maintenance/backups', type: 'backup' },
    { id: 'seder-releases', name: 'Seder release archives', path: '/root/Seder.releases', type: 'backup' },
    { id: 'seder-data', name: 'Seder persistent data', path: '/var/lib/seder', type: 'data' },
    { id: 'monitor-backups', name: 'Monitor backups', path: '/root/server-monitor-backups', type: 'backup' },
    { id: 'deployment-backups', name: 'Deployment backups', path: '/root/deployment-backups', type: 'backup' },
    { id: 'retired-archives', name: 'Retired app archives', path: '/root/retired-20261020', type: 'backup' },
    { id: 'crm-backups', name: 'CRM backups', path: '/root/crm-backups', type: 'backup' },
    { id: 'dfus-deployments', name: 'Dfus Reuven deployment copies', path: '/root/dfus-reuven-deployments', type: 'backup' },
    { id: 'postgresql', name: 'PostgreSQL data', path: '/var/lib/postgresql', type: 'data' },
    { id: 'database-backups', name: 'Database backups', path: '/root/db_backups', type: 'backup' },
    { id: 'pm2-logs', name: 'PM2 logs', path: '/root/.pm2/logs', type: 'log' },
    { id: 'system-logs', name: 'System logs', path: '/var/log', type: 'log' },
    { id: 'npm-cache', name: 'NPM cache', path: '/root/.npm', type: 'cache' },
    { id: 'apt-lists', name: 'APT package lists', path: '/var/lib/apt/lists', type: 'cache' },
    { id: 'node-runtimes', name: 'Node runtimes', path: '/root/.nvm', type: 'runtime' }
];

function parseProcessTable(output) {
    return String(output || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const match = line.match(/^(\d+)\s+(\d+)\s+([0-9.]+)\s+(\d+)\s+(.*)$/);
            if (!match) return null;
            return {
                pid: Number(match[1]),
                ppid: Number(match[2]),
                cpu: Number(match[3]) || 0,
                rss_bytes: (Number(match[4]) || 0) * 1024,
                command: match[5]
            };
        })
        .filter(Boolean);
}

function collectProcessTree(rootPid, processes) {
    const byParent = new Map();
    processes.forEach((process) => {
        if (!byParent.has(process.ppid)) byParent.set(process.ppid, []);
        byParent.get(process.ppid).push(process);
    });
    const byPid = new Map(processes.map((process) => [process.pid, process]));
    const collected = [];
    const pending = [Number(rootPid)];
    const seen = new Set();
    while (pending.length) {
        const pid = pending.pop();
        if (!pid || seen.has(pid)) continue;
        seen.add(pid);
        const process = byPid.get(pid);
        if (process) collected.push(process);
        (byParent.get(pid) || []).forEach((child) => pending.push(child.pid));
    }
    return collected;
}

function buildApplicationUsage(pm2Processes, apps, processes, totalMemory) {
    const appByPm2 = new Map(apps.filter((app) => app.pm2_name).map((app) => [app.pm2_name, app]));
    return pm2Processes
        .filter((process) => Number(process.pid) > 0)
        .map((process) => {
            const app = process.systemd_unit ? apps.find((item) => item.systemd_unit === process.systemd_unit) : appByPm2.get(process.name);
            const tree = collectProcessTree(process.pid, processes);
            const root = tree.find((item) => item.pid === Number(process.pid));
            const memoryBytes = tree.reduce((sum, item) => sum + item.rss_bytes, 0);
            const swapBytes = tree.reduce((sum, item) => sum + (item.swap_bytes || 0), 0);
            const cpuPercent = tree.reduce((sum, item) => sum + item.cpu, 0);
            const dominant = tree.reduce((largest, item) => !largest || item.rss_bytes > largest.rss_bytes ? item : largest, null);
            const wrapperBytes = root?.rss_bytes || Number(process.monit?.memory) || 0;
            return {
                app_id: app?.id || null,
                name: app?.name || process.name,
                pm2_name: process.systemd_unit ? null : process.name,
                systemd_unit: process.systemd_unit || null,
                runtime_manager: process.systemd_unit ? 'systemd' : 'pm2',
                status: process.status || process.pm2_env?.status || 'unknown',
                pid: Number(process.pid),
                process_count: tree.length,
                cpu_percent: cpuPercent,
                memory_bytes: memoryBytes,
                swap_bytes: swapBytes,
                footprint_bytes: memoryBytes + swapBytes,
                memory_percent: totalMemory ? (memoryBytes / totalMemory) * 100 : 0,
                wrapper_memory_bytes: wrapperBytes,
                child_memory_bytes: Math.max(0, memoryBytes - wrapperBytes),
                dominant_process: dominant?.command || process.name
            };
        })
        .sort((a, b) => b.footprint_bytes - a.footprint_bytes);
}

function readProcessSwapBytes(pid) {
    try {
        const match = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmSwap:\s+(\d+)\s+kB$/m);
        return match ? Number(match[1]) * 1024 : 0;
    } catch (error) {
        return 0;
    }
}

function readProcessTable() {
    if (process.platform !== 'linux') return [];
    const output = execFileSync('/bin/ps', ['-eo', 'pid=,ppid=,pcpu=,rss=,args='], {
        encoding: 'utf8',
        timeout: 3000
    });
    return parseProcessTable(output).map((process) => ({
        ...process,
        swap_bytes: readProcessSwapBytes(process.pid)
    }));
}

function readDuSizes(targets) {
    const existing = targets.filter((target) => fs.existsSync(target.path));
    if (!existing.length || process.platform !== 'linux') return Promise.resolve(new Map());
    return new Promise((resolve, reject) => {
        const useIonice = fs.existsSync('/usr/bin/ionice');
        const command = useIonice ? '/usr/bin/ionice' : '/usr/bin/du';
        const args = useIonice
            ? ['-c', '3', '/usr/bin/du', '-s', '-x', '-B1', '--', ...existing.map((target) => target.path)]
            : ['-s', '-x', '-B1', '--', ...existing.map((target) => target.path)];
        execFile(command, args, {
            encoding: 'utf8',
            timeout: 20000,
            maxBuffer: 1024 * 1024
        }, (error, output) => {
            if (error) return reject(error);
            const sizes = new Map();
            output.split('\n').filter(Boolean).forEach((line) => {
                const match = line.match(/^(\d+)\s+(.+)$/);
                if (match) sizes.set(path.normalize(match[2]), Number(match[1]) || 0);
            });
            resolve(sizes);
        });
    });
}

function deploymentCopyTargets(entries, root = '/root') {
    return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()
        && /^(?:Seder\.previous-\d{8}-\d{6}-[0-9a-f]{8}|(?:LibiDiamonds|DfusReuven)-live\.rollback-\d{8}[A-Za-z0-9-]*)$/.test(entry.name))
        .map((entry) => ({ id: entry.name, name: entry.name.replace('Seder.previous-', 'Seder rollback '),
            path: path.posix.join(root, entry.name), type: 'rollback', dependencies: [path.posix.join(root, entry.name, 'node_modules')] }));
}

async function buildStorageSnapshot(diskTotal, readSizes = readDuSizes) {
        // One bounded directory listing includes retained deployment copies in ownership.
        let copies = [];
        try { copies = deploymentCopyTargets(await fs.promises.readdir('/root', { withFileTypes: true })); } catch { /* Existing roots still report if /root is unavailable. */ }
        const targets = [...PROJECTS, ...copies];
        const projectSizes = await readSizes(targets);
        // Data-only roots have no node_modules; they must not break the whole scan.
        const dependencyTargets = targets.flatMap((project) => (project.dependencies || []).map((dependencyPath) => ({ path: dependencyPath })));
        const dependencySizes = await readSizes(dependencyTargets);
        const otherSizes = await readSizes(OTHER_STORAGE);
        const projects = targets
            .filter((project) => projectSizes.has(path.normalize(project.path)))
            .map((project) => {
                const bytes = projectSizes.get(path.normalize(project.path)) || 0;
                const dependencyBytes = (project.dependencies || []).reduce((sum, dependencyPath) => sum + (dependencySizes.get(path.normalize(dependencyPath)) || 0), 0);
                return {
                    id: project.id,
                    name: project.name,
                    path: project.path,
                    type: project.type || 'application',
                    bytes,
                    dependency_bytes: dependencyBytes,
                    dependency_percent: bytes ? (dependencyBytes / bytes) * 100 : 0,
                    disk_percent: diskTotal ? (bytes / diskTotal) * 100 : 0
                };
            })
            .sort((a, b) => b.bytes - a.bytes);
        const other = OTHER_STORAGE
            .filter((item) => otherSizes.has(path.normalize(item.path)))
            .map((item) => ({
                ...item,
                bytes: otherSizes.get(path.normalize(item.path)) || 0,
                disk_percent: diskTotal ? ((otherSizes.get(path.normalize(item.path)) || 0) / diskTotal) * 100 : 0
            }))
            .sort((a, b) => b.bytes - a.bytes);
        return {
            updated_at: new Date().toISOString(),
            cached: false,
            projects,
            other,
            top_level: [],
            totals: {
                project_bytes: projects.reduce((sum, item) => sum + item.bytes, 0),
                dependency_bytes: projects.reduce((sum, item) => sum + item.dependency_bytes, 0),
                rollback_bytes: projects.filter((item) => item.type === 'rollback').reduce((sum, item) => sum + item.bytes, 0),
                backup_bytes: other.filter((item) => item.type === 'backup').reduce((sum, item) => sum + item.bytes, 0),
                log_bytes: other.filter((item) => item.type === 'log').reduce((sum, item) => sum + item.bytes, 0),
                cache_bytes: other.filter((item) => item.type === 'cache').reduce((sum, item) => sum + item.bytes, 0)
            }
        };
}

function startStorageRefresh(diskTotal) {
    const refresh = buildStorageSnapshot(diskTotal)
        .then((snapshot) => {
            storageCache.fetchedAt = Date.now();
            storageCache.snapshot = snapshot;
            return snapshot;
        })
        .catch((error) => {
            storageCache.snapshot = { ...(storageCache.snapshot || { projects: [], other: [], top_level: [], totals: {} }), error: error.message };
            // Expose errors to polling clients and retry after one minute.
            storageCache.fetchedAt = Date.now() - STORAGE_CACHE_MS + 60000;
        })
        .finally(() => {
            if (storageCache.pending === refresh) storageCache.pending = null;
        });
    storageCache.pending = refresh;
    return refresh;
}

async function getStorageSnapshot(diskTotal) {
    const now = Date.now();
    if (storageCache.snapshot && now - storageCache.fetchedAt < STORAGE_CACHE_MS) {
        return { ...storageCache.snapshot, cached: true };
    }

    // Do not hold CPU, RAM and disk availability behind the first directory scan.
    // The visible dashboard polls again in 15 seconds and reuses this single refresh.
    if (!storageCache.pending) startStorageRefresh(diskTotal);
    if (storageCache.snapshot) return { ...storageCache.snapshot, cached: true, refreshing: true };
    return { cached: false, refreshing: true };
}

async function getResourceUsage({ pm2Processes, apps, totalMemory, diskTotal }) {
    try {
        const processes = readProcessTable();
        const applications = buildApplicationUsage([...pm2Processes, ...getSystemdSnapshot(apps)], apps, processes, totalMemory);
        const ownerByPid = new Map();
        applications.forEach((application) => {
            collectProcessTree(application.pid, processes).forEach((process) => ownerByPid.set(process.pid, application.name));
        });
        return {
            updated_at: new Date().toISOString(),
            applications,
            top_memory_processes: [...processes]
                .sort((a, b) => b.rss_bytes - a.rss_bytes)
                .slice(0, 12)
                .map((process) => ({ ...process, owner: ownerByPid.get(process.pid) || null })),
            top_cpu_processes: [...processes]
                .sort((a, b) => b.cpu - a.cpu)
                .slice(0, 12)
                .map((process) => ({ ...process, owner: ownerByPid.get(process.pid) || null })),
            storage: await getStorageSnapshot(diskTotal)
        };
    } catch (error) {
        return { updated_at: new Date().toISOString(), applications: [], top_memory_processes: [], top_cpu_processes: [], storage: await getStorageSnapshot(diskTotal), error: error.message };
    }
}

module.exports = { buildApplicationUsage, buildStorageSnapshot, collectProcessTree, deploymentCopyTargets, getResourceUsage, parseProcessTable };
