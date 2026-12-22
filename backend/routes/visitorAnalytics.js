const express = require('express');
const crypto = require('crypto');
const db = require('../database');
const { authenticateToken } = require('./auth');
const { findAppForSiteUrl } = require('../siteIdentity');
const { trackingHealth } = require('../trackingHealth');

const router = express.Router();
const managerSiteRouter = express.Router();
const MAX_RANGE_MS = 90 * 24 * 60 * 60 * 1000;

managerSiteRouter.use(authenticateManagerSite);
managerSiteRouter.get('/site', handleManagerSiteAnalytics);
managerSiteRouter.get('/site/visitors', handleManagerSiteVisitors);
managerSiteRouter.get('/site/timeline', handleManagerSiteTimeline);
managerSiteRouter.get('/site/engagement', handleManagerSiteEngagement);
router.use('/manager-site', managerSiteRouter);
router.use(authenticateToken);

function authenticateManagerSite(req, res, next) {
    const expected = process.env.MANAGER_SITE_ANALYTICS_KEY || '';
    const provided = req.get('x-manager-site-analytics-key') || '';
    const expectedBuffer = Buffer.from(expected);
    const providedBuffer = Buffer.from(provided);
    if (!expected || expectedBuffer.length !== providedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
        return res.status(401).json({ error: 'Unauthorized analytics integration' });
    }
    next();
}

function parseRange(query) {
    const now = new Date();
    const defaultFrom = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const from = query.from ? new Date(query.from) : defaultFrom;
    const to = query.to ? new Date(query.to) : now;
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
        const error = new Error('Invalid date range');
        error.status = 400;
        throw error;
    }
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
        const error = new Error('Date range cannot exceed 90 days');
        error.status = 400;
        throw error;
    }
    return { from: from.toISOString(), to: to.toISOString(), duration: to - from };
}

function getBrowserSignalSummary(appId, range) {
    const params = [range.from, range.to];
    if (appId) params.push(appId);
    const result = db.prepare(`
        SELECT
            COUNT(DISTINCT CASE WHEN automation_hint = 0 THEN visitor_hash END) AS browser_signal_visitors,
            COUNT(DISTINCT CASE WHEN automation_hint = 0 THEN visit_hash END) AS browser_signal_sessions,
            SUM(CASE WHEN automation_hint = 0 THEN 1 ELSE 0 END) AS browser_signal_page_views,
            SUM(CASE WHEN automation_hint = 1 THEN 1 ELSE 0 END) AS automated_browser_signals,
            SUM(CASE WHEN automation_hint = 2 THEN 1 ELSE 0 END) AS pending_browser_signals,
            SUM(CASE WHEN automation_hint = 3 THEN 1 ELSE 0 END) AS internal_browser_signals
        FROM browser_signals
        WHERE occurred_at >= ? AND occurred_at < ? ${appId ? 'AND app_id = ?' : ''}
    `).get(...params);
    return {
        browser_signal_visitors: Number(result.browser_signal_visitors) || 0,
        browser_signal_sessions: Number(result.browser_signal_sessions) || 0,
        browser_signal_page_views: Number(result.browser_signal_page_views) || 0,
        automated_browser_signals: Number(result.automated_browser_signals) || 0,
        pending_browser_signals: Number(result.pending_browser_signals) || 0,
        internal_browser_signals: Number(result.internal_browser_signals) || 0
    };
}

function getSummary(appId, range) {
    const appClause = appId ? 'AND app_id = ?' : '';
    const params = appId ? [range.from, range.to, appId] : [range.from, range.to];
    const summary = db.prepare(`
        SELECT
            COUNT(*) AS total_requests,
            COUNT(*) FILTER (WHERE is_bot = 0) AS candidate_requests,
            COUNT(*) FILTER (WHERE is_bot = 0 AND is_page_view = 1) AS page_views,
            COUNT(*) FILTER (WHERE is_bot = 1) AS bot_requests,
            COUNT(*) FILTER (WHERE bot_classification = 'bot') AS known_bot_requests,
            COUNT(*) FILTER (WHERE bot_classification = 'likely_bot') AS likely_bot_requests,
            COUNT(DISTINCT ip) FILTER (WHERE is_bot = 0 AND is_page_view = 1) AS unique_candidates,
            COUNT(DISTINCT ip) FILTER (WHERE is_bot = 1) AS unique_bots
        FROM visitor_events
        WHERE occurred_at >= ? AND occurred_at < ? ${appClause}
    `).get(...params);
    const activeParams = [new Date(Date.now() - 5 * 60 * 1000).toISOString()];
    if (appId) activeParams.push(appId);
    const active = db.prepare(`
        SELECT COUNT(DISTINCT ip) AS active_candidates
        FROM visitor_events
        WHERE is_bot = 0 AND is_page_view = 1 AND occurred_at >= ?
        ${appId ? 'AND app_id = ?' : ''}
    `).get(...activeParams);
    const mix = db.prepare(`
        SELECT
            SUM(CASE WHEN first_seen >= @from THEN 1 ELSE 0 END) AS new_candidates,
            SUM(CASE WHEN first_seen < @from THEN 1 ELSE 0 END) AS returning_candidates
        FROM (
            SELECT e.ip, (
                SELECT MIN(previous.occurred_at) FROM visitor_events previous
                WHERE previous.ip = e.ip AND previous.is_bot = 0 AND previous.is_page_view = 1
                ${appId ? 'AND previous.app_id = @appId' : ''}
            ) AS first_seen
            FROM visitor_events e
            WHERE e.is_bot = 0 AND e.is_page_view = 1 AND e.occurred_at >= @from AND e.occurred_at < @to
            ${appId ? 'AND e.app_id = @appId' : ''}
            GROUP BY e.ip
        )
    `).get({ from: range.from, to: range.to, appId: appId || null });
    return {
        total_requests: Number(summary.total_requests) || 0,
        candidate_requests: Number(summary.candidate_requests) || 0,
        page_views: Number(summary.page_views) || 0,
        bot_requests: Number(summary.bot_requests) || 0,
        known_bot_requests: Number(summary.known_bot_requests) || 0,
        likely_bot_requests: Number(summary.likely_bot_requests) || 0,
        unique_candidates: Number(summary.unique_candidates) || 0,
        unique_bots: Number(summary.unique_bots) || 0,
        active_candidates: Number(active.active_candidates) || 0,
        new_candidates: Number(mix.new_candidates) || 0,
        returning_candidates: Number(mix.returning_candidates) || 0,
        ...getBrowserSignalSummary(appId, range)
    };
}

function getComparison(appId, range, summary) {
    const from = new Date(range.from);
    const previous = {
        from: new Date(from.getTime() - range.duration).toISOString(),
        to: range.from
    };
    const previousSummary = getSummary(appId, previous);
    const delta = (current, before) => before > 0 ? ((current - before) / before) * 100 : current > 0 ? 100 : 0;
    return {
        unique_candidates_percent: delta(summary.unique_candidates, previousSummary.unique_candidates),
        page_views_percent: delta(summary.page_views, previousSummary.page_views),
        browser_signal_visitors_percent: delta(summary.browser_signal_visitors, previousSummary.browser_signal_visitors),
        browser_signal_page_views_percent: delta(summary.browser_signal_page_views, previousSummary.browser_signal_page_views),
        candidate_requests_percent: delta(summary.candidate_requests, previousSummary.candidate_requests),
        previous: previousSummary
    };
}

function getSeries(appId, range) {
    const hourly = range.duration <= 48 * 60 * 60 * 1000;
    // A full window holds over a million requests. Count each UTC interval from
    // the covering index without formatting and sorting every request by date.
    const size = (hourly ? 1 : 24) * 3600000;
    const end = Date.parse(range.to);
    const scope = appId ? [appId] : [];
    const count = db.prepare(`
        SELECT COUNT(DISTINCT ip) FILTER (WHERE is_bot = 0 AND is_page_view = 1) AS unique_candidates,
            COUNT(*) FILTER (WHERE is_bot = 0 AND is_page_view = 1) AS page_views,
            COUNT(*) FILTER (WHERE is_bot = 0) AS candidate_requests,
            COUNT(*) FILTER (WHERE is_bot = 1) AS bot_requests
        FROM visitor_events
        WHERE occurred_at >= ? AND occurred_at < ? ${appId ? 'AND app_id = ?' : ''}
        HAVING COUNT(*) > 0
    `);
    const eventRows = [];
    for (let start = Date.parse(range.from); start < end;) {
        const floor = Math.floor(start / size) * size;
        const next = Math.min(floor + size, end);
        const row = count.get(new Date(start).toISOString(), new Date(next).toISOString(), ...scope);
        if (row) {
            const iso = new Date(floor).toISOString();
            eventRows.push({ bucket: hourly ? iso.slice(0, 19) + 'Z' : iso.slice(0, 10), ...row });
        }
        start = next;
    }
    const signalRows = browserSeries(appId, range);
    const byBucket = new Map(eventRows.map((row) => [row.bucket, row]));
    signalRows.forEach((row) => {
        byBucket.set(row.bucket, { ...(byBucket.get(row.bucket) || { bucket: row.bucket }), ...row });
    });
    return Array.from(byBucket.values())
        .map((row) => ({
            unique_candidates: 0,
            page_views: 0,
            candidate_requests: 0,
            bot_requests: 0,
            browser_signal_visitors: 0,
            browser_signal_page_views: 0,
            ...row
        }))
        .sort((left, right) => left.bucket.localeCompare(right.bucket));
}

function browserSeries(appId, range) {
    const signalBucket = range.duration <= 48 * 3600000
        ? "strftime('%Y-%m-%dT%H:00:00Z', occurred_at)"
        : "strftime('%Y-%m-%d', occurred_at)";
    return db.prepare(`
        SELECT ${signalBucket} AS bucket,
            COUNT(DISTINCT CASE WHEN automation_hint = 0 THEN visitor_hash END) AS browser_signal_visitors,
            SUM(CASE WHEN automation_hint = 0 THEN 1 ELSE 0 END) AS browser_signal_page_views
        FROM browser_signals
        WHERE occurred_at >= ? AND occurred_at < ? ${appId ? 'AND app_id = ?' : ''}
        GROUP BY bucket ORDER BY bucket ASC
    `).all(range.from, range.to, ...(appId ? [appId] : []));
}

// The previous-period chart and site ledger use browser metrics only. Avoid
// scanning the full request ledger and computing a comparison of the comparison.
function browserComparison(appId, range) {
    const series = browserSeries(appId, range);
    if (appId) return { series };
    const sites = db.prepare(`SELECT a.id AS app_id, COUNT(DISTINCT b.visit_hash) AS browser_signal_sessions
        FROM apps a LEFT JOIN browser_signals b ON b.app_id = a.id AND b.automation_hint = 0
        AND b.occurred_at >= ? AND b.occurred_at < ?
        WHERE a.analytics_enabled = 1 AND a.log_path IS NOT NULL GROUP BY a.id`).all(range.from, range.to);
    return { series, sites };
}

function getRankedDimension(appId, range, column, limit = 8) {
    const allowed = new Set(['path', 'referrer', 'device_type', 'city', 'region', 'status']);
    if (!allowed.has(column)) return [];
    const params = [range.from, range.to];
    if (appId) params.push(appId);
    params.push(limit);
    return db.prepare(`
        SELECT COALESCE(NULLIF(${column}, ''), 'לא ידוע') AS label,
            COUNT(*) AS requests,
            COUNT(DISTINCT ip) AS unique_visitors
        FROM visitor_events
        WHERE occurred_at >= ? AND occurred_at < ? AND is_bot = 0 AND is_page_view = 1
          ${appId ? 'AND app_id = ?' : ''}
        GROUP BY label ORDER BY requests DESC, label ASC LIMIT ?
    `).all(...params);
}

function getRecent(appId, range, limit = 12) {
    const params = [range.from, range.to];
    if (appId) params.push(appId);
    params.push(limit);
    return db.prepare(`
        SELECT e.ip, e.occurred_at, e.path, e.referrer, e.device_type,
               e.city, e.region, a.id AS app_id, a.name AS app_name
        FROM visitor_events e
        JOIN apps a ON a.id = e.app_id
        WHERE e.occurred_at >= ? AND e.occurred_at < ? AND e.is_bot = 0 AND e.is_page_view = 1
          ${appId ? 'AND e.app_id = ?' : ''}
        ORDER BY e.occurred_at DESC LIMIT ?
    `).all(...params);
}

function getSiteRanking(range) {
    const sites = db.prepare(`
        SELECT a.id AS app_id, a.name, a.url,
            COUNT(DISTINCT e.ip) FILTER (WHERE e.is_bot = 0 AND e.is_page_view = 1) AS unique_candidates,
            COUNT(*) FILTER (WHERE e.is_bot = 0 AND e.is_page_view = 1) AS page_views,
            COUNT(*) FILTER (WHERE e.is_bot = 0) AS candidate_requests,
            COUNT(*) FILTER (WHERE e.is_bot = 1) AS bot_requests
        FROM apps a
        LEFT JOIN visitor_events e ON e.app_id = a.id
            AND e.occurred_at >= ? AND e.occurred_at < ?
        WHERE a.analytics_enabled = 1 AND a.log_path IS NOT NULL
        GROUP BY a.id ORDER BY unique_candidates DESC, candidate_requests DESC, a.name ASC
    `).all(range.from, range.to);
    const signals = db.prepare(`
        SELECT app_id,
            COUNT(DISTINCT CASE WHEN automation_hint = 0 THEN visitor_hash END) AS browser_signal_visitors,
            COUNT(DISTINCT CASE WHEN automation_hint = 0 THEN visit_hash END) AS browser_signal_sessions,
            SUM(CASE WHEN automation_hint = 0 THEN 1 ELSE 0 END) AS browser_signal_page_views
        FROM browser_signals
        WHERE occurred_at >= ? AND occurred_at < ?
        GROUP BY app_id
    `).all(range.from, range.to);
    const signalsByApp = new Map(signals.map((row) => [row.app_id, row]));
    // Latest signal regardless of the selected range, so a silent tracker stays visible.
    const lastSignal = db.prepare(`SELECT
        (SELECT occurred_at FROM browser_signals WHERE app_id = ? AND automation_hint = 0 ORDER BY occurred_at DESC LIMIT 1) AS last_signal_at,
        (SELECT occurred_at FROM browser_signals WHERE app_id = ? ORDER BY occurred_at DESC LIMIT 1) AS last_any_signal_at`);
    return sites.map((site) => ({
        ...site,
        browser_signal_visitors: 0,
        browser_signal_sessions: 0,
        browser_signal_page_views: 0,
        ...(signalsByApp.get(site.app_id) || {}),
        ...lastSignal.get(site.app_id, site.app_id)
    }));
}

function getHourly(appId, range) {
    const rows = db.prepare(`
        SELECT strftime('%Y-%m-%dT%H:00:00Z', occurred_at) AS bucket,
            ip, COUNT(*) AS page_views
        FROM visitor_events
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND is_bot = 0 AND is_page_view = 1
        GROUP BY bucket,ip ORDER BY bucket ASC
    `).all(appId, range.from, range.to);
    const hours = new Map();
    const format = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hourCycle: 'h23' });
    for (const row of rows) {
        const hour = Number(format.format(new Date(row.bucket)));
        const value = hours.get(hour) || { hour, page_views: 0, ips: new Set() };
        value.page_views += row.page_views;
        value.ips.add(row.ip);
        hours.set(hour, value);
    }
    return [...hours.values()].map(({ips,...value}) => ({...value,unique_visitors:ips.size})).sort((a,b) => a.hour-b.hour);
}

function assertApp(appId) {
    const app = db.prepare('SELECT id, name, url, status, analytics_enabled FROM apps WHERE id = ?').get(appId);
    if (!app) {
        const error = new Error('App not found');
        error.status = 404;
        throw error;
    }
    if (!app.analytics_enabled) {
        const error = new Error('Visitor analytics is not enabled for this app');
        error.status = 400;
        throw error;
    }
    return app;
}

function getManagerSiteApp(siteUrl) {
    if (!siteUrl) {
        const error = new Error('Website URL is required');
        error.status = 400;
        error.code = 'website_url_required';
        throw error;
    }
    const apps = db.prepare(`
        SELECT id, name, url, status
        FROM apps
        WHERE url IS NOT NULL AND TRIM(url) <> ''
          AND log_path IS NOT NULL AND TRIM(log_path) <> ''
    `).all();
    const app = findAppForSiteUrl(apps, siteUrl);
    if (!app) {
        const error = new Error('No monitored app matches this website');
        error.status = 404;
        error.code = 'analytics_not_configured';
        throw error;
    }
    return app;
}

function buildAppAnalytics(app, range) {
    const summary = getSummary(app.id, range);
    return {
        timezone: 'Asia/Jerusalem',
        generated_at: new Date().toISOString(),
        range: { from: range.from, to: range.to },
        app,
        tracking_health: trackingHealth(),
        measurement: { retention_days: 90, city_available: require('../visitorAnalytics').locationAvailable() },
        summary,
        comparison: getComparison(app.id, range, summary),
        series: getSeries(app.id, range),
        hourly: getHourly(app.id, range),
        locations: getRankedDimension(app.id, range, 'city'),
        regions: getRankedDimension(app.id, range, 'region'),
        pages: getRankedDimension(app.id, range, 'path'),
        referrers: getRankedDimension(app.id, range, 'referrer'),
        devices: getRankedDimension(app.id, range, 'device_type', 4),
        statuses: getRankedDimension(app.id, range, 'status', 6),
        recent: getRecent(app.id, range)
    };
}

function getVisitorPage(app, range, query) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(10, Number(query.limit) || 25));
    const search = String(query.search || '').trim().slice(0, 160);
    const classification = ['candidate', 'bot', 'all'].includes(query.classification)
        ? query.classification
        : 'candidate';
    const sortMap = {
        last_seen: 'last_seen', first_seen: 'first_seen', requests: 'requests', ip: 'ip'
    };
    const sort = sortMap[query.sort] || 'last_seen';
    const direction = query.direction === 'asc' ? 'ASC' : 'DESC';
    const clauses = ['app_id = ?', 'occurred_at >= ?', 'occurred_at < ?'];
    const params = [app.id, range.from, range.to];
    if (classification !== 'all') {
        clauses.push('is_bot = ?');
        params.push(classification === 'bot' ? 1 : 0);
        if (classification === 'candidate') clauses.push('is_page_view = 1');
    }
    if (search) {
        clauses.push('(ip LIKE ? OR path LIKE ? OR city LIKE ? OR region LIKE ?)');
        const term = `%${search}%`;
        params.push(term, term, term, term);
    }
    const where = clauses.join(' AND ');
    const latestPathFilter = classification === 'candidate'
        ? 'AND p.is_page_view = 1 AND p.is_bot = 0'
        : classification === 'bot'
            ? 'AND p.is_bot = 1'
            : '';
    const total = db.prepare(`SELECT COUNT(DISTINCT ip) AS count FROM visitor_events WHERE ${where}`).get(...params).count;
    const rows = db.prepare(`
        SELECT ip, MIN(occurred_at) AS first_seen, MAX(occurred_at) AS last_seen,
            COUNT(*) AS requests,
            SUM(CASE WHEN is_bot = 0 THEN 1 ELSE 0 END) AS candidate_requests,
            SUM(CASE WHEN is_bot = 1 THEN 1 ELSE 0 END) AS bot_requests,
            MAX(CASE WHEN is_bot = 1 THEN bot_reason END) AS bot_reason,
            MAX(device_type) AS device_type, MAX(city) AS city, MAX(region) AS region,
            (SELECT path FROM visitor_events p
             WHERE p.app_id = visitor_events.app_id AND p.ip = visitor_events.ip
             AND p.occurred_at >= ? AND p.occurred_at < ?
             ${latestPathFilter}
             ORDER BY p.occurred_at DESC LIMIT 1) AS latest_path
        FROM visitor_events WHERE ${where}
        GROUP BY ip ORDER BY ${sort} ${direction} LIMIT ? OFFSET ?
    `).all(range.from, range.to, ...params, limit, (page - 1) * limit);
    return {
        app,
        range: { from: range.from, to: range.to },
        classification,
        page,
        limit,
        total: Number(total) || 0,
        visitors: rows
    };
}

function getVisitorTimeline(app, range, query) {
    const ip = String(query.ip || '').trim().slice(0, 160);
    if (!ip) {
        const error = new Error('IP is required');
        error.status = 400;
        throw error;
    }
    const history = db.prepare(`SELECT MIN(occurred_at) AS first_seen,MAX(occurred_at) AS last_seen,
        COUNT(*) AS page_views,COUNT(DISTINCT substr(occurred_at,1,10)) AS active_days
        FROM visitor_events WHERE app_id=? AND ip=? AND is_bot=0 AND is_page_view=1 AND occurred_at<?`)
        .get(app.id, ip, range.to);
    const from = query.history === 'all' ? new Date(Date.now()-90*86400000).toISOString() : range.from;
    const events = db.prepare(`
        SELECT occurred_at, method, path, status, referrer, device_type,
               is_bot, is_page_view, bot_reason, bot_classification, bot_confidence, city, region
        FROM visitor_events
        WHERE app_id = ? AND ip = ? AND occurred_at >= ? AND occurred_at < ?
        ${query.pages === '1' ? 'AND is_bot=0 AND is_page_view=1' : ''}
        ORDER BY occurred_at DESC LIMIT 250
    `).all(app.id, ip, from, range.to);
    return { app, ip, range: { from, to: range.to }, events, history,
        seen_before_period: Boolean(history.first_seen && history.first_seen < range.from), limit: 250 };
}

function handleManagerSiteAnalytics(req, res) {
    try {
        const app = getManagerSiteApp(req.query.site_url);
        res.json(buildAppAnalytics(app, parseRange(req.query)));
    } catch (error) {
        respondError(res, error);
    }
}

function handleManagerSiteVisitors(req, res) {
    try {
        const app = getManagerSiteApp(req.query.site_url);
        const range = parseRange(req.query);
        res.json(getVisitorPage(app, range, req.query));
    } catch (error) {
        respondError(res, error);
    }
}

function handleManagerSiteTimeline(req, res) {
    try {
        const app = getManagerSiteApp(req.query.site_url);
        const range = parseRange(req.query);
        res.json(getVisitorTimeline(app, range, req.query));
    } catch (error) {
        respondError(res, error);
    }
}

function handleManagerSiteEngagement(req, res) {
    try {
        const app = getManagerSiteApp(req.query.site_url);
        res.json(getEngagement(app, parseRange(req.query)));
    } catch (error) {
        respondError(res, error);
    }
}

/* Scroll reach and tapped zones from the first-party engagement beacon.
   Automation-hinted rows are excluded, matching browser-signal reporting. */
function getEngagement(app, range) {
    const params = [app.id, range.from, range.to];
    const filteredSamples = `SELECT session_hash,scroll_depth,dwell_ms FROM engagement_signals
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 0`;
    const sliced = require('../browserSignals').slicedEngagement(app);
    const sampleSource = sliced
        ? `(SELECT session_hash,MAX(scroll_depth) AS scroll_depth,SUM(dwell_ms) AS dwell_ms
            FROM engagement_signals WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 0
            GROUP BY session_hash,path)`
        : `(${filteredSamples})`;
    const totals = db.prepare(`
        SELECT
            COUNT(*) AS samples,
            COUNT(DISTINCT session_hash) AS sessions,
            AVG(scroll_depth) AS average_scroll_depth,
            SUM(CASE WHEN scroll_depth >= 25 THEN 1 ELSE 0 END) AS reached_25,
            SUM(CASE WHEN scroll_depth >= 50 THEN 1 ELSE 0 END) AS reached_50,
            SUM(CASE WHEN scroll_depth >= 75 THEN 1 ELSE 0 END) AS reached_75,
            SUM(CASE WHEN scroll_depth >= 90 THEN 1 ELSE 0 END) AS reached_end,
            AVG(dwell_ms) AS average_dwell_ms
        FROM ${sampleSource}
    `).get(...params);

    const automatedSamples = db.prepare(`
        SELECT COUNT(*) AS count
        FROM engagement_signals
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 1
    `).get(...params).count || 0;
    const samples = Number(totals.samples) || 0;
    const sessions = Number(totals.sessions) || 0;
    const share = (value) => (samples ? Math.round((Number(value) || 0) / samples * 100) : 0);

    const exitBands = db.prepare(`
        SELECT
            CASE
                WHEN scroll_depth < 25 THEN '0-25'
                WHEN scroll_depth < 50 THEN '25-50'
                WHEN scroll_depth < 75 THEN '50-75'
                WHEN scroll_depth < 90 THEN '75-90'
                ELSE '90-100'
            END AS band,
            COUNT(*) AS sessions
        FROM ${sampleSource}
        GROUP BY band
    `).all(...params);

    const zones = db.prepare(`
        SELECT zone, SUM(taps) AS taps, COUNT(DISTINCT event_id) AS sessions
        FROM engagement_zones
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 0
        GROUP BY zone
        ORDER BY taps DESC
        LIMIT 20
    `).all(...params);

    const viewedZones = sliced ? db.prepare(`
        SELECT z.zone,SUM(z.views) AS views,COUNT(DISTINCT e.session_hash) AS samples,
            SUM(z.dwell_ms) * 1.0 / COUNT(DISTINCT e.session_hash) AS average_dwell_ms
        FROM engagement_zone_views z JOIN engagement_signals e ON e.app_id=z.app_id AND e.event_id=z.event_id
        WHERE z.app_id=? AND z.occurred_at>=? AND z.occurred_at<? AND z.automation_hint=0
        GROUP BY z.zone ORDER BY samples DESC LIMIT 20`).all(...params) : db.prepare(`
        SELECT zone, SUM(views) AS views, COUNT(DISTINCT event_id) AS samples,
               AVG(dwell_ms) AS average_dwell_ms
        FROM engagement_zone_views
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 0
        GROUP BY zone
        ORDER BY samples DESC, average_dwell_ms DESC
        LIMIT 20
    `).all(...params);

    // Per page and per time band, counted as page visits (one browser visit on one page).
    // BestPresent has a bounded list of public routes. Keep every page so the bands sum to the report total.
    const scrollReport = app.name === 'BestPresent English';
    const pageEngagement = sliced ? db.prepare(`
        SELECT path, COUNT(*) AS visits, AVG(dwell_ms) AS average_dwell_ms, AVG(scroll_depth) AS average_scroll_depth,
            SUM(scroll_depth = 0) AS no_scroll,
            SUM(scroll_depth BETWEEN 1 AND 24) AS below_25,
            SUM(scroll_depth BETWEEN 25 AND 49) AS below_50,
            SUM(scroll_depth BETWEEN 50 AND 74) AS below_75,
            SUM(scroll_depth BETWEEN 75 AND 89) AS below_90,
            SUM(CASE WHEN scroll_depth >= 90 THEN 1 ELSE 0 END) AS reached_end
        FROM (SELECT session_hash, path, MAX(scroll_depth) AS scroll_depth, SUM(dwell_ms) AS dwell_ms
            FROM engagement_signals WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 0
            GROUP BY session_hash, path)
        GROUP BY path ORDER BY visits DESC, path LIMIT ?`).all(...params, scrollReport ? -1 : 20).map((row) => ({
            ...(scrollReport ? { scroll_counts: [row.no_scroll, row.below_25, row.below_50, row.below_75, row.below_90, row.reached_end] } : {}),
            path: row.path, visits: Number(row.visits) || 0,
            average_dwell_seconds: Math.round((Number(row.average_dwell_ms) || 0) / 1000),
            average_scroll_depth: Math.round(Number(row.average_scroll_depth) || 0),
            reached_end: row.visits ? Math.round(Number(row.reached_end) / Number(row.visits) * 100) : 0
        })) : [];
    const dwellBands = sliced ? db.prepare(`
        SELECT CASE WHEN dwell_ms < 10000 THEN '0-10' WHEN dwell_ms < 30000 THEN '10-30' WHEN dwell_ms < 60000 THEN '30-60'
            WHEN dwell_ms < 180000 THEN '60-180' ELSE '180+' END AS band, COUNT(*) AS visits
        FROM ${sampleSource} GROUP BY band`).all(...params) : [];

    const heatmapPages = db.prepare(`
        SELECT path, viewport_class, SUM(taps) AS taps, COUNT(DISTINCT event_id) AS samples
        FROM engagement_heatmap_cells
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 0
        GROUP BY path, viewport_class
        ORDER BY taps DESC
        LIMIT 12
    `).all(...params);
    const heatmaps = heatmapPages.map((page) => ({
        path: page.path,
        viewport_class: page.viewport_class,
        taps: Number(page.taps) || 0,
        samples: Number(page.samples) || 0,
        cells: db.prepare(`
            SELECT cell_x AS x, cell_y AS y, SUM(taps) AS taps
            FROM engagement_heatmap_cells
            WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ?
              AND automation_hint = 0 AND path = ? AND viewport_class = ?
            GROUP BY cell_x, cell_y
            ORDER BY taps DESC
        `).all(...params, page.path, page.viewport_class).map((cell) => ({
            x: Number(cell.x),
            y: Number(cell.y),
            taps: Number(cell.taps) || 0
        }))
    }));

    const productTotals = db.prepare(`
        SELECT
            COUNT(DISTINCT session_hash) AS sessions,
            SUM(CASE WHEN event_type = 'tool_opened' THEN 1 ELSE 0 END) AS tool_opens,
            SUM(CASE WHEN event_type = 'file_opened' THEN 1 ELSE 0 END) AS files_opened,
            SUM(CASE WHEN event_type = 'tool_completed' THEN 1 ELSE 0 END) AS tool_completions,
            SUM(CASE WHEN event_type = 'file_downloaded' THEN 1 ELSE 0 END) AS downloads,
            SUM(CASE WHEN event_type = 'editor_saved' THEN 1 ELSE 0 END) AS saves,
            SUM(CASE WHEN event_type = 'operation_failed' THEN 1 ELSE 0 END) AS failures,
            SUM(CASE WHEN event_type = 'file_downloaded' THEN COALESCE(value, 0) ELSE 0 END) AS downloaded_bytes
        FROM product_events
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 0
    `).get(...params);
    const automatedEvents = db.prepare(`
        SELECT COUNT(*) AS count
        FROM product_events
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 1
    `).get(...params).count || 0;

    const tools = db.prepare(`
        SELECT label,
            COUNT(DISTINCT CASE WHEN event_type = 'tool_opened' THEN session_hash END) AS sessions,
            SUM(CASE WHEN event_type = 'tool_opened' THEN 1 ELSE 0 END) AS opens,
            SUM(CASE WHEN event_type = 'tool_completed' THEN 1 ELSE 0 END) AS completions,
            SUM(CASE WHEN event_type = 'file_downloaded' THEN 1 ELSE 0 END) AS downloads,
            SUM(CASE WHEN event_type = 'editor_saved' THEN 1 ELSE 0 END) AS saves,
            SUM(CASE WHEN event_type = 'operation_failed' THEN 1 ELSE 0 END) AS failures
        FROM product_events
        WHERE app_id = ? AND occurred_at >= ? AND occurred_at < ? AND automation_hint = 0
        GROUP BY label
        HAVING opens > 0 OR completions > 0 OR downloads > 0 OR saves > 0 OR failures > 0
        ORDER BY completions DESC, opens DESC
        LIMIT 24
    `).all(...params);

    const productSummary = {
        sessions: Number(productTotals.sessions) || 0,
        tool_opens: Number(productTotals.tool_opens) || 0,
        files_opened: Number(productTotals.files_opened) || 0,
        tool_completions: Number(productTotals.tool_completions) || 0,
        downloads: Number(productTotals.downloads) || 0,
        saves: Number(productTotals.saves) || 0,
        failures: Number(productTotals.failures) || 0,
        downloaded_bytes: Number(productTotals.downloaded_bytes) || 0,
        automated_events: Number(automatedEvents) || 0
    };

    return {
        app: { id: app.id, name: app.name, url: app.url },
        range,
        ...(scrollReport ? { clicks: require('../bestPresentClicks').clickRows(db, ...params) } : {}),
        engagement_unit: sliced ? 'page_visits' : 'samples',
        pages: pageEngagement,
        dwell_bands: dwellBands,
        engagement_sessions: sessions,
        engagement_samples: samples,
        automated_engagement_samples: Number(automatedSamples) || 0,
        average_scroll_depth: Math.round(Number(totals.average_scroll_depth) || 0),
        average_dwell_seconds: Math.round((Number(totals.average_dwell_ms) || 0) / 1000),
        scroll_reach: {
            reached_25: share(totals.reached_25),
            reached_50: share(totals.reached_50),
            reached_75: share(totals.reached_75),
            reached_end: share(totals.reached_end)
        },
        exit_bands: exitBands.map((row) => ({
            band: row.band,
            sessions: Number(row.sessions) || 0,
            share: share(row.sessions)
        })),
        zones: zones.map((row) => ({
            zone: row.zone,
            taps: Number(row.taps) || 0,
            sessions: Number(row.sessions) || 0
        })),
        viewed_zones: viewedZones.map((row) => ({
            zone: row.zone,
            views: Number(row.views) || 0,
            samples: Number(row.samples) || 0,
            average_dwell_seconds: Math.round((Number(row.average_dwell_ms) || 0) / 1000)
        })),
        heatmaps,
        product: {
            summary: productSummary,
            tools: tools.map((row) => ({
                label: row.label,
                sessions: Number(row.sessions) || 0,
                opens: Number(row.opens) || 0,
                completions: Number(row.completions) || 0,
                downloads: Number(row.downloads) || 0,
                saves: Number(row.saves) || 0,
                failures: Number(row.failures) || 0
            }))
        }
    };
}

function respondError(res, error) {
    const payload = { error: error.message };
    if (error.code) payload.code = error.code;
    res.status(error.status || 500).json(payload);
}

// Networks the monitor's own PCs connect from; visits from them are the owner's and are not counted.
router.get('/internal-networks', (req, res) => {
    try { res.json({ networks: require('../internalNetworks').listInternalNetworks(db), window_days: 30 }); }
    catch (error) { respondError(res, error); }
});

router.get('/daily-brief', (req, res, next) => {
    try { res.json(require('../dailyBrief').dashboardBrief(db)); }
    catch (error) { next(error); }
});

router.get('/overview', (req, res) => {
    try {
        const range = parseRange(req.query);
        if (req.query.projection === 'browser') return res.json(browserComparison(null, range));
        const summary = getSummary(null, range);
        res.json({
            timezone: 'Asia/Jerusalem',
            generated_at: new Date().toISOString(),
            range: { from: range.from, to: range.to },
            summary,
            comparison: getComparison(null, range, summary),
            series: getSeries(null, range),
            sites: getSiteRanking(range),
            tracking_health: trackingHealth(),
            locations: getRankedDimension(null, range, 'city'),
            pages: getRankedDimension(null, range, 'path'),
            referrers: getRankedDimension(null, range, 'referrer'),
            devices: getRankedDimension(null, range, 'device_type', 4),
            recent: getRecent(null, range)
        });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/apps/:id', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        const range = parseRange(req.query);
        if (req.query.projection === 'browser') return res.json(browserComparison(app.id, range));
        res.json(buildAppAnalytics(app, range));
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/apps/:id/engagement', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        const range = parseRange(req.query);
        const result = getEngagement(app, range);
        if (app.name === 'BestPresent English' && app.url === 'https://bestpresent.gift/') {
            result.giftProgress = require('../giftProgress').readProgress(range);
        }
        res.json(result);
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/apps/:id/page', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        res.json(require('../pageInsights').getPageInsights(app, parseRange(req.query), req.query.path, req.query));
    } catch (error) { respondError(res, error); }
});

router.get('/apps/:id/visitors', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        const range = parseRange(req.query);
        res.json(getVisitorPage(app, range, req.query));
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/apps/:id/browsers', (req, res) => {
    try { res.json(require('../browserVisitors').browserVisitors(assertApp(req.params.id), parseRange(req.query), req.query)); }
    catch (error) { respondError(res, error); }
});

router.get('/apps/:id/browser', (req, res) => {
    try { res.json(require('../browserVisitors').browserHistory(assertApp(req.params.id), parseRange(req.query), req.query)); }
    catch (error) { respondError(res, error); }
});

router.get('/apps/:id/alenu-journey', (req, res) => {
    try { res.json(require('../alenuJourney').alenuJourneySummary(assertApp(req.params.id), parseRange(req.query))); }
    catch (error) { respondError(res, error); }
});

router.get('/apps/:id/vitals', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        const range = parseRange(req.query);
        res.json(require('../observability').vitalsSummary(db, app.id, range.from, range.to));
    } catch (error) { respondError(res, error); }
});

router.get('/apps/:id/not-found', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        const range = parseRange(req.query);
        res.json({ pages: require('../observability').notFoundPages(db, app.id, range.from, range.to) });
    } catch (error) { respondError(res, error); }
});

router.get('/apps/:id/js-errors', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        const range = parseRange(req.query);
        res.json(require('../jsErrors').jsErrorSummary(db, app.id, range.from, range.to));
    } catch (error) { respondError(res, error); }
});

router.get('/apps/:id/sources', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        const range = parseRange(req.query);
        res.json(require('../sources').sourcesSummary(db, app.id, range.from, range.to, req.query));
    } catch (error) { respondError(res, error); }
});

const canEdit = (req) => !req.user.service && ['owner', 'editor'].includes(req.user.role);

// SHAY's play log: players, tries and waves. Naming a player needs editing rights.
const gameApp = (id) => {
    const app = assertApp(id);
    if (app.name !== require('../gameLog').GAME) throw Object.assign(new Error('Not a game'), { status: 404 });
    return app;
};
router.get('/apps/:id/game', (req, res) => {
    try { res.json(require('../gameLog').gameReport(gameApp(req.params.id), parseRange(req.query), req.query)); }
    catch (error) { respondError(res, error); }
});
router.get('/apps/:id/game/runs', (req, res) => {
    try { res.json(require('../gameLog').gameRuns(gameApp(req.params.id), parseRange(req.query), req.query)); }
    catch (error) { respondError(res, error); }
});
router.get('/apps/:id/game/players/:player', (req, res) => {
    try { res.json(require('../gameLog').gamePlayer(gameApp(req.params.id), req.params.player, req.query)); }
    catch (error) { respondError(res, error); }
});
router.patch('/apps/:id/game/players/:player', (req, res) => {
    try {
        if (!canEdit(req)) return res.status(403).json({ error: 'נדרשת הרשאת עריכה.' });
        res.json(require('../gameLog').updatePlayer(gameApp(req.params.id), req.params.player, req.body));
    } catch (error) { respondError(res, error); }
});

// Tracked short links: anyone can read; editors and owners create and remove.
router.get('/links', (req, res) => {
    try {
        const sources = require('../sources');
        const appId = req.query.app_id ? Number(req.query.app_id) : null;
        res.json({ links: sources.listLinks(db, Number.isInteger(appId) ? appId : null), channels: sources.LINK_CHANNELS.map((id) => ({ id, label: sources.CHANNELS[id] })),
            suggestion: appId && req.query.channel ? sources.suggestCode(db, appId, req.query.channel) : null });
    } catch (error) { respondError(res, error); }
});

router.post('/links', (req, res) => {
    try {
        if (!canEdit(req)) return res.status(403).json({ error: 'נדרשת הרשאת עריכה.' });
        const link = require('../sources').validateLink(db, req.body);
        db.prepare(`INSERT INTO tracked_links (app_id, host, code, channel, campaign, path, created_by, created_at,medium)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(link.app.id, link.host, link.code, link.channel, link.campaign, link.path, req.user.username, new Date().toISOString(),link.medium);
        res.status(201).json({ links: require('../sources').listLinks(db, link.app.id) });
    } catch (error) { respondError(res, error); }
});

router.delete('/links/:id', (req, res) => {
    if (!canEdit(req)) return res.status(403).json({ error: 'נדרשת הרשאת עריכה.' });
    const result = db.prepare('DELETE FROM tracked_links WHERE id = ?').run(req.params.id);
    if (!result.changes) return res.status(404).json({ error: 'הקישור לא נמצא.' });
    res.json({ ok: true });
});

// Chart notes and recorded runtime starts for one site, or the whole fleet.
router.get('/annotations', (req, res) => {
    try {
        const range = parseRange(req.query);
        const appId = req.query.app_id ? Number(req.query.app_id) : null;
        res.json(require('../observability').timeline(db, Number.isInteger(appId) ? appId : null, range.from, range.to));
    } catch (error) { respondError(res, error); }
});

router.post('/annotations', (req, res) => {
    try {
        if (req.user.service || !['owner', 'editor'].includes(req.user.role)) return res.status(403).json({ error: 'נדרשת הרשאת עריכה.' });
        const note = require('../observability').validateNote(req.body);
        if (note.appId !== null) assertApp(note.appId);
        const id = db.prepare('INSERT INTO chart_notes (app_id, at, text, author, created_at) VALUES (?, ?, ?, ?, ?)')
            .run(note.appId, note.at, note.text, req.user.username, new Date().toISOString()).lastInsertRowid;
        res.status(201).json({ id: Number(id) });
    } catch (error) { respondError(res, error); }
});

router.delete('/annotations/:id', (req, res) => {
    const note = db.prepare('SELECT author FROM chart_notes WHERE id = ?').get(req.params.id);
    if (!note) return res.status(404).json({ error: 'ההערה לא נמצאה.' });
    if (req.user.service || (req.user.role !== 'owner' && note.author !== req.user.username)) return res.status(403).json({ error: 'אפשר למחוק רק הערות שלך.' });
    db.prepare('DELETE FROM chart_notes WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
});

router.get('/apps/:id/timeline', (req, res) => {
    try {
        const app = assertApp(req.params.id);
        const range = parseRange(req.query);
        res.json(getVisitorTimeline(app, range, req.query));
    } catch (error) {
        respondError(res, error);
    }
});

module.exports = router;
module.exports.getEngagement = getEngagement;
module.exports.getSeries = getSeries;
module.exports.browserComparison = browserComparison;
