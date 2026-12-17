const { sections, buttons } = require('../ops/bestpresent-clicks.json');

function labels(code) {
    const parts = code.split(':');
    const [prefix, section, action] = parts;
    if (parts.length !== 3 || prefix !== 'bp' || !Object.hasOwn(sections, section) || !Object.hasOwn(buttons, action)) return null;
    return { section: sections[section][1], action: buttons[action][1], area: action === 'area' };
}

// Batches are not visits. Join to the engagement receipt for the anonymous session and automation flag.
function clickRows(db, appId, from, to, visit = null) {
    const scoped = visit ? `AND e.session_hash IN (SELECT session_hash FROM browser_signals
        WHERE app_id=? AND visitor_hash=? AND visit_hash=? AND automation_hint=0)` : '';
    const rows = db.prepare(`SELECT z.path,z.zone,SUM(z.taps) AS clicks,COUNT(DISTINCT e.session_hash) AS sessions
        FROM engagement_zones z JOIN engagement_signals e ON e.app_id=z.app_id AND e.event_id=z.event_id
        WHERE z.app_id=? AND z.occurred_at>=? AND z.occurred_at<? AND z.automation_hint=0 AND e.automation_hint=0
        ${scoped} GROUP BY z.path,z.zone ORDER BY clicks DESC,z.path,z.zone`)
        .all(appId, from, to, ...(visit ? [appId, visit.visitor, visit.hash] : []));
    return rows.filter(row => labels(row.zone)).map(({zone, ...row}) => ({...row, ...labels(zone)}));
}

module.exports = { labels, clickRows };
