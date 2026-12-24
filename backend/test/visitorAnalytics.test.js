const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-monitor-analytics-'));
process.env.NODE_ENV = 'test';
process.env.MONITOR_DB_PATH = path.join(tempDir, 'test.db');
process.env.GEOIP_DB_PATH = path.join(tempDir, 'missing.mmdb');
process.env.VISITOR_SIGNAL_KEY = 'test-visitor-signal-key';

const db = require('../database');
const {
    getBotClassification,
    getBotReason,
    isPageView,
    isTargetAppLine,
    pathMatches,
    parseAccessLogTimestamp,
    parseNginxAccessLine
} = require('../logParser');
const { ingestApp, purgeExpiredEvents, refreshStoredEventClassifications } = require('../visitorAnalytics');
const {
    findSignalApp,
    isExcludedPage,
    isAuthorizedSignal,
    recordBrowserSignal,
    recordEngagementSignal,
    recordProductEvent,
    validateProductEventBody
} = require('../browserSignals');
const { getEngagement, getSeries } = require('../routes/visitorAnalytics');

const humanLine = '1.2.3.4 - - [12/Jul/2026:12:00:00 +0300] "GET /site/ HTTP/1.1" 200 120 "https://google.com" "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"';
const botLine = '5.6.7.8 - - [12/Jul/2026:12:01:00 +0300] "GET /site/wp-login.php HTTP/1.1" 404 12 "-" "curl/8.1"';
const secondHumanLine = '1.2.3.4 - - [12/Jul/2026:12:02:00 +0300] "GET /site/about HTTP/1.1" 200 100 "-" "Mozilla/5.0 (Windows NT 10.0)"';
const hostAwareLine = '1.2.3.4 - - [12/Jul/2026:12:03:00 +0300] "GET / HTTP/1.1" 200 100 "-" "Mozilla/5.0 (Windows NT 10.0)" "sosbaderech.co.il"';

function withRecentTimestamp(line, minutesAgo = 0) {
    const date = new Date(Date.now() - minutesAgo * 60 * 1000);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const pad = (value) => String(value).padStart(2, '0');
    const timestamp = `${pad(date.getUTCDate())}/${months[date.getUTCMonth()]}/${date.getUTCFullYear()}:${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
    return line.replace(/\[[^\]]+\]/, `[${timestamp}]`);
}

test.after(() => {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

test('parses combined Nginx rows and honors numeric timezone offsets', () => {
    const parsed = parseNginxAccessLine(humanLine);
    assert.equal(parsed.ip, '1.2.3.4');
    assert.equal(parsed.path, '/site/');
    assert.equal(new Date(parseAccessLogTimestamp(parsed.timestamp)).toISOString(), '2026-07-12T09:00:00.000Z');
    assert.equal(parsed.host, null);
    assert.equal(parseNginxAccessLine(hostAwareLine).host, 'sosbaderech.co.il');
});

test('requires an exact recorded host when an app has a host boundary', () => {
    assert.equal(isTargetAppLine(
        hostAwareLine,
        'SOS Landing',
        null,
        'sosbaderech.co.il|www.sosbaderech.co.il',
        null
    ), true);
    assert.equal(isTargetAppLine(
        hostAwareLine,
        'Vee Main App',
        null,
        'vee-app.co.il|www.vee-app.co.il',
        null
    ), false);
    assert.equal(isTargetAppLine(
        humanLine,
        'SOS Landing',
        null,
        'sosbaderech.co.il|www.sosbaderech.co.il',
        null
    ), false);
});

test('UTC series clips edge buckets, isolates sites and preserves browser-only buckets', () => {
    const id = db.prepare("SELECT id FROM apps WHERE name = 'Alenu'").get().id;
    const other = db.prepare("SELECT id FROM apps WHERE name = 'LA webs'").get().id;
    const insert = db.prepare(`INSERT INTO visitor_events
        (app_id,source_file_id,source_offset,occurred_at,ip,is_bot,is_page_view)
        VALUES (?, 'utc-series', ?, ?, '1.1.1.1', ?, ?)`);
    const from = '2026-06-30T23:45:00.000Z', to = '2026-07-01T03:10:00.000Z';
    insert.run(id, 1, '2026-06-30T23:44:59.999Z', 0, 1);
    insert.run(id, 2, from, 0, 1);
    insert.run(id, 3, from, 0, 1);
    insert.run(id, 4, '2026-07-01T00:00:00.000Z', 1, 1);
    insert.run(id, 5, '2026-07-01T03:09:59.999Z', 0, 0);
    insert.run(id, 6, to, 0, 1);
    insert.run(other, 7, from, 0, 1);
    db.prepare(`INSERT INTO browser_signals (app_id,event_id,occurred_at,ip,visitor_hash,session_hash,path)
        VALUES (?, 'utc-series', '2026-07-01T01:59:00.000Z', '1.1.1.1', 'v', 's', '/')`).run(id);
    const range = { from, to, duration: Date.parse(to) - Date.parse(from) };
    const rows = getSeries(id, range);
    assert.deepEqual(rows.map(r => [r.bucket, r.unique_candidates, r.page_views, r.candidate_requests, r.bot_requests, r.browser_signal_page_views]), [
        ['2026-06-30T23:00:00Z', 1, 2, 2, 0, 0], ['2026-07-01T00:00:00Z', 0, 0, 0, 1, 0],
        ['2026-07-01T01:00:00Z', 0, 0, 0, 0, 1], ['2026-07-01T03:00:00Z', 0, 0, 1, 0, 0]
    ]);
    assert.equal(getSeries(null, range)[0].page_views, 3);
    const daily = getSeries(id, { from, to: '2026-07-04T00:00:00.000Z', duration: 4 * 86400000 });
    assert.deepEqual(daily.map(r => [r.bucket, r.candidate_requests, r.browser_signal_page_views]),
        [['2026-06-30', 2, 0], ['2026-07-01', 2, 1]]);
    db.prepare("DELETE FROM visitor_events WHERE source_file_id='utc-series'").run();
    db.prepare("DELETE FROM browser_signals WHERE event_id='utc-series'").run();
});

test('internal tools have health probes without visitor or client tracking', () => {
    const find = db.prepare('SELECT * FROM apps WHERE systemd_unit = ?');
    for (const [unit, endpoint] of [
        ['alenu-crm', '3180/alenu-crm/api/health'], ['mila-tova-crm', '3185/mila-tova-crm/api/health'],
        ['easy-upload', '3190/easy-upload/api/health'], ['life', '4186/'],
        ['lawebs-live', '3195/live/api/health']
    ]) {
        const [app, duplicate] = find.all(unit + '.service');
        assert.ok(app && !duplicate, unit);
        assert.equal(app.health_url, 'http://127.0.0.1:' + endpoint);
        assert.deepEqual([app.analytics_enabled, app.reporting_enabled, app.log_path, app.url], [0, 0, null, null]);
    }
});

test('retires removed production apps and seeds the new lawebs.co.il applications', () => {
    for (const name of ['Libi Diamonds', 'Libi Diamonds Preview', 'Dfus Reuven Preview', 'WhatsApp Worker', 'Vee Main App', 'Maavar']) {
        assert.equal(db.prepare('SELECT id FROM apps WHERE name = ?').get(name), undefined, name);
    }
    const app = (name) => db.prepare('SELECT * FROM apps WHERE name = ?').get(name);
    assert.equal(app('Vee Landing').pm2_name, null);
    for (const name of ['Alenu CRM', 'Alenu CRM · עיבוד מסמכים']) assert.equal(app(name), undefined, name);
    for (const [name, unit] of [['AllSee', 'allsee.service'], ['CV Manager', 'cv-manager.service'], ['Desk', 'desk.service'], ['Pizza Manager', 'pizza-manager-platform.service']]) {
        assert.equal(app(name).systemd_unit, unit, name);
    }
    assert.equal(app('Video Library').pm2_name, 'video-library-api');
    assert.equal(app('Claude RC'), undefined);
    for (const name of ['Alenu', 'Mila Tova CV', 'Pizza Manager']) assert.equal(app(name).analytics_enabled, 1, name);
    for (const name of ['Desk', 'AllSee', 'Video Library', 'CV Manager']) assert.equal(app(name).analytics_enabled, 0, name);
});

test('BestPresent English watches only new public traffic on the English host', () => {
    const row = db.prepare("SELECT * FROM apps WHERE name='BestPresent English'").get();
    assert.equal(row.systemd_unit, 'bestpresent-en.service');
    assert.equal(row.url, 'https://bestpresent.gift/');
    assert.equal(row.health_url, 'http://127.0.0.1:3172/en/api/health');
    assert.equal(row.log_host, 'bestpresent.gift');
    assert.equal(row.analytics_enabled + row.reporting_enabled, 2);
    assert.equal(isExcludedPage({path: '/start'}, row.url), false);
    for (const page of ['/account', '/create', '/api/me', '/start/edit', '/g/secret', '']) {
        assert.equal(isExcludedPage({path: page}, row.url), true);
    }
    const log = path.join(tempDir, 'english.log');
    const app = {...row, log_path: log};
    const line = (page, host = row.log_host, ref = '-') => withRecentTimestamp(hostAwareLine)
        .replace('sosbaderech.co.il', host).replace('GET / ', 'GET ' + page + ' ').replace('"-"', '"' + ref + '"') + '\n';
    fs.writeFileSync(log, line('/help'));
    assert.equal(ingestApp(app), 0);
    fs.appendFileSync(log, line('/?utm_source=test', row.log_host, 'https://name.bestpresent.gift/private') +
        line('/pricing', row.log_host, 'https://example.com/private?secret=1') +
        line('/create') + line('/account') + line('/start/private') + line('/', 'gift.bestpresent.gift'));
    assert.equal(ingestApp(app), 2);
    assert.equal(ingestApp(app), 0);
    assert.deepEqual(db.prepare('SELECT path, referrer FROM visitor_events WHERE app_id = ? ORDER BY source_offset').all(row.id),
        [{path: '/', referrer: null}, {path: '/pricing', referrer: 'https://example.com'}]);
    db.prepare('DELETE FROM visitor_events WHERE app_id = ?').run(row.id);
    db.prepare('DELETE FROM visitor_ingestion_state WHERE app_id = ?').run(row.id);
    assert.equal(row.alerts_enabled, 1);
});

test('BestPresent is watched as a service and never measured', () => {
    const row = db.prepare(`SELECT url, systemd_unit, pm2_name, health_url, log_path, log_host, log_filter,
        analytics_enabled, reporting_enabled, alerts_enabled FROM apps WHERE name = 'BestPresent'`).get();
    assert.deepEqual(row, {
        url: 'https://bestpresent.co.il/',
        systemd_unit: 'bestpresent.service',
        pm2_name: null,
        health_url: 'http://127.0.0.1:3171/bestpresent/api/health',
        log_path: null,
        log_host: null,
        log_filter: null,
        analytics_enabled: 0,
        reporting_enabled: 0,
        alerts_enabled: 1
    });
});

test('seeds Seder with exact host, path, runtime, and client reporting ownership', () => {
    const app = db.prepare(`
        SELECT name, url, pm2_name, log_path, log_host, log_filter,
               health_url, analytics_enabled, reporting_enabled
        FROM apps WHERE name = ?
    `).get('Seder');
    assert.deepEqual(app, {
        name: 'Seder',
        url: 'https://lawebs.co.il/seder',
        pm2_name: 'seder-live',
        log_path: '/var/log/nginx/monitor_host_access.log',
        log_host: 'lawebs.co.il|www.lawebs.co.il',
        log_filter: '/seder',
        health_url: 'http://127.0.0.1:3107/seder',
        analytics_enabled: 1,
        reporting_enabled: 1
    });
});

test('keeps the Manager Site Miryam URL mapped to the preview monitor', () => {
    const app = db.prepare('SELECT url, health_url, reporting_enabled FROM apps WHERE name = ?')
        .get('Miryam Zelig Preview');
    assert.equal(app.url, 'https://vee-app.co.il/Miryam_Zelig/');
    assert.equal(app.health_url, 'https://vee-app.co.il/miryamzelig2/');
    assert.equal(app.reporting_enabled, 0);
});

test('treats our own checks, scripts and page-rendering services as automation', () => {
    const line = (ua) => parseNginxAccessLine(`1.1.1.1 - - [21/Oct/2026:12:00:00 +0300] "GET / HTTP/1.1" 200 10 "-" "${ua}" "www.dfusreuven.co.il"`);
    for (const ua of ['ServerMonitor-Health/1.0', 'node', 'Mozilla/5.0 (compatible)', 'Mozilla/5.0 (compatible; Dataprovider.com)',
        'Mozilla/5.0 (Windows NT 10.0; Microsoft Windows 10.0.26200; en-IL) PowerShell/7.6.5',
        'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0 Mobile Safari/537.36 (compatible; GoogleOther)',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Claude/3.1623.0 Chrome/152.0 Safari/537.36 MSIX']) {
        assert.equal(getBotReason(line(ua)), 'bot user agent', ua);
    }
    // Reduced Chrome on Android is how real phones identify themselves.
    assert.equal(getBotReason(line('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')), '');
});

test('catches production scanner signatures previously counted as candidates', () => {
    const gobuster = parseNginxAccessLine(
        '5.5.5.5 - - [12/Jul/2026:12:04:00 +0300] "GET /.git/config HTTP/1.1" 404 10 "-" "gobuster/3.8.2" "vee-app.co.il"'
    );
    const censys = parseNginxAccessLine(
        '6.6.6.6 - - [12/Jul/2026:12:05:00 +0300] "GET / HTTP/1.1" 200 10 "-" "Mozilla/5.0 (compatible; CensysInspect/1.1)" "vee-app.co.il"'
    );
    assert.equal(getBotReason(gobuster), 'bot user agent');
    assert.equal(getBotReason(censys), 'bot user agent');
    assert.equal(getBotReason({ userAgent: 'WordPress/6.4.3; https://wordpress.org/', path: '/', method: 'GET' }), 'bot user agent');
    assert.equal(getBotReason({ userAgent: 'Mozilla/5.0 (Windows NT) WindowsPowerShell/5.1', path: '/', method: 'GET' }), 'bot user agent');
    assert.equal(getBotReason({ userAgent: 'Python/3.11 aiohttp/3.8.4', path: '/', method: 'GET' }), 'bot user agent');
    assert.equal(getBotReason({ userAgent: 'Mozilla/5.0 (compatible; Odin; https://docs.getodin.com/)', path: '/', method: 'GET' }), 'bot user agent');
    assert.equal(getBotReason({ userAgent: 'Mozilla/5.0 (compatible; CyberConvoyScout/1.0)', path: '/', method: 'GET' }), 'bot user agent');
    // Seen on Alenu and Dfus Reuven in 2026-11, where they set off false "silent measurement" alerts.
    for (const ua of ['Mozilla/5.0', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.6312.86 Safari/537.36',
        'Mozilla/5.0 (compatible; URLCleaner/1.0; +https://github.com/x)', 'Mozilla/5.0 (compatible; WP-Safe-Scanner/1.0)',
        'nameserver-checker-http-validator/1.0', 'Python-urllib/3.13', 'RealCyber-enricher/0.2 (+internal research)',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0']) {
        assert.equal(getBotReason({ userAgent: ua, path: '/', method: 'GET' }), 'bot user agent', ua);
    }
    // Ordinary browsers, including old Internet Explorer, stay candidates.
    for (const ua of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:134.0) Gecko/20100101 Firefox/134.0',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 Edg/156.0.0.0',
        'Mozilla/5.0 (compatible; MSIE 10.0; Windows NT 6.1; Trident/6.0)']) {
        assert.equal(getBotReason({ userAgent: ua, path: '/', method: 'GET', ip: '1.1.1.1' }), '', ua);
    }
});

test('marks only the observed distributed hosting fingerprints as likely bots', () => {
    const safariAutomation = {
        ip: '43.157.147.3',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1',
        method: 'GET', path: '/', status: 200
    };
    const likely = getBotClassification(safariAutomation);
    assert.equal(likely.classification, 'likely_bot');
    assert.equal(likely.confidence, 95);
    assert.equal(getBotClassification({ ...safariAutomation, ip: '1.2.3.4' }).classification, 'candidate');
});

test('stores deduplicated first-party browser signals against an exact configured site', () => {
    const payload = {
        event_id: 'event_1234567890abcdef',
        visitor_id: 'visitor_1234567890abcdef',
        session_id: 'session_1234567890abcdef',
        path: '/product/aura-solitaire-ring?metal=white',
        webdriver: false
    };
    assert.equal(isAuthorizedSignal('test-visitor-signal-key'), true);
    assert.equal(isAuthorizedSignal('wrong-key'), false);
    const siteUrl = 'https://www.dfusreuven.co.il/';
    assert.equal(findSignalApp(siteUrl).name, 'Dfus Reuven');
    assert.equal(findSignalApp('https://unknown.example/'), null);
    assert.deepEqual(recordBrowserSignal({ body: payload, ip: '1.2.3.4', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', siteUrl }), {
        accepted: true, duplicate: false, app: 'Dfus Reuven'
    });
    assert.deepEqual(recordBrowserSignal({ body: payload, ip: '1.2.3.4', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', siteUrl }), {
        accepted: true, duplicate: true, app: 'Dfus Reuven'
    });
    const stored = db.prepare(`
        SELECT event_id, ip, visitor_hash, session_hash, path, automation_hint
        FROM browser_signals WHERE event_id = ?
    `).get(payload.event_id);
    assert.equal(stored.ip, '1.2.3.4');
    assert.notEqual(stored.visitor_hash, payload.visitor_id);
    assert.notEqual(stored.session_hash, payload.session_id);
    assert.equal(stored.path, '/product/aura-solitaire-ring');
    assert.equal(stored.automation_hint, 0);
    assert.throws(
        () => recordBrowserSignal({ body: { ...payload, event_id: 'event_unknown_12345678' }, ip: '1.2.3.4', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', siteUrl: 'https://unknown.example/' }),
        /not configured/
    );
});

test('stores privacy-safe PDF Studio product, visibility, and heatmap events while filtering automation', () => {
    const siteUrl = 'https://lawebs.co.il/pdf-studio/';
    const common = {
        visitor_id: 'visitor_product_1234567890',
        session_id: 'session_product_1234567890',
        path: '/pdf-studio/pdf-editor',
        webdriver: false
    };
    assert.deepEqual(recordEngagementSignal({
        body: {
            ...common,
            kind: 'engagement',
            event_id: 'engagement_1234567890abc',
            scroll_depth: 75,
            dwell_ms: 45000,
            viewport_width: 1440,
            viewport_class: 'desktop',
            zones: [{ zone: 'editor-save', taps: 2 }],
            views: [{ zone: 'editor-canvas', views: 1, dwell_ms: 32000 }],
            heatmap: [{ x: 8, y: 3, taps: 2 }]
        },
        ip: '1.2.3.4',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0)',
        siteUrl
    }), { accepted: true, duplicate: false, app: 'PDF Studio' });

    recordProductEvent({
        body: {
            ...common,
            kind: 'product',
            event_id: 'product_1234567890abcdef',
            event_type: 'editor_saved',
            label: 'editor',
            value: 2048
        },
        ip: '1.2.3.4',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0)',
        siteUrl
    });
    recordProductEvent({
        body: {
            ...common,
            event_id: 'product_bot_1234567890abc',
            event_type: 'tool_opened',
            label: 'merge'
        },
        ip: '5.6.7.8',
        userAgent: 'curl/8.1',
        siteUrl
    });

    const app = db.prepare('SELECT id FROM apps WHERE name = ?').get('PDF Studio');
    assert.deepEqual(db.prepare('SELECT zone, taps FROM engagement_zones WHERE app_id = ?').get(app.id), { zone: 'editor-save', taps: 2 });
    assert.deepEqual(db.prepare('SELECT zone, views, dwell_ms FROM engagement_zone_views WHERE app_id = ?').get(app.id), { zone: 'editor-canvas', views: 1, dwell_ms: 32000 });
    assert.deepEqual(db.prepare('SELECT viewport_class, cell_x, cell_y, taps FROM engagement_heatmap_cells WHERE app_id = ?').get(app.id), { viewport_class: 'desktop', cell_x: 8, cell_y: 3, taps: 2 });
    assert.deepEqual(db.prepare('SELECT event_type, label, value, automation_hint FROM product_events WHERE event_id = ?').get('product_1234567890abcdef'), { event_type: 'editor_saved', label: 'editor', value: 2048, automation_hint: 0 });
    assert.equal(db.prepare('SELECT automation_hint FROM product_events WHERE event_id = ?').get('product_bot_1234567890abc').automation_hint, 1);
    assert.throws(() => validateProductEventBody({ ...common, event_id: 'invalid_product_123456789', event_type: 'document_content', label: 'private.pdf' }), /Invalid product event/);

    const analytics = getEngagement(
        { id: app.id, name: 'PDF Studio', url: siteUrl },
        { from: new Date(Date.now() - 60000).toISOString(), to: new Date(Date.now() + 60000).toISOString() }
    );
    assert.equal(analytics.product.summary.saves, 1);
    assert.equal(analytics.product.summary.automated_events, 1);
    assert.equal(analytics.heatmaps[0].cells[0].taps, 2);
    assert.equal(analytics.viewed_zones[0].zone, 'editor-canvas');
});

test('resolves every supported public site for first-party browser signals', () => {
    const canonicalSites = new Map([
        ['https://vee-app.co.il/', 'Vee Landing'],
        ['https://lawebs.co.il/pdf-studio/', 'PDF Studio'],
        ['https://sosbaderech.co.il/', 'SOS Landing'],
        ['https://miryamzelig.co.il/', 'Miryam Zelig'],
        ['https://alenu.co.il/', 'Alenu'],
        ['https://lawebs.co.il/cv/', 'Mila Tova CV'],
        ['https://lawebs.co.il/seder', 'Seder'],
        ['https://vee-app.co.il/OnYourWay', 'On Your Way'],
        ['https://www.dfusreuven.co.il/', 'Dfus Reuven']
    ]);
    canonicalSites.forEach((name, url) => assert.equal(findSignalApp(url)?.name, name));
    assert.equal(findSignalApp('https://vee-app.co.il/text-to-pdf'), null);
    assert.equal(findSignalApp('https://vee-app.co.il/pixel-dungeon/'), null);
    assert.equal(findSignalApp('https://www.libidiamonds.co.il/'), null);
});

test('separates page views from assets, API calls, errors, and non-navigation methods', () => {
    for (const prefix of ['/shay/', '/kaid/']) {
        assert.equal(isPageView({ method: 'GET', path: prefix, status: 200 }), true);
        for (const asset of ['sfx/hit.mp3', 'sfx/run.wav', 'sfx/step.ogg', 'models/hero.GLB', 'models/men.kmp']) {
            assert.equal(isPageView({ method: 'GET', path: prefix + asset, status: 200 }), false, asset);
        }
    }
    assert.equal(isPageView({ method: 'GET', path: '/jewelry/rings', status: 200 }), true);
    assert.equal(isPageView({ method: 'GET', path: '/_next/image', status: 200 }), false);
    assert.equal(isPageView({ method: 'GET', path: '/images/ring.webp', status: 200 }), false);
    assert.equal(isPageView({ method: 'GET', path: '/api/products', status: 200 }), false);
    assert.equal(isPageView({ method: 'GET', path: '/missing', status: 404 }), false);
    assert.equal(isPageView({ method: 'GET', path: '/', status: 301 }), false);
    assert.equal(isPageView({ method: 'HEAD', path: '/', status: 200 }), false);
    assert.equal(isPageView({ method: 'POST', path: '/checkout', status: 200 }), false);
});

test('excludes nested application APIs, framework images and infrastructure paths from pages', () => {
    const diagnosticPaths = [
        '/PizzaManager/api/public/shops/oven-demo',
        '/seder/_next/image',
        '/.well-known/acme-challenge',
        '/pdf-studio/manifest.webmanifest',
        '/dataimage/svg+xml;base64,PHN2Zw',
        '/miryam/data:image/svg+xml;base64,PHN2Zw'
    ];
    diagnosticPaths.forEach(path => assert.equal(isPageView({ method: 'GET', path, status: 200 }), false, path));
    ['/PizzaManager/oven-demo', '/seder', '/pdf-studio/', '/product/ring', '/jewelry/rings'].forEach(path =>
        assert.equal(isPageView({ method: 'GET', path, status: 200 }), true, path));
});

test('backfills, classifies, deduplicates, and incrementally ingests', () => {
    const logPath = path.join(tempDir, 'access.log');
    fs.writeFileSync(logPath, `${withRecentTimestamp(humanLine, 3)}\n${withRecentTimestamp(botLine, 2)}\n`, 'utf8');
    const appId = db.prepare('INSERT INTO apps (name, log_path, log_filter) VALUES (?, ?, ?)')
        .run('Test Site', logPath, '/site/').lastInsertRowid;
    const app = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId);

    assert.equal(ingestApp(app), 2);
    assert.equal(ingestApp(app), 0);
    assert.deepEqual(db.prepare('SELECT is_bot, COUNT(*) AS count FROM visitor_events WHERE app_id = ? GROUP BY is_bot ORDER BY is_bot').all(appId), [
        { is_bot: 0, count: 1 }, { is_bot: 1, count: 1 }
    ]);

    fs.appendFileSync(logPath, `${withRecentTimestamp(secondHumanLine, 1)}\n`, 'utf8');
    assert.equal(ingestApp(app), 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM visitor_events WHERE app_id = ?').get(appId).count, 3);
});

test('what an excluded page asked for is kept without its address; pages keep where they were reached from', () => {
    const logPath = path.join(tempDir, 'referrers.log');
    const line = (request, status, referrer) => withRecentTimestamp(`1.2.3.4 - - [x] "${request} HTTP/2.0" ${status} 10 "${referrer}" "Mozilla/5.0 (Windows NT 10.0)" "lawebs.co.il"`, 1);
    const gift = 'https://lawebs.co.il/bestpresent/noa';
    const cases = [
        ['GET /bestpresent/noa', 200, '-', undefined],
        ['POST /.well-known/vee-visitor-signal', 204, gift, null],
        ['GET /.well-known/server-monitor-growth.js', 200, 'https://www.lawebs.co.il/bestpresent/g/token', null],
        ['GET /favicon.ico', 404, gift, null],
        ['POST /.well-known/vee-growth-signal', 204, 'https://lawebs.co.il/work/koral/', 'https://lawebs.co.il/work/koral/'],
        ['GET /assets/app.js', 200, 'https://lawebs.co.il/bestpresents', 'https://lawebs.co.il/bestpresents'],
        ['GET /', 200, 'https://lawebs.co.il/Koralevents', 'https://lawebs.co.il/Koralevents'],
        ['GET /missing', 404, 'https://lawebs.co.il/cv/', 'https://lawebs.co.il/cv/'],
        ['GET /contact', 200, '-', null]
    ];
    fs.writeFileSync(logPath, cases.map(([request, status, referrer]) => line(request, status, referrer) + '\n').join(''));
    const laWebs = db.prepare("SELECT log_host, log_exclude FROM apps WHERE name = 'LA webs'").get();
    const id = db.prepare('INSERT INTO apps (name, log_path, log_host, log_exclude) VALUES (?, ?, ?, ?)').run('Referrers Site', logPath, laWebs.log_host, laWebs.log_exclude).lastInsertRowid;
    assert.equal(ingestApp(db.prepare('SELECT * FROM apps WHERE id = ?').get(id)), cases.length - 1);
    assert.deepEqual(db.prepare('SELECT path, referrer FROM visitor_events WHERE app_id = ? ORDER BY source_offset').all(id),
        cases.slice(1).map(([request, , , expected]) => ({ path: request.split(' ')[1], referrer: expected })));
    db.prepare('DELETE FROM apps WHERE id = ?').run(id);
});

test('purges raw visitor events older than 90 days', () => {
    const app = db.prepare('SELECT id FROM apps WHERE name = ?').get('Test Site');
    db.prepare(`INSERT INTO visitor_events (app_id, source_file_id, source_offset, occurred_at, ip)
        VALUES (?, 'old-file', 999, '2020-01-01T00:00:00.000Z', '9.9.9.9')`).run(app.id);
    assert.equal(purgeExpiredEvents(), 1);
});

test('reclassifies stored automation and page views when rules change', () => {
    db.prepare("DELETE FROM monitor_metadata WHERE key = 'visitor_classification_ruleset'").run();
    const app = db.prepare('SELECT id FROM apps WHERE name = ?').get('Test Site');
    db.prepare(`INSERT INTO visitor_events (
        app_id, source_file_id, source_offset, occurred_at, ip, method, path,
        status, user_agent, is_bot, is_page_view
    ) VALUES (?, 'reclassify', 1001, '2026-07-12T10:00:00.000Z', '8.8.8.8', 'GET', '/', 200, 'WordPress/6.4.3; https://wordpress.org/', 0, 0)`).run(app.id);
    db.prepare(`INSERT INTO visitor_events (
        app_id, source_file_id, source_offset, occurred_at, ip, method, path,
        status, user_agent, is_bot, bot_reason, is_page_view
    ) VALUES (?, 'preserve-bot', 1002, '2026-07-12T10:01:00.000Z', '8.8.4.4', 'GET', '/', 200, 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', 1, 'attack signature', 1)`).run(app.id);
    db.prepare(`INSERT INTO visitor_events (
        app_id, source_file_id, source_offset, occurred_at, ip, method, path,
        status, user_agent, is_bot, is_page_view
    ) VALUES (?, 'stale-page-rule', 1003, '2026-07-12T10:02:00.000Z', '8.8.4.4', 'GET', '/seder/_next/image', 200, 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', 0, 1)`).run(app.id);
    const result = refreshStoredEventClassifications();
    const event = db.prepare("SELECT is_bot, bot_reason, bot_classification, bot_confidence, is_page_view FROM visitor_events WHERE source_file_id = 'reclassify'").get();
    assert.ok(result.scanned > 0);
    assert.equal(event.is_bot, 1);
    assert.equal(event.bot_reason, 'bot user agent');
    assert.equal(event.bot_classification, 'bot');
    assert.equal(event.bot_confidence, 100);
    assert.equal(event.is_page_view, 1);
    const preserved = db.prepare("SELECT is_bot, bot_reason, bot_classification FROM visitor_events WHERE source_file_id = 'preserve-bot'").get();
    assert.deepEqual(preserved, { is_bot: 1, bot_reason: 'attack signature', bot_classification: 'bot' });
    assert.equal(db.prepare("SELECT is_page_view FROM visitor_events WHERE source_file_id = 'stale-page-rule'").get().is_page_view, 0);
});

test('upgrading page rules preserves game requests, ownership and bot exclusions', () => {
    const { id } = db.prepare("SELECT id FROM apps WHERE name = 'SHAY'").get();
    db.prepare("UPDATE monitor_metadata SET value='2026-11-11.1' WHERE key='visitor_classification_ruleset'").run();
    const insert = db.prepare("INSERT INTO visitor_events (app_id, source_file_id, source_offset, occurred_at, ip, method, path, status, is_bot, bot_classification, is_page_view) VALUES (?, 'game-media', ?, CURRENT_TIMESTAMP, '192.0.2.1', 'GET', ?, 200, 1, 'internal', 1)");
    ['/shay/', '/kaid/models/hero.kmp', '/shay/sfx/hit.mp3'].forEach((url, i) => insert.run(id, i, url));
    assert.ok(refreshStoredEventClassifications().updated >= 2);
    assert.deepEqual(db.prepare("SELECT is_page_view, bot_classification FROM visitor_events WHERE app_id=? AND source_file_id='game-media' ORDER BY source_offset").raw().all(id),
        [[1, 'internal'], [0, 'internal'], [0, 'internal']]);
    assert.deepEqual(refreshStoredEventClassifications(), { scanned: 0, updated: 0 });
});

test('path segment ownership isolates Koral routes, LA webs and its sibling apps', () => {
    const matches = (name, host, path) => {
        const app = db.prepare('SELECT * FROM apps WHERE name = ?').get(name);
        return isTargetAppLine('', name, app.log_filter, app.log_host, app.log_exclude, { host, path });
    };
    assert.equal(matches('Koral Events', 'lawebs.co.il', '/Koralevents'), true);
    assert.equal(matches('Koral Events', 'lawebs.co.il', '/Koralevents/booking'), true);
    assert.equal(matches('Koral Events', 'lawebs.co.il', '/Koralevents2'), false);
    assert.equal(matches('Koral Events 2', 'lawebs.co.il', '/Koralevents2/booking'), true);
    assert.equal(matches('Koral Events', 'example.com', '/Koralevents'), false);
    assert.equal(matches('LA webs', 'lawebs.co.il', '/seder'), false);
    assert.equal(matches('LA webs', 'lawebs.co.il', '/Koralevents2'), false);
    assert.equal(matches('LA webs', 'lawebs.co.il', '/'), true);
    for (const path of ['/alenu/', '/cv/', '/cv-manager/login', '/desk/', '/allsee/', '/videos/', '/rc/', '/PizzaManager/p/oven-demo/', '/pdf-studio/', '/alenu-crm', '/mila-tova-crm/', '/easy-upload/s/a', '/life', '/kaid/', '/shay/', '/gameprototype/', '/yomuledet/', '/bestpresent', '/bestpresent/', '/bestpresent/noa']) {
        assert.equal(matches('LA webs', 'lawebs.co.il', path), false, path);
    }
    // No measured site owns BestPresent's own domain or a gift's name under it.
    for (const { name } of db.prepare('SELECT name FROM apps WHERE analytics_enabled = 1').all()) {
        for (const host of ['bestpresent.co.il', 'noa.bestpresent.co.il']) assert.equal(matches(name, host, '/'), false, `${name} ${host}`);
    }
    assert.equal(matches('LA webs', 'lawebs.co.il', '/work/koral/'), true);
    assert.equal(matches('SHAY', 'lawebs.co.il', '/kaid/') && matches('SHAY', 'lawebs.co.il', '/shay/'), true);
    assert.equal(matches('SHAY', 'lawebs.co.il', '/kaid-project'), false);
    assert.equal(matches('Mila Tova CV', 'lawebs.co.il', '/cv/'), true);
    assert.equal(matches('Mila Tova CV', 'lawebs.co.il', '/cv-manager/'), false);
    assert.equal(matches('Alenu', 'alenu.co.il', '/'), true);
    assert.equal(matches('Alenu', 'alenu.co.il', '/alenu-crm/form/start'), false);
    assert.equal(matches('LA webs', 'lawebs.co.il', '/lifestyle'), true);
    // The reserve-duty pages are their own site since 2026-11-11.
    assert.equal(matches('Alenu', 'www.alenu.co.il', '/miluim.html'), false);
    assert.equal(matches('Alenu Miluim', 'www.alenu.co.il', '/miluim.html'), true);
    assert.equal(matches('Alenu Miluim', 'alenu.co.il', '/miluim-guide'), true);
    assert.equal(matches('Alenu Miluim', 'alenu.co.il', '/start'), false);
    assert.equal(matches('Alenu', 'alenu.co.il', '/desk/start/reserve'), false);
    assert.equal(matches('Alenu', 'lawebs.co.il', '/alenu/'), false);
    assert.equal(matches('Pizza Manager', 'lawebs.co.il', '/PizzaManager/p/oven-demo/'), true);
    assert.equal(matches('Pizza Manager', 'lawebs.co.il', '/PizzaManager/admin/'), false);
    assert.equal(matches('Vee Landing', 'vee-app.co.il', '/maavar/documents'), false);
    assert.equal(matches('Seder', 'lawebs.co.il', '/seder-other'), false);
});


test('a complete archive window skips disk reads after an exclusion changes', () => {
    const { backfillArchivedLogs, BACKFILL_DAYS } = require('../visitorAnalytics');
    const log = path.join(tempDir, 'not-mounted', 'history.log');
    const id = db.prepare('INSERT INTO apps (name, log_path) VALUES (?, ?)').run('Full History', log).lastInsertRowid;
    const oldest = new Date(Date.now() - (BACKFILL_DAYS + 1) * 86400000).toISOString();
    db.prepare(`INSERT INTO visitor_events (app_id,source_file_id,source_offset,occurred_at,ip)
        VALUES (?, 'complete', 1, ?, '1.1.1.1')`).run(id, oldest);
    assert.equal(backfillArchivedLogs({ id, log_path: log, log_exclude: '/life' }), 0);
    const state = db.prepare('SELECT value FROM monitor_metadata WHERE key LIKE ?').pluck().get(`archive-backfill-v1:${id}:%`);
    assert.equal(JSON.parse(state).inserted, 0);
    db.prepare('DELETE FROM apps WHERE id = ?').run(id);
});

test('restores older rotated and compressed logs once without replaying existing history', () => {
    const { backfillArchivedLogs } = require('../visitorAnalytics');
    const zlib = require('zlib');
    const logPath = path.join(tempDir, 'history.log');
    fs.writeFileSync(logPath, withRecentTimestamp(humanLine, 1) + '\n');
    fs.writeFileSync(logPath + '.1', withRecentTimestamp(secondHumanLine, 2) + '\n');
    fs.writeFileSync(logPath + '.2.gz', zlib.gzipSync(withRecentTimestamp(humanLine, 3) + '\n'));
    const id = db.prepare('INSERT INTO apps (name, log_path, log_filter) VALUES (?, ?, ?)').run('History Site', logPath, '/site/').lastInsertRowid;
    const app = db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
    assert.equal(ingestApp(app), 1);
    assert.equal(backfillArchivedLogs(app), 2);
    assert.equal(backfillArchivedLogs(app), 0);
    db.prepare("DELETE FROM monitor_metadata WHERE key LIKE ?").run(`archive-backfill-v1:${id}:%`);
    assert.equal(backfillArchivedLogs(app), 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM visitor_events WHERE app_id = ?').get(id).n, 3);
});

test('hosting networks are likely automation, consumer ISPs and privacy relays are not', () => {
    const networks = require('../networks');
    const table = { '34.140.1.1': { autonomous_system_number: 396982, autonomous_system_organization: 'Google LLC' },
        '5.29.1.1': { autonomous_system_number: 12849, autonomous_system_organization: 'Hot-Net internet services Ltd.' },
        '9.9.9.9': { autonomous_system_number: 64500, autonomous_system_organization: 'Example Hosting Ltd' },
        '172.226.1.1': { autonomous_system_number: 36183, autonomous_system_organization: 'Akamai Technologies, Inc.' } };
    networks._setReaderForTests({ get: (ip) => table[ip] || null });
    try {
        const line = (ip) => parseNginxAccessLine(`${ip} - - [21/Oct/2026:12:00:00 +0300] "GET / HTTP/1.1" 200 10 "-" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36" "www.dfusreuven.co.il"`);
        assert.equal(getBotReason(line('34.140.1.1')), 'hosting network');
        assert.equal(getBotReason(line('9.9.9.9')), 'hosting network');
        assert.equal(getBotReason(line('5.29.1.1')), '');
        assert.equal(getBotReason(line('172.226.1.1')), '');
    } finally {
        networks._setReaderForTests(null);
    }
});

test('a pending hosting-network session counts only after its own interaction', () => {
    const networks = require('../networks');
    networks._setReaderForTests({ get: (ip) => ip === '34.140.1.1' ? { autonomous_system_number: 396982, autonomous_system_organization: 'Google LLC' } : null });
    try {
        const { recordInteraction } = require('../browserSignals');
        const siteUrl = 'https://www.dfusreuven.co.il/';
        const body = { event_id: 'event_vpn_1234567890abcd', visitor_id: 'visitor_vpn_1234567890ab', session_id: 'session_vpn_1234567890ab', path: '/' };
        recordBrowserSignal({ body, ip: '34.140.1.1', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', siteUrl });
        const hint = () => db.prepare('SELECT automation_hint FROM browser_signals WHERE event_id = ?').get(body.event_id).automation_hint;
        assert.equal(hint(), 2);
        assert.equal(recordInteraction({ body: { event_id: 'event_vpnbot_1234567890a', session_id: body.session_id, webdriver: true }, ip: '34.140.1.1', userAgent: 'Mozilla/5.0', siteUrl }).released, 0);
        assert.equal(hint(), 2);
        assert.equal(recordInteraction({ body: { event_id: 'event_vpnhit_1234567890a', session_id: body.session_id }, ip: '34.140.1.1', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', siteUrl }).released, 1);
        assert.equal(hint(), 0);
    } finally {
        networks._setReaderForTests(null);
    }
});


test('nested font downloads never count as page views', () => {
    for(const ext of ['ttf','otf','woff','woff2','eot']) assert.equal(isPageView({method:'GET',status:200,path:'/alenu/assets/fonts/heebo.'+ext}),false);
    assert.equal(isPageView({method:'GET',status:200,path:'/alenu/start.html'}),true);
});

test('a trailing * owns a page family; plain filters own whole path segments', () => {
    for (const path of ['/miluim', '/miluim.html', '/miluim-guide', '/miluim-guide.html']) assert.equal(pathMatches(path, '/miluim*'), true, path);
    for (const path of ['/', '/start', '/mil']) assert.equal(pathMatches(path, '/miluim*'), false, path);
    assert.equal(pathMatches('/cv/', '/cv'), true);
    assert.equal(pathMatches('/cv-manager', '/cv'), false);
    assert.equal(pathMatches('/anything', '/*'), false);
    const line = (path) => `1.1.1.1 - - [11/Nov/2026:10:00:00 +0200] "GET ${path} HTTP/1.1" 200 10 "-" "Mozilla/5.0" "alenu.co.il"`;
    assert.equal(isTargetAppLine(line('/miluim-guide'), 'Alenu', null, 'alenu.co.il', '/desk|/miluim*'), false);
    assert.equal(isTargetAppLine(line('/start'), 'Alenu', null, 'alenu.co.il', '/desk|/miluim*'), true);
    assert.equal(isTargetAppLine(line('/miluim-guide'), 'Alenu Miluim', '/miluim*', 'alenu.co.il', null), true);
});
