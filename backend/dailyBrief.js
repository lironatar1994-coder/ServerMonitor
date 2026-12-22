// Read only. The existing digest, authenticated overview and speed insights
// use the same page threshold. Never mix tablet samples into desktop timings.
const { buildPeriod, israelDayStart } = require('./emailReports');
const { pageSpeeds, notFoundPages } = require('./observability');
const deviceName = { mobile: 'נייד', desktop: 'מחשב', tablet: 'טאבלט', unknown: 'מכשיר לא ידוע' };
const seconds = ms => (ms / 1000).toFixed(1);

function slowPages(db, from, to) {
    const read = db.prepare(`SELECT path, device, lcp_ms FROM web_vitals
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ?
        AND automation_hint = 0 AND lcp_ms IS NOT NULL`);
    const sites = db.prepare('SELECT id, name FROM apps WHERE analytics_enabled = 1').all();
    const pages = [];
    let measured = 0;
    for (const site of sites) {
        const speeds = pageSpeeds(read.all(site.id, from, to));
        if (speeds.some(row => row.samples >= 20)) measured++;
        for (const row of speeds.filter(item => item.slow)) {
            pages.push({ ...row, app_id: site.id, name: site.name, device_label: deviceName[row.device] });
        }
    }
    return { from, to, measured, sites: sites.length,
        pages: pages.sort((a, b) => b.lcp_ms - a.lcp_ms || b.samples - a.samples) };
}

function dailyBrief(db, now = Date.now()) {
    const { from, to, previousFrom, periodKey } = buildPeriod('daily', new Date(now));
    const week = israelDayStart(now, -7);
    const speeds = slowPages(db, week, to);
    const baseline = israelDayStart(now, -8);
    const read = db.prepare(`SELECT COUNT(DISTINCT visit_hash) AS n FROM browser_signals
        WHERE app_id = ? AND automation_hint = 0 AND occurred_at >= ? AND occurred_at < ?`);
    const contact = db.prepare(`SELECT COUNT(*) AS n FROM growth_events
        WHERE app_id = ? AND automation_hint = 0 AND event_type = 'contact_click' AND occurred_at >= ? AND occurred_at < ?`);
    const sites = db.prepare(`SELECT id, name FROM apps WHERE analytics_enabled = 1 AND reporting_enabled = 1
        AND log_path IS NOT NULL AND NULLIF(trim(url),'') IS NOT NULL ORDER BY name`).all();
    const highlights = [];
    let visits = 0, before = 0, clicks = 0, busiest = null;
    for (const { id, name } of sites) {
        const current = read.get(id, from, to).n;
        const usual = read.get(id, baseline, from).n / 7;
        visits += current;
        before += read.get(id, previousFrom, from).n;
        clicks += contact.get(id, from, to).n;
        const item = { app_id: id, name, from, to };
        if (current && (!busiest || current > busiest.visits)) busiest = { ...item, visits: current };
        const surge = usual >= 5 && current >= 30 && current >= usual * 2;
        const drop = usual >= 30 && current <= usual * 0.4;
        if (surge || drop) highlights.push({ ...item, kind: 'traffic', view: 'sources',
            text: `${current} ביקורים נמדדו לעומת ${Math.round(usual)} ביום בשבוע הקודם`,
            action: drop ? 'לבדוק מדידה ומקורות הגעה' : 'לבדוק מאיפה הגיעו הביקורים' });
        const missing = notFoundPages(db, id, from, to, 1, { includeReferrer: false })[0];
        if (missing?.visitors >= 10) highlights.push({ ...item, kind: 'missing', view: 'pages',
            text: `עמוד חסר · ${missing.hits} בקשות`, path: missing.path, action: 'לבדוק את הקישור לעמוד' });
    }
    highlights.sort((a, b) => Number(b.kind === 'missing') - Number(a.kind === 'missing'));
    if (speeds.pages.length) {
        const page = speeds.pages[0];
        highlights.push({ app_id: page.app_id, name: page.name, from: week, to, kind: 'speed', view: 'overview',
            text: `טעינה איטית ב־${page.device_label} · ${seconds(page.lcp_ms)} שנ׳ בשבוע האחרון`,
            action: 'לבדוק את זמן טעינת העמוד', path: page.path });
    }
    if (!highlights.length && busiest) highlights.push({ ...busiest, kind: 'activity', view: 'pages',
        text: `הכי הרבה ביקורים שנמדדו · ${busiest.visits}`, action: 'לראות את העמודים המובילים' });
    return { periodKey, from, to, visits, before, clicks, highlights: highlights.slice(0, 5),
        speeds: { ...speeds, total: speeds.pages.length, pages: speeds.pages.slice(0, 12) } };
}

// Isolate the summary from the main traffic queries and share a short cache
// across visible dashboard refreshes. A new Israel day invalidates it at once.
let cached;
function dashboardBrief(db, now = Date.now()) {
    if (cached?.db === db && now >= cached.at && now - cached.at < 600000 &&
        cached.result.periodKey === buildPeriod('daily', new Date(now)).periodKey) return cached.result;
    const result = dailyBrief(db, now);
    cached = { db, at: now, result };
    return result;
}

module.exports = { dailyBrief, dashboardBrief, slowPages, deviceName, seconds };
