const Database = require('better-sqlite3');
const path = require('path');
const bcrypt = require('bcryptjs');
const { isPageOf, matchesAny } = require('./logParser');

const dbPath = process.env.MONITOR_DB_PATH || path.join(__dirname, 'monitor.db');
// Every process shares this file; wait for another writer (e.g. a reclassification) rather than failing at startup.
const db = new Database(dbPath, {
    timeout: 30000,
    verbose: process.env.NODE_ENV !== 'production' && process.env.DB_VERBOSE === 'true' ? console.log : undefined
});
db.pragma('journal_mode = WAL');
// Shrink the WAL back after checkpoints instead of keeping its largest size on disk.
db.pragma('journal_size_limit = 16777216');
db.pragma('foreign_keys = ON');

// Initialize schema
db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS apps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        url TEXT,
        pm2_name TEXT,
        log_path TEXT,
        status TEXT DEFAULT 'unknown',
        last_checked DATETIME DEFAULT CURRENT_TIMESTAMP,
        last_alerted_at DATETIME,
        health_port INTEGER,
        health_path TEXT,
        log_filter TEXT,
        log_host TEXT,
        log_exclude TEXT,
        health_url TEXT,
        analytics_enabled INTEGER DEFAULT 1,
        reporting_enabled INTEGER DEFAULT 1,
        alerts_enabled INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER,
        visitors INTEGER DEFAULT 0,
        requests INTEGER DEFAULT 0,
        attacks INTEGER DEFAULT 0,
        cpu_usage REAL DEFAULT 0,
        ram_usage REAL DEFAULT 0,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (app_id) REFERENCES apps (id)
    );

    CREATE TABLE IF NOT EXISTS visitor_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        source_file_id TEXT NOT NULL,
        source_offset INTEGER NOT NULL,
        occurred_at DATETIME NOT NULL,
        ip TEXT NOT NULL,
        method TEXT,
        path TEXT,
        status INTEGER,
        referrer TEXT,
        host TEXT,
        user_agent TEXT,
        device_type TEXT DEFAULT 'Unknown',
        is_bot INTEGER DEFAULT 0,
        bot_reason TEXT,
        bot_classification TEXT DEFAULT 'candidate',
        bot_confidence INTEGER DEFAULT 0,
        is_page_view INTEGER DEFAULT 0,
        country_code TEXT,
        region TEXT,
        city TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE,
        UNIQUE (app_id, source_file_id, source_offset)
    );

    CREATE TABLE IF NOT EXISTS browser_signals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        occurred_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ip TEXT NOT NULL,
        visitor_hash TEXT NOT NULL,
        session_hash TEXT NOT NULL,
        visit_hash TEXT,
        path TEXT NOT NULL,
        user_agent TEXT,
        automation_hint INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE,
        UNIQUE (app_id, event_id)
    );

    CREATE TABLE IF NOT EXISTS engagement_signals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        occurred_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        session_hash TEXT NOT NULL,
        path TEXT NOT NULL,
        scroll_depth INTEGER NOT NULL,
        dwell_ms INTEGER DEFAULT 0,
        viewport_width INTEGER,
        automation_hint INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE,
        UNIQUE (app_id, event_id)
    );

    CREATE TABLE IF NOT EXISTS engagement_zones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        occurred_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        path TEXT NOT NULL,
        zone TEXT NOT NULL,
        taps INTEGER NOT NULL DEFAULT 1,
        automation_hint INTEGER DEFAULT 0,
        FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE,
        UNIQUE (app_id, event_id, zone)
    );

    CREATE TABLE IF NOT EXISTS engagement_zone_views (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        occurred_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        path TEXT NOT NULL,
        zone TEXT NOT NULL,
        views INTEGER NOT NULL DEFAULT 1,
        dwell_ms INTEGER NOT NULL DEFAULT 0,
        automation_hint INTEGER DEFAULT 0,
        FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE,
        UNIQUE (app_id, event_id, zone)
    );

    CREATE TABLE IF NOT EXISTS engagement_heatmap_cells (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        occurred_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        path TEXT NOT NULL,
        viewport_class TEXT NOT NULL,
        cell_x INTEGER NOT NULL,
        cell_y INTEGER NOT NULL,
        taps INTEGER NOT NULL DEFAULT 1,
        automation_hint INTEGER DEFAULT 0,
        FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE,
        UNIQUE (app_id, event_id, viewport_class, cell_x, cell_y)
    );

    CREATE TABLE IF NOT EXISTS product_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        occurred_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        visitor_hash TEXT NOT NULL,
        session_hash TEXT NOT NULL,
        path TEXT NOT NULL,
        event_type TEXT NOT NULL,
        label TEXT NOT NULL,
        value INTEGER,
        automation_hint INTEGER DEFAULT 0,
        FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE,
        UNIQUE (app_id, event_id)
    );

    CREATE TABLE IF NOT EXISTS visitor_ingestion_state (
        app_id INTEGER PRIMARY KEY,
        log_path TEXT NOT NULL,
        source_file_id TEXT,
        byte_offset INTEGER DEFAULT 0,
        partial_line TEXT DEFAULT '',
        last_ingested_at DATETIME,
        backfill_complete INTEGER DEFAULT 0,
        FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS email_report_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        report_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        recipient TEXT NOT NULL,
        provider_id TEXT,
        status TEXT NOT NULL,
        error TEXT,
        sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (report_type, period_key, recipient)
    );

    CREATE TABLE IF NOT EXISTS monitor_metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_visitor_events_app_ip_time
        ON visitor_events (app_id, ip, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_browser_signals_app_time
        ON browser_signals (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_browser_signals_app_visitor_time
        ON browser_signals (app_id, visitor_hash, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_engagement_signals_app_time
        ON engagement_signals (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_engagement_zones_app_time
        ON engagement_zones (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_engagement_zone_views_app_time
        ON engagement_zone_views (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_engagement_heatmap_app_time
        ON engagement_heatmap_cells (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_product_events_app_time
        ON product_events (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_product_events_app_type_time
        ON product_events (app_id, event_type, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_metrics_timestamp
        ON metrics (timestamp);
`);

// Insert default admin if not exists
const adminExists = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
if (!adminExists && process.env.MONITOR_BOOTSTRAP_PASSWORD) {
    if (process.env.MONITOR_BOOTSTRAP_PASSWORD.length < 15) throw new Error('MONITOR_BOOTSTRAP_PASSWORD must contain at least 15 characters');
    const hash = bcrypt.hashSync(process.env.MONITOR_BOOTSTRAP_PASSWORD, 12);
    db.prepare('INSERT INTO users (username, password) VALUES (?, ?)').run('admin', hash);
    console.log('Initial administrator created from explicit bootstrap configuration');
}

// Programmatic Migrations for schema updates
// Keep source sessions for exact attribution and split visits after 30 idle minutes.
if (!db.prepare('PRAGMA table_info(browser_signals)').all().some(c => c.name === 'visit_hash')) {
    db.exec('ALTER TABLE browser_signals ADD COLUMN visit_hash TEXT');
}
db.exec(`
    CREATE INDEX IF NOT EXISTS idx_browser_session_time ON browser_signals(app_id, session_hash, occurred_at DESC);
    CREATE TABLE IF NOT EXISTS browser_interactions (
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        session_hash TEXT NOT NULL, scope TEXT NOT NULL, occurred_at TEXT NOT NULL,
        PRIMARY KEY(app_id, session_hash, scope)
    );
`);
const browserVisitRuleset = 'browser-visits-2026-10-27.2';
if (db.prepare("SELECT value FROM monitor_metadata WHERE key='browser_visit_ruleset'").get()?.value !== browserVisitRuleset) {
    db.exec(`WITH ordered AS (
        SELECT id, app_id, visitor_hash, session_hash, occurred_at,
            LAG(occurred_at) OVER (PARTITION BY app_id, visitor_hash ORDER BY occurred_at, id) AS previous
        FROM browser_signals
    ), visits AS (
        SELECT id, visitor_hash || ':' || SUM(CASE WHEN previous IS NULL OR
            (julianday(occurred_at)-julianday(previous))*86400 >= 1800 THEN 1 ELSE 0 END)
            OVER (PARTITION BY app_id, visitor_hash ORDER BY occurred_at, id) AS visit_hash FROM ordered
    ) UPDATE browser_signals SET visit_hash=(SELECT visit_hash FROM visits WHERE visits.id=browser_signals.id)`);
    db.prepare("INSERT INTO monitor_metadata(key,value) VALUES('browser_visit_ruleset',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP").run(browserVisitRuleset);
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN last_alerted_at DATETIME`);
    console.log('Added column last_alerted_at to apps table');
} catch (e) {
    // Column already exists or table doesn't exist
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN health_port INTEGER`);
    console.log('Added column health_port to apps table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN health_path TEXT`);
    console.log('Added column health_path to apps table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN log_filter TEXT`);
    console.log('Added column log_filter to apps table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN log_host TEXT`);
    console.log('Added column log_host to apps table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN log_exclude TEXT`);
    console.log('Added column log_exclude to apps table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE visitor_events ADD COLUMN host TEXT`);
    console.log('Added column host to visitor_events table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE visitor_events ADD COLUMN is_page_view INTEGER DEFAULT 0`);
    console.log('Added column is_page_view to visitor_events table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE visitor_events ADD COLUMN bot_classification TEXT DEFAULT 'candidate'`);
    console.log('Added column bot_classification to visitor_events table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE visitor_events ADD COLUMN bot_confidence INTEGER DEFAULT 0`);
    console.log('Added column bot_confidence to visitor_events table');
} catch (e) {
    // Column already exists
}

db.exec(`
    -- Page rankings and missing-page reports need only a small fraction of the ledger.
    CREATE INDEX IF NOT EXISTS idx_visitor_app_pages ON visitor_events
        (app_id, occurred_at DESC, ip) WHERE is_bot = 0 AND is_page_view = 1;
    CREATE INDEX IF NOT EXISTS idx_visitor_app_missing ON visitor_events
        (app_id, occurred_at DESC, path, ip, method) WHERE is_bot = 0 AND is_page_view = 0 AND status = 404;
    -- Range summaries and per-site rankings can scan narrow indexes instead of loading every request body.
    CREATE INDEX IF NOT EXISTS idx_visitor_range_stats ON visitor_events
        (occurred_at, is_bot, is_page_view, ip, bot_classification);
    CREATE INDEX IF NOT EXISTS idx_visitor_app_summary ON visitor_events
        (app_id, occurred_at DESC, is_bot, is_page_view, ip, bot_classification);
    DROP INDEX IF EXISTS idx_visitor_app_stats;
    -- Raw bot diagnostics can filter the covering app/time index. Free pages stay reusable in WAL mode.
    DROP INDEX IF EXISTS idx_visitor_events_app_page_time;
    DROP INDEX IF EXISTS idx_visitor_events_app_bot_time;
    CREATE INDEX IF NOT EXISTS idx_browser_range_summary ON browser_signals
        (occurred_at, app_id, automation_hint, visitor_hash, visit_hash);
    -- Only candidate pages need the dimension fields. Keep raw assets and bot requests out.
    CREATE INDEX IF NOT EXISTS idx_visitor_page_dimensions ON visitor_events
        (occurred_at DESC, ip, app_id, city, path, referrer, device_type)
        WHERE is_bot = 0 AND is_page_view = 1;
    DROP INDEX IF EXISTS idx_visitor_page_time;
    -- A missing referrer must cost one index seek, even on a busy site.
    CREATE INDEX IF NOT EXISTS idx_visitor_404_referrer ON visitor_events
        (app_id, path, occurred_at DESC)
        WHERE status = 404 AND referrer IS NOT NULL AND referrer NOT IN ('', '-');
    DROP INDEX IF EXISTS idx_visitor_events_time;
    DROP INDEX IF EXISTS idx_visitor_events_app_time;
    CREATE INDEX IF NOT EXISTS idx_visitor_candidate_ip_time
        ON visitor_events (ip, occurred_at) WHERE is_bot = 0 AND is_page_view = 1;
    CREATE INDEX IF NOT EXISTS idx_visitor_candidate_app_ip_time
        ON visitor_events (app_id, ip, occurred_at) WHERE is_bot = 0 AND is_page_view = 1;
    CREATE INDEX IF NOT EXISTS idx_browser_signals_app_time
        ON browser_signals (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_browser_signals_app_visitor_time
        ON browser_signals (app_id, visitor_hash, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_engagement_signals_app_time
        ON engagement_signals (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_engagement_zones_app_time
        ON engagement_zones (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_engagement_zone_views_app_time
        ON engagement_zone_views (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_engagement_heatmap_app_time
        ON engagement_heatmap_cells (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_product_events_app_time
        ON product_events (app_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_product_events_app_type_time
        ON product_events (app_id, event_type, occurred_at DESC);
`);

try {
    db.exec(`ALTER TABLE apps ADD COLUMN health_url TEXT`);
    console.log('Added column health_url to apps table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN analytics_enabled INTEGER DEFAULT 1`);
    console.log('Added column analytics_enabled to apps table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN reporting_enabled INTEGER DEFAULT 1`);
    console.log('Added column reporting_enabled to apps table');
} catch (e) {
    // Column already exists
}

try {
    db.exec(`ALTER TABLE apps ADD COLUMN alerts_enabled INTEGER DEFAULT 1`);
    console.log('Added column alerts_enabled to apps table');
} catch (e) {
    // Column already exists
}

if (!db.pragma('table_info(apps)').some((column) => column.name === 'systemd_unit')) {
    db.exec('ALTER TABLE apps ADD COLUMN systemd_unit TEXT');
}

// When the current status began, so screens can say how long a service has been down.
if (!db.pragma('table_info(apps)').some((column) => column.name === 'status_changed_at')) {
    db.exec('ALTER TABLE apps ADD COLUMN status_changed_at DATETIME');
}

const sharedNginxLog = '/var/log/nginx/monitor_host_access.log';
const veeExcludedPaths = [
    '/text-to-pdf', '/pdf-studio', '/serve-monitor', '/pixel-dungeon', '/OnYourWay', '/onyourway',
    '/Manager_Site', '/manager_site', '/Miryam_Zelig', '/miryam_zelig', '/miryamzelig2',
    '/DfusReuven', '/dfusreuven', '/sos', '/LibiDiamonds2', '/libidiamonds2', '/maavar'
].join('|');

// Other lawebs.co.il applications own these path segments; keep them out of the
// LA webs portfolio. Each exclusion matches a whole path segment (`/cv` is not `/cv-manager`).
// Apply these internal route boundaries going forward. Preserve already stored
// observations and ingestion cursors until the normal retention window expires.
const operationalPaths = new Map([
    ['LA webs', ['/mila-tova-crm', '/easy-upload', '/life', '/kaid', '/shay', '/gameprototype']],
    ['Alenu', ['/alenu-crm']]
]);
const lawebsExcludedPaths = [
    '/seder', '/Koralevents', '/koralevents', '/Koralevents2', '/PinhasRatzon', '/pinhasratzon',
    '/alenu', '/alenu-crm', '/cv', '/cv-manager', '/desk', '/allsee', '/videos', '/rc',
    '/PizzaManager', '/pdf-studio', '/maavar', '/yomuledet', '/ball-coaster', '/bestpresent',
    ...operationalPaths.get('LA webs')
].join('|');

const productionApps = [
    { name: 'LA webs', url: 'https://lawebs.co.il/', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il', log_exclude: lawebsExcludedPaths, health_url: 'https://lawebs.co.il/', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'Pinhas Ratzon', url: 'https://pinhasratzon.co.il/', log_path: sharedNginxLog, log_host: 'pinhasratzon.co.il|www.pinhasratzon.co.il', health_url: 'https://pinhasratzon.co.il/', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'Pinhas Ratzon · טופס פניות', pm2_name: 'pinhas-ratzon-form', health_url: 'http://127.0.0.1:3108/health', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'Koral Events', url: 'https://lawebs.co.il/Koralevents', systemd_unit: 'koralevents2.service', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il', log_filter: '/Koralevents|/koralevents', health_url: 'http://127.0.0.1:3111/Koralevents', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'Koral Events 2', url: 'https://lawebs.co.il/Koralevents2', systemd_unit: 'koralevents.service', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il', log_filter: '/Koralevents2', health_url: 'http://127.0.0.1:3110/Koralevents2', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'Alenu', url: 'https://alenu.co.il/', log_path: sharedNginxLog, log_host: 'alenu.co.il|www.alenu.co.il', log_exclude: ['/desk', '/miluim*', ...operationalPaths.get('Alenu')].join('|'), health_url: 'https://alenu.co.il/', analytics_enabled: 1, reporting_enabled: 1 },
    // The reserve-duty pages (/miluim, /miluim-guide, ...) are measured as their own site since 2026-11-11.
    { name: 'Alenu Miluim', url: 'https://alenu.co.il/miluim', log_path: sharedNginxLog, log_host: 'alenu.co.il|www.alenu.co.il', log_filter: '/miluim*', health_url: 'https://alenu.co.il/miluim', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'Mila Tova CV', url: 'https://lawebs.co.il/cv/', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il', log_filter: '/cv', health_url: 'https://lawebs.co.il/cv/', analytics_enabled: 1, reporting_enabled: 1 },
    // Storefronts only; kitchen/admin/platform routes stay outside visitor analytics.
    { name: 'Pizza Manager', url: 'https://lawebs.co.il/PizzaManager/', systemd_unit: 'pizza-manager-platform.service', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il', log_filter: '/PizzaManager/p', health_url: 'http://127.0.0.1:4180/PizzaManager/p/oven-demo/', analytics_enabled: 1, reporting_enabled: 0 },
    { name: 'CV Manager', url: 'https://lawebs.co.il/cv-manager', systemd_unit: 'cv-manager.service', health_url: 'http://127.0.0.1:3139/cv-manager', analytics_enabled: 0, reporting_enabled: 0 },
    // These runtimes have no visitor log or client reporting. The former Maavar CRM remains retired.
    { name: 'עלינו · ניהול לקוחות', systemd_unit: 'alenu-crm.service', health_url: 'http://127.0.0.1:3180/alenu-crm/api/health', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'מילה טובה · ניהול לקוחות', systemd_unit: 'mila-tova-crm.service', health_url: 'http://127.0.0.1:3185/mila-tova-crm/api/health', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'Easy Upload', systemd_unit: 'easy-upload.service', health_url: 'http://127.0.0.1:3190/easy-upload/api/health', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'קצב · Life', systemd_unit: 'life.service', health_url: 'http://127.0.0.1:4186/', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'LA webs · Live', systemd_unit: 'lawebs-live.service', health_url: 'http://127.0.0.1:3195/live/api/health', analytics_enabled: 0, reporting_enabled: 0 },
    // The game (KAID until 2026-12-23): static files at /shay/ (the old /kaid/ serves the same), its co-op relay, and the play log (gameLog.js).
    { name: 'SHAY', url: 'https://lawebs.co.il/shay/', systemd_unit: 'kaid-coop.service', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il', log_filter: '/kaid|/shay', health_url: 'http://127.0.0.1:8794/kaid/api/coop/health', analytics_enabled: 1, reporting_enabled: 0 },
    { name: 'Desk', url: 'https://lawebs.co.il/desk/', systemd_unit: 'desk.service', health_url: 'http://127.0.0.1:3150/desk/', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'AllSee', url: 'https://lawebs.co.il/allsee/', systemd_unit: 'allsee.service', health_url: 'http://127.0.0.1:4310/allsee/', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'Video Library', url: 'https://lawebs.co.il/videos/', pm2_name: 'video-library-api', health_url: 'http://127.0.0.1:3192/videos/api/health', analytics_enabled: 0, reporting_enabled: 0 },
    // Static game at /ball-coaster/ with its own signal bridge; the API keeps published coasters (live since 2026-11-02).
    { name: 'Ball Coaster', url: 'https://lawebs.co.il/ball-coaster/', systemd_unit: 'ball-coaster-api.service', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il', log_filter: '/ball-coaster', health_url: 'http://127.0.0.1:4021/health', analytics_enabled: 1, reporting_enabled: 0 },
    // Birthday gift sites (builder, published sites and API), live since 2026-11-03.
    { name: 'יומולדת', url: 'https://lawebs.co.il/yomuledet/', systemd_unit: 'yomuledet.service', health_url: 'http://127.0.0.1:3170/yomuledet/api/health', analytics_enabled: 0, reporting_enabled: 0 },
    // Gift sites on its own domain (named gifts are <name>.bestpresent.co.il) and at lawebs.co.il/bestpresent.
    // Its privacy page promises no tracking tools: no tag and no visits on either address.
    { name: 'BestPresent English', url: 'https://bestpresent.gift/', systemd_unit: 'bestpresent-en.service', health_url: 'http://127.0.0.1:3172/en/api/health',
      log_path: sharedNginxLog, log_host: 'bestpresent.gift',
      log_filter: require('../ops/bestpresent-pages.json').map(page => '=' + page).join('|'),
      analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'BestPresent', url: 'https://bestpresent.co.il/', systemd_unit: 'bestpresent.service', health_url: 'http://127.0.0.1:3171/bestpresent/api/health', analytics_enabled: 0, reporting_enabled: 0 },
    // Desk's WhatsApp gateway; its connection state is checked separately in operational health.
    { name: 'Desk · וואטסאפ', systemd_unit: 'whatsapp-bot.service', health_url: 'http://127.0.0.1:3160/health', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'מסד נתונים PostgreSQL', systemd_unit: 'postgresql@16-main.service', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'Seder WhatsApp', pm2_name: 'seder-whatsapp', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'Seder Calendar', pm2_name: 'seder-calendar', analytics_enabled: 0, reporting_enabled: 0 },
    // The Vee application was retired on 2026-10-20; its static landing page remains.
    { name: 'Vee Landing', url: 'https://vee-app.co.il/', log_path: sharedNginxLog, log_host: 'vee-app.co.il|www.vee-app.co.il', log_exclude: veeExcludedPaths, health_url: 'https://vee-app.co.il/', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'אבטחת SSH', analytics_enabled: 0, reporting_enabled: 0 },
    // PDF Studio moved to lawebs.co.il on 2026-10-15; the old vee-app path redirects there.
    { name: 'PDF Studio', url: 'https://lawebs.co.il/pdf-studio/', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il|vee-app.co.il|www.vee-app.co.il', log_filter: '/pdf-studio', health_url: 'https://lawebs.co.il/pdf-studio/', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'SOS Landing', url: 'https://sosbaderech.co.il/', pm2_name: 'sos-landing-standalone', log_path: sharedNginxLog, log_host: 'sosbaderech.co.il|www.sosbaderech.co.il', health_url: 'http://127.0.0.1:3200/', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'תחזוקה לילית', log_path: '/var/log/server_cleanup_summary.log', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'Miryam Zelig', url: 'https://miryamzelig.co.il/', log_path: sharedNginxLog, log_host: 'miryamzelig.co.il|www.miryamzelig.co.il', health_url: 'https://miryamzelig.co.il/', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'Seder', url: 'https://lawebs.co.il/seder', pm2_name: 'seder-live', log_path: sharedNginxLog, log_host: 'lawebs.co.il|www.lawebs.co.il', log_filter: '/seder', health_url: 'http://127.0.0.1:3107/seder', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'Server Monitor', url: 'https://monitor.vee-app.co.il/', pm2_name: 'server-monitor', health_url: 'http://127.0.0.1:4010/serve-monitor/', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'Manager Site', url: 'https://vee-app.co.il/Manager_Site/', pm2_name: 'manager-site', health_url: 'http://127.0.0.1:3027/Manager_Site/', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'On Your Way', url: 'https://vee-app.co.il/OnYourWay', pm2_name: 'on-your-way-frontend', log_path: sharedNginxLog, log_host: 'vee-app.co.il|www.vee-app.co.il', log_filter: '/OnYourWay|/onyourway', health_url: 'http://127.0.0.1:3101/OnYourWay', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'On Your Way · שרת', pm2_name: 'on-your-way-backend', health_url: 'http://127.0.0.1:3004/health', analytics_enabled: 0, reporting_enabled: 0 },
    { name: 'Dfus Reuven', url: 'https://www.dfusreuven.co.il/', pm2_name: 'dfus-reuven-live', log_path: sharedNginxLog, log_host: 'dfusreuven.co.il|www.dfusreuven.co.il', health_url: 'http://127.0.0.1:3106/api/health', analytics_enabled: 1, reporting_enabled: 1 },
    { name: 'Miryam Zelig Preview', url: 'https://vee-app.co.il/Miryam_Zelig/', log_path: sharedNginxLog, log_host: 'vee-app.co.il|www.vee-app.co.il', log_filter: '/miryamzelig2|/Miryam_Zelig|/miryam_zelig', health_url: 'https://vee-app.co.il/miryamzelig2/', analytics_enabled: 1, reporting_enabled: 0 },
];

// Renames keep the record ID, history and client work of an existing app.
const renamedProductionApps = {
    'Maavar': 'Alenu CRM', 'Maavar Worker': 'Alenu CRM · עיבוד מסמכים', 'Alenu CRM Worker': 'Alenu CRM · עיבוד מסמכים', 'Vee Main App': 'Vee Landing',
    'Cleanup Summary': 'תחזוקה לילית', 'SSH Security': 'אבטחת SSH', 'PostgreSQL': 'מסד נתונים PostgreSQL',
    'Pinhas Ratzon Form': 'Pinhas Ratzon · טופס פניות', 'On Your Way API': 'On Your Way · שרת', 'KAID · משחק משותף': 'SHAY'
};
// Libi Diamonds (live and preview), the Dfus preview, the Vee application and its
// WhatsApp worker were removed from production on 2026-10-20 (archives in /root/retired-20261020).
const retiredProductionApps = ['Pixel Dungeon', 'PDF Generator', 'ToDoFast (inactive)', 'Toren Hazak',
    'Libi Diamonds', 'Libi Diamonds Preview', 'Dfus Reuven Preview', 'WhatsApp Worker',
    // Claude Remote now runs inside the monitor itself (`/serve-monitor/remote`).
    'Claude RC',
    // The old Next.js CRM stopped on 2026-10-30; Desk replaced it. Its data stays on disk and in backups.
    'Alenu CRM', 'Alenu CRM · עיבוד מסמכים'];

// A site that changes address keeps its history: stored paths lose the old prefix and the ownership
// fields move here, so the catalog sync below sees no configuration change and never resets ingestion.
const movedProductionSites = [{ name: 'Alenu', fromFilter: '/alenu' }];

// A section that becomes its own site takes its stored history with it (same rows, new app ID)
// before the parent's narrowed ownership would delete those paths. `prefix` matches like an exclusion:
// `/a*` is every path starting with `/a`, `/a` is that path segment. A child that was only an
// operational service until now becomes measured in the same step. `pagesOnly` leaves the parent the raw
// requests (a game loads hundreds of files a visit): rewriting them all would hold up the start by a minute.
const splitProductionSites = [
    { from: 'Alenu', to: 'Alenu Miluim', prefix: '/miluim*' },
    { from: 'LA webs', to: 'SHAY', prefix: '/kaid', pagesOnly: true }
];
// `/a` covers `/a` and `/a/...`; `/a*` covers every path starting with `/a`.
const prefixArgs = (prefix) => prefix.endsWith('*')
    ? [prefix.slice(0, -1), prefix.length - 1, prefix.slice(0, -1)]
    : [prefix, prefix.length + 1, prefix + '/'];

function renameProductionApps() {
    const rename = db.prepare('UPDATE apps SET name = ? WHERE name = ? AND NOT EXISTS (SELECT 1 FROM apps WHERE name = ?)');
    for (const [from, to] of Object.entries(renamedProductionApps)) {
        if (rename.run(to, from, to).changes) console.log(`Renamed production app monitor: ${from} -> ${to}`);
    }
}

function purgeRetiredProductionApps() {
    const findApps = db.prepare('SELECT id FROM apps WHERE name = ?');
    const deleteMetrics = db.prepare('DELETE FROM metrics WHERE app_id = ?');
    const deleteApp = db.prepare('DELETE FROM apps WHERE id = ?');

    db.transaction(() => {
        retiredProductionApps.forEach((name) => {
            const retiredApps = findApps.all(name);
            retiredApps.forEach(({ id }) => {
                deleteMetrics.run(id);
                deleteApp.run(id);
            });
            if (retiredApps.length) console.log(`Purged retired production app monitor: ${name}`);
        });
    }).immediate();
}

function splitPaths(value) {
    return (value || '').split('|').map((part) => part.trim().replace(/\/$/, '')).filter(Boolean);
}

function onlyAddedExclusions(existing, next) {
    const same = ['log_path', 'log_filter', 'log_host', 'analytics_enabled'].every((field) => (existing[field] ?? null) === (next[field] ?? null));
    const before = splitPaths(existing.log_exclude);
    const after = splitPaths(next.log_exclude);
    const added = after.filter((item) => !before.includes(item));
    return same && added.length && before.every((item) => after.includes(item)) ? added : null;
}

// A site that gains an address and keeps the ones it had: its history and its place in the log stay.
function onlyAddedPaths(existing, next) {
    const same = ['log_path', 'log_host', 'log_exclude', 'analytics_enabled'].every((field) => (existing[field] ?? null) === (next[field] ?? null));
    const before = splitPaths(existing.log_filter), after = splitPaths(next.log_filter);
    return same && before.length > 0 && after.length > before.length && before.every((item) => after.includes(item));
}

function syncProductionApps() {
    const fields = ['url', 'systemd_unit', 'pm2_name', 'log_path', 'health_port', 'health_path', 'log_filter', 'log_host', 'log_exclude', 'health_url', 'analytics_enabled', 'reporting_enabled', 'alerts_enabled'];
    const findApp = db.prepare('SELECT * FROM apps WHERE name = ? ORDER BY id ASC LIMIT 1');
    const insertApp = db.prepare(`INSERT INTO apps
        (name, url, systemd_unit, pm2_name, log_path, health_port, health_path, log_filter, log_host, log_exclude, health_url, analytics_enabled, reporting_enabled, alerts_enabled)
        VALUES (@name, @url, @systemd_unit, @pm2_name, @log_path, @health_port, @health_path, @log_filter, @log_host, @log_exclude, @health_url, @analytics_enabled, @reporting_enabled, @alerts_enabled)`);
    const updateApp = db.prepare(`UPDATE apps SET
        url = @url, systemd_unit = @systemd_unit, pm2_name = @pm2_name, log_path = @log_path, health_port = @health_port,
        health_path = @health_path, log_filter = @log_filter, log_host = @log_host,
        log_exclude = @log_exclude, health_url = @health_url,
        analytics_enabled = @analytics_enabled, reporting_enabled = @reporting_enabled,
        alerts_enabled = @alerts_enabled WHERE id = @id`);
    const clearEvents = db.prepare('DELETE FROM visitor_events WHERE app_id = ?');
    const clearState = db.prepare('DELETE FROM visitor_ingestion_state WHERE app_id = ?');
    // Server events plus every browser table that records the page path.
    const pathTables = ['visitor_events', 'browser_signals', 'growth_events', 'engagement_signals', 'engagement_zones', 'engagement_zone_views', 'engagement_heatmap_cells', 'product_events', 'web_vitals', 'js_errors'];
    const existingTables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    const deleteExcluded = pathTables.filter((table) => existingTables.has(table)).map((table) => db.prepare(`DELETE FROM ${table} WHERE app_id = ? AND (path = ? OR substr(path, 1, ?) = ?)`));
    // What those pages asked for, their trackers above all, is stored under its own path with the page as referrer.
    const referrers = db.prepare('SELECT DISTINCT referrer FROM visitor_events WHERE app_id = ? AND referrer IS NOT NULL').pluck();
    const forgetReferrers = db.prepare('UPDATE visitor_events SET referrer = NULL WHERE app_id = ? AND referrer IN (SELECT value FROM json_each(?))');
    // A notice about a page has it in its key: `page:<app>:<path>`, `404:<app>:<path>:<day>`.
    const notices = [['insight_notifications', 'key'], ['push_deliveries', 'notification_key']].filter(([table]) => existingTables.has(table)).map(([table, column]) => ({
        keys: db.prepare(`SELECT DISTINCT ${column} FROM ${table}`).pluck(),
        remove: db.prepare(`DELETE FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`)
    }));
    const noticePage = (key, id) => new RegExp(`^(?:page|404):${id}:(/.*?)(?::\\d{4}-\\d\\d-\\d\\d)?$`).exec(key)?.[1] ?? '';

    db.transaction(() => {
        productionApps.forEach((definition) => {
            const normalized = Object.fromEntries(fields.map((field) => [field,
                definition[field] ?? (['analytics_enabled', 'reporting_enabled', 'alerts_enabled'].includes(field) ? 1 : null)]));
            const existing = findApp.get(definition.name);
            if (!existing) {
                insertApp.run({ name: definition.name, ...normalized });
                console.log(`Created production app monitor: ${definition.name}`);
                return;
            }

            const visitorConfigChanged = ['log_path', 'log_filter', 'log_host', 'log_exclude', 'analytics_enabled']
                .some((field) => (existing[field] ?? null) !== (normalized[field] ?? null));
            const addedExclusions = onlyAddedExclusions(existing, normalized)
                ?.filter(prefix => !operationalPaths.get(definition.name)?.includes(prefix));
            if (addedExclusions?.length) {
                // Narrowing ownership removes only the newly excluded paths and keeps the rest of the history.
                const removed = addedExclusions.reduce((total, prefix) => total + deleteExcluded.reduce((sum, statement) => sum
                    + statement.run(existing.id, ...prefixArgs(prefix)).changes, 0), 0);
                const added = addedExclusions.join('|');
                const pages = referrers.all(existing.id).filter((referrer) => isPageOf(referrer, normalized.log_host, added));
                const forgotten = forgetReferrers.run(existing.id, JSON.stringify(pages)).changes;
                notices.forEach(({ keys, remove }) => remove.run(JSON.stringify(keys.all().filter((key) => matchesAny(noticePage(key, existing.id), added)))));
                console.log(`Removed ${removed} records and ${forgotten} referrers now owned by other apps: ${definition.name}`);
            } else if (visitorConfigChanged && !addedExclusions && !onlyAddedPaths(existing, normalized)) {
                clearEvents.run(existing.id);
                clearState.run(existing.id);
                console.log(`Reset visitor ingestion after configuration change: ${definition.name}`);
            }
            updateApp.run({ id: existing.id, ...normalized });
        });
    }).immediate();
}

function moveProductionSites() {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
        .filter((table) => table !== 'tracked_links' && /^[a-z_]+$/.test(table))
        .filter((table) => {
            const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((row) => row.name);
            return columns.includes('app_id') && columns.includes('path');
        });
    db.transaction(() => {
        movedProductionSites.forEach(({ name, fromFilter }) => {
            const existing = db.prepare('SELECT * FROM apps WHERE name = ?').get(name);
            const next = productionApps.find((app) => app.name === name);
            if (!existing || !next || existing.log_filter !== fromFilter) return;
            let moved = 0;
            tables.forEach((table) => {
                moved += db.prepare(`UPDATE OR IGNORE ${table} SET path = CASE WHEN path = ? THEN '/' ELSE substr(path, ?) END
                    WHERE app_id = ? AND (path = ? OR path LIKE ?)`).run(fromFilter, fromFilter.length + 1, existing.id, fromFilter, `${fromFilter}/%`).changes;
            });
            db.prepare('UPDATE apps SET url = ?, log_host = ?, log_filter = ?, log_exclude = ?, health_url = ? WHERE id = ?')
                .run(next.url, next.log_host, next.log_filter ?? null, next.log_exclude ?? null, next.health_url, existing.id);
            console.log(`Moved ${name} to ${next.url}, kept ${moved} stored records`);
        });
    }).immediate();
}

function splitOffProductionSites() {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
        .filter((table) => table !== 'tracked_links' && /^[a-z_]+$/.test(table))
        .filter((table) => {
            const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((row) => row.name);
            return columns.includes('app_id') && columns.includes('path');
        });
    db.transaction(() => {
        splitProductionSites.forEach(({ from, to, prefix, pagesOnly }) => {
            const parent = db.prepare('SELECT id FROM apps WHERE name = ?').get(from);
            const definition = productionApps.find((app) => app.name === to);
            const existing = db.prepare('SELECT id, analytics_enabled FROM apps WHERE name = ?').get(to);
            if (!parent || !definition || existing?.analytics_enabled) return;
            const ownership = [definition.url, definition.log_path, definition.log_filter, definition.log_host,
                definition.health_url, definition.analytics_enabled ?? 1, definition.reporting_enabled ?? 1];
            if (existing) db.prepare(`UPDATE apps SET url = ?, log_path = ?, log_filter = ?, log_host = ?, health_url = ?, analytics_enabled = ?, reporting_enabled = ? WHERE id = ?`)
                .run(...ownership, existing.id);
            const child = existing?.id ?? db.prepare(`INSERT INTO apps (url, log_path, log_filter, log_host, health_url, analytics_enabled, reporting_enabled, name)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...ownership, to).lastInsertRowid;
            let moved = 0;
            tables.forEach((table) => {
                const pages = pagesOnly && table === 'visitor_events' ? 'AND is_bot = 0 AND is_page_view = 1' : '';
                moved += db.prepare(`UPDATE OR IGNORE ${table} SET app_id = ? WHERE app_id = ? ${pages} AND (path = ? OR substr(path, 1, ?) = ?)`)
                    .run(child, parent.id, ...prefixArgs(prefix)).changes;
            });
            console.log(`Split ${to} from ${from}, moved ${moved} stored records`);
        });
    }).immediate();
}

renameProductionApps();
purgeRetiredProductionApps();
moveProductionSites();
splitOffProductionSites();
syncProductionApps();
require('./growthSchema').initializeGrowth(db);
require('./observability').initializeObservability(db);
require('./externalChecks').initializeExternalChecks(db);
require('./capacity').initializeCapacity(db);
require('./jsErrors').initializeJsErrors(db);
require('./internalNetworks').initializeInternalNetworks(db);
require('./gameSchema').initializeGameLog(db);

module.exports = db;
