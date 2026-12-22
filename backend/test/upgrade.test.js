const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-upgrade-'));
process.env.MONITOR_DB_PATH = path.join(tmp, 'test.db');
process.env.NODE_ENV = 'test';
const db = require('../database');
const { dailyBrief, slowPages } = require('../dailyBrief');
const { buildPeriod } = require('../emailReports');
const { vitalsSummary } = require('../observability');
const { detectInsights } = require('../insights');
const { deployments } = require('../deployments');
const { browserComparison, getSeries } = require('../routes/visitorAnalytics');
test.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const id = name => db.prepare('SELECT id FROM apps WHERE name=?').get(name).id;
const bp = id('BestPresent English');
const now = Date.parse('2026-12-22T06:15:00Z');
const from = '2026-12-20T22:00:00.000Z', to = '2026-12-21T22:00:00.000Z';
const event = '2026-12-21T20:00:00.000Z';
let seq = 0;
function sample(app, page, device, value, flag = 0, at = event) {
    db.prepare(`INSERT INTO web_vitals (app_id,event_id,occurred_at,path,device,lcp_ms,automation_hint)
        VALUES (?,?,?,?,?,?,?)`).run(app, 'sample' + seq++, at, page, device, value, flag);
}

test('separates tablet, unknown, desktop and mobile by path with minimum valid samples', () => {
    for (let i = 0; i < 19; i++) sample(bp, '/', 'tablet', 19000);
    for (const hint of [1, 2, 3]) sample(bp, '/', 'tablet', 90000, hint);
    sample(bp, '/', 'tablet', 22000, 0, to);
    sample(bp, '/', 'tablet', null);
    sample(bp, '/', 'desktop', 1400);
    sample(bp, '/', 'mobile', 3000);
    sample(bp, '/', '', 2400);
    sample(bp, '/different', 'tablet', 8500);
    assert.equal(slowPages(db, from, to).pages.length, 0);
    sample(bp, '/', 'tablet', 24000);
    const report = vitalsSummary(db, bp, from, to);
    assert.equal(report.desktop.lcp_ms, 1400);
    assert.equal(report.mobile.lcp_ms, 3000);
    assert.equal(report.tablet.lcp_ms, 19000);
    assert.equal(report.unknown.lcp_ms, 2400);
    assert.equal(report.tablet.lcp_ms_samples, 21);
    assert.equal(report.overall.samples, 25);
    assert.equal(report.page_devices[0].samples, 20);
    assert.ok(report.page_devices[0].slow);
    assert.equal(report.tablet.pages[0].path, '/');
    assert.equal(report.desktop.pages.length, 0);
    assert.equal(slowPages(db, from, to).pages.length, 1);
});

test('all analytics sites qualify for per-page detection, without multiplying alerts', () => {
    const site = id('Miryam Zelig Preview');
    db.prepare('UPDATE apps SET reporting_enabled=0,analytics_enabled=1 WHERE id=?').run(site);
    for (let i = 0; i < 20; i++) {
        sample(site, '/threshold', 'mobile', 4000);
        sample(site, '/heavy', 'mobile', 5300);
        sample(site, '/heavier', 'mobile', 6900);
        sample(id('Server Monitor'), '/private', 'mobile', 18000);
    }
    const pages = slowPages(db, from, to).pages.filter(row => row.app_id === site);
    assert.deepEqual(pages.map(row => row.path), ['/heavier', '/heavy']);
    assert.ok(!slowPages(db, from, to).pages.some(row => row.path === '/private'));
    const alerts = detectInsights(db, now).filter(item => item.category === 'speed' && item.app_id === site);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].body, /6\.9/);
    assert.match(alerts[0].url, /#speed$/);
});

test('completed Israel day summary highlights unusual measured visits and separates contact clicks', () => {
    const insert = db.prepare(`INSERT INTO browser_signals (app_id,event_id,occurred_at,ip,visitor_hash,session_hash,visit_hash,path,automation_hint)
        VALUES (?, ?, ?, '192.0.2.1','v','s',?,'/',?)`);
    for (let d = 0; d <= 7; d++) {
        const date = new Date(Date.parse(event) - d * 86400000).toISOString();
        for (let i = 0; i < (d ? 6 : 32); i++) insert.run(bp, 'v' + seq++, date, 'visit' + seq, 0);
    }
    insert.run(bp, 'bot', event, 'bot', 1);
    insert.run(bp, 'after', to, 'after', 0);
    const brief = dailyBrief(db, now);
    assert.equal(brief.from, from);
    assert.equal(brief.to, to);
    assert.equal(brief.visits, 32);
    assert.equal(brief.before, 6);
    assert.equal(brief.clicks, 0);
    assert.equal(brief.highlights[0].kind, 'traffic');
    assert.equal(brief.highlights[0].app_id, bp);
    assert.equal(brief.speeds.from, '2026-12-14T22:00:00.000Z');
    assert.ok(brief.highlights.some(row => row.kind === 'speed'));
    const range = { from, to, duration: 86400000 };
    const comparison = browserComparison(null, range);
    assert.equal(comparison.sites.find(row => row.app_id === bp).browser_signal_sessions, 32);
    assert.equal(comparison.sites.find(row => row.app_id === id('Alenu')).browser_signal_sessions, 0);
    const full = getSeries(bp, range);
    assert.deepEqual(browserComparison(bp, range).series, full.map(({ bucket, browser_signal_visitors, browser_signal_page_views }) =>
        ({ bucket, browser_signal_visitors, browser_signal_page_views })));
});

test('spring and autumn report days use local midnights, including the transition hour', () => {
    for (const [date, hours] of [['2026-03-28', 23], ['2026-10-26', 25]]) {
        const period = buildPeriod('daily', new Date(date + 'T09:00:00Z'));
        assert.equal((Date.parse(period.to) - Date.parse(period.from)) / 3600000, hours);
        const brief = dailyBrief(db, Date.parse(date + 'T09:00:00Z'));
        assert.equal(brief.from, period.from);
        assert.equal(brief.to, period.to);
    }
});

test('deployment history keeps runtime starts separate, scopes changes and omits private queue fields', () => {
    const app = id('Server Monitor');
    const insert = db.prepare('INSERT INTO metrics (app_id,timestamp,response_ms) VALUES (?,?,?)');
    insert.run(app, '2026-12-22 05:32:00', 110);
    insert.run(app, '2026-12-22 06:08:00', 230);
    insert.run(bp, '2026-12-22 06:08:00', 23000);
    db.prepare("INSERT INTO deploy_events(app_id,at,kind) VALUES (?,?,'start')").run(app, '2026-12-22T06:02:00Z');
    db.prepare("INSERT INTO status_events(app_id,status,started_at) VALUES (?,'offline',?)").run(app, '2026-12-22T06:03:00Z');
    const first = { app: 'server-monitor', revision: 'a'.repeat(40), queued: now - 1000000, started: now - 900000,
        finished: now - 600000, status: 'success', owner: 'private' };
    const history = [first, { ...first, status: 'failed' }, { ...first, revision: 'b'.repeat(40) }, { ...first, app: 'unrelated' }];
    const active = [{ ...first, status: 'waiting', child: 'private' }];
    const result = deployments(db, now, { active, history });
    assert.equal(result.active.length, 1);
    assert.equal(result.history.length, 3);
    assert.equal(result.starts.length, 1);
    assert.equal(result.history[0].previous, 'b'.repeat(40));
    assert.equal(result.history[0].impact.before.ms, 110);
    assert.equal(result.history[0].impact.after.ms, 230);
    assert.equal(result.history[0].impact.outage, '2026-12-22T06:03:00Z');
    assert.ok(!JSON.stringify(result).includes('private'));
    assert.equal(deployments(db, now, null).available, false);
});

test('page and 404 reads stay indexed without full-request secondary indexes', () => {
    const plan = filter => db.prepare('EXPLAIN QUERY PLAN SELECT path FROM visitor_events WHERE app_id=? AND is_bot=0 AND occurred_at>=? AND occurred_at<? AND ' + filter)
        .all(bp, from, to).map(row => row.detail).join(' ');
    assert.match(plan('is_page_view=1'), /idx_visitor_app_pages/);
    assert.match(plan('is_page_view=0 AND status=404'), /idx_visitor_app_missing/);
    assert.ok(!db.pragma('index_list(visitor_events)').some(i => /^idx_visitor_events_app_(bot|page)_time$/.test(i.name)));
});
