const fs = require('node:fs');

const STATE = '/var/lib/lawebs-deploy/state.json';
const PROJECTS = new Map([
    ['server-monitor', ['server-monitor', 'ServerMonitor']],
    ['gameprototype', ['kaid-coop.service', 'KaidGame']],
    ['dfus-reuven', ['dfus-reuven-live', null]],
    ['bestpresent-en', ['bestpresent-en.service', 'BestPresentEN']],
    ['bestpresent', ['bestpresent.service', 'BestPresent']]
]);
const iso = ms => new Date(ms).toISOString();
const sqlTime = ms => iso(ms).slice(0, 19).replace('T', ' ');
const WINDOW = 30 * 60000;

function readQueue() {
    try {
        if (fs.statSync(STATE).size > 65536) return null;
        const data = JSON.parse(fs.readFileSync(STATE, 'utf8'));
        if (!Array.isArray(data.active) || !Array.isArray(data.history)) return null;
        if (data.active.length) {
            const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
            const alive = key => {
                if (!key) return false;
                const [id, pid, ticks] = key.split(':');
                if (id !== boot || !/^\d+$/.test(pid)) return false;
                try {
                    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
                    const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
                    return !['Z', 'X'].includes(fields[0]) && fields[19] === ticks;
                } catch { return false; }
            };
            for (const job of data.active) {
                if (!alive(job.owner) && !alive(job.child)) job.status = 'interrupted';
            }
        }
        return data;
    } catch { return null; }
}

// Restrict the response to known catalog matches and numeric or allowlisted
// fields. Never send process identities, commands, environment or raw JSON.
function deployments(db, now = Date.now(), queue = readQueue()) {
    const apps = db.prepare('SELECT id, name, pm2_name, systemd_unit FROM apps').all();
    const timing = db.prepare(`SELECT ROUND(AVG(response_ms)) ms, COUNT(response_ms) samples FROM metrics
        WHERE app_id = ? AND timestamp >= ? AND timestamp < ?`);
    const outage = db.prepare(`SELECT started_at FROM status_events
        WHERE app_id = ? AND status <> 'online' AND started_at >= ? AND started_at < ?
        ORDER BY started_at LIMIT 1`);
    function impact(id, start, end) {
        return {
            before: timing.get(id, sqlTime(start - WINDOW), sqlTime(start)),
            after: timing.get(id, sqlTime(end), sqlTime(Math.min(now, end + WINDOW))),
            outage: outage.get(id, iso(start), iso(Math.min(now, end + WINDOW)))?.started_at || null
        };
    }
    const valid = ms => Number.isSafeInteger(ms) && ms > 0 && ms <= now + 60000;
    const jobs = [];
    if (queue) {
        for (const job of [...queue.active.slice(0, 24), ...queue.history.slice(0, 96)]) {
            if (!job || !PROJECTS.has(job.app) || !valid(job.queued) ||
                !['waiting', 'running', 'success', 'failed', 'expired', 'interrupted'].includes(job.status) ||
                typeof job.revision !== 'string' || !/^(?:[a-f0-9]{40}|\d{8}-\d{6})$/.test(job.revision)) continue;
            const [runtime, repo] = PROJECTS.get(job.app);
            const app = apps.find(row => row.pm2_name === runtime || row.systemd_unit === runtime);
            if (!app) continue;
            const git = repo && job.revision.length === 40;
            jobs.push({
                app_id: app.id, name: app.name, status: job.status, revision: job.revision,
                repo: git ? repo : null, queued: iso(job.queued),
                started: valid(job.started) ? iso(job.started) : null,
                finished: valid(job.finished) ? iso(job.finished) : null
            });
        }
    }
    const active = jobs.filter(row => ['waiting', 'running'].includes(row.status));
    const history = jobs.filter(row => !active.includes(row)).slice(0, 30);
    for (const job of history) {
        const earlier = jobs.slice(jobs.indexOf(job) + 1).find(row => row.app_id === job.app_id && row.status === 'success');
        job.previous = earlier?.revision || null;
        if (job.started && job.finished && ['success','failed'].includes(job.status)) {
            job.impact = impact(job.app_id, Date.parse(job.started), Date.parse(job.finished));
        }
    }
    const starts = db.prepare(`SELECT d.app_id, d.at, a.name FROM deploy_events d JOIN apps a ON a.id = d.app_id
        WHERE d.kind = 'start' AND d.at >= ? AND d.at <= ? ORDER BY d.at DESC LIMIT 20`)
        .all(iso(now - 30 * 86400000), iso(now));
    for (const row of starts) row.impact = impact(row.app_id, Date.parse(row.at), Date.parse(row.at));
    return { available: Boolean(queue), active, history, starts };
}

module.exports = { deployments };
