const fs = require('fs');
const path = require('path');
const db = require('./database');
const {
    CLASSIFICATION_RULESET_VERSION,
    getAgentType,
    getBotClassification,
    isAssetPath,
    isPageOf,
    isPageView,
    isTargetAppLine,
    parseAccessLogTimestamp,
    parseNginxAccessLine
} = require('./logParser');

const INGEST_INTERVAL_MS = 30 * 1000;
const RETENTION_DAYS = 90;
const BACKFILL_DAYS = 30;
const BACKFILL_BYTES = 64 * 1024 * 1024;
const GEOIP_DB_PATH = process.env.GEOIP_DB_PATH || '/usr/share/GeoIP/GeoLite2-City.mmdb';

let geoReader = null;
let geoCheckedAt = 0, geoMtime = 0;
let ingestTimer = null;

try {
    if (fs.existsSync(GEOIP_DB_PATH)) {
        const maxmind = require('maxmind');
        const { mtimeMs } = fs.statSync(GEOIP_DB_PATH);
        geoReader = new maxmind.Reader(fs.readFileSync(GEOIP_DB_PATH));
        geoMtime = mtimeMs;
        geoCheckedAt = Date.now();
    }
} catch (error) {
    console.warn(`GeoIP disabled: ${error.message}`);
}

const insertEvent = db.prepare(`
    INSERT OR IGNORE INTO visitor_events (
        app_id, source_file_id, source_offset, occurred_at, ip, method, path,
        status, referrer, host, user_agent, device_type, is_bot, bot_reason,
        bot_classification, bot_confidence, is_page_view, country_code, region, city
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const upsertState = db.prepare(`
    INSERT INTO visitor_ingestion_state (
        app_id, log_path, source_file_id, byte_offset, partial_line,
        last_ingested_at, backfill_complete
    ) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)
    ON CONFLICT(app_id) DO UPDATE SET
        log_path = excluded.log_path,
        source_file_id = excluded.source_file_id,
        byte_offset = excluded.byte_offset,
        partial_line = excluded.partial_line,
        last_ingested_at = CURRENT_TIMESTAMP,
        backfill_complete = excluded.backfill_complete
`);

function getFileId(stat) {
    return `${stat.dev || 0}:${stat.ino || 0}`;
}

function enrichLocation(ip) {
    if (Date.now()-geoCheckedAt > 3600000) {
        geoCheckedAt=Date.now();
        try {
            const mtime=fs.statSync(GEOIP_DB_PATH).mtimeMs;
            if(mtime!==geoMtime){geoReader=new (require('maxmind').Reader)(fs.readFileSync(GEOIP_DB_PATH));geoMtime=mtime;}
        } catch { /* retain the last working local database */ }
    }
    if (!geoReader) return { countryCode: null, region: null, city: null };
    try {
        const result = geoReader.get(ip);
        return {
            countryCode: result?.country?.iso_code || null,
            region: result?.subdivisions?.[0]?.names?.he || result?.subdivisions?.[0]?.names?.en || null,
            city: result?.city?.names?.he || result?.city?.names?.en || null
        };
    } catch {
        return { countryCode: null, region: null, city: null };
    }
}

function externalOrigin(referrer) {
    try {
        const url = new URL(referrer);
        if (['http:', 'https:'].includes(url.protocol) && !/(^|\.)bestpresent\.gift\.?$/i.test(url.hostname)) return url.origin;
    } catch { /* absent or malformed */ }
    return null;
}

function ingestLine(app, line, sourceFileId, sourceOffset) {
    const entry = parseNginxAccessLine(line);
    if (!entry?.ip) return 0;
    if (!isTargetAppLine(line, app.name, app.log_filter, app.log_host, app.log_exclude, entry)) return 0;
    const timestamp = parseAccessLogTimestamp(entry.timestamp);
    if (!timestamp) return 0;

    let bot = getBotClassification(entry, line);
    // The owner's own network is internal browsing: kept for diagnostics, never a candidate.
    if (bot.classification === 'candidate' && require('./internalNetworks').isInternalAddress(db, entry.ip)) {
        bot = { classification: 'internal', confidence: 100, reason: 'internal network' };
    }
    const location = enrichLocation(entry.ip);
    // What a page asks for names that page, and an excluded one is not ours to name: a tab of it that was opened
    // before its tag was removed goes on posting.
    const unnamed = entry.referrer === '-' || (isAssetPath(entry.path) && isPageOf(entry.referrer, app.log_host, app.log_exclude));
    return insertEvent.run(
        app.id,
        sourceFileId,
        sourceOffset,
        new Date(timestamp).toISOString(),
        entry.ip,
        entry.method,
        entry.path,
        entry.status,
        unnamed ? null : app.log_host === 'bestpresent.gift' ? externalOrigin(entry.referrer) : entry.referrer,
        entry.host,
        entry.userAgent,
        getAgentType(entry, line),
        bot.classification === 'candidate' ? 0 : 1,
        bot.reason,
        bot.classification,
        bot.confidence,
        isPageView(entry) ? 1 : 0,
        location.countryCode,
        location.region,
        location.city
    ).changes;
}

function ingestBuffer(app, buffer, sourceFileId, startOffset, initialPartial = '') {
    const content = initialPartial + buffer.toString('utf8');
    const lines = content.split('\n');
    const partialLine = lines.pop() || '';
    let offset = startOffset - Buffer.byteLength(initialPartial, 'utf8');
    let inserted = 0;

    const transaction = db.transaction(() => {
        lines.forEach((rawLine) => {
            const line = rawLine.replace(/\r$/, '');
            inserted += ingestLine(app, line, sourceFileId, offset);
            offset += Buffer.byteLength(rawLine, 'utf8') + 1;
        });
    });
    transaction();

    return { inserted, partialLine };
}

function ingestFileRange(app, filePath, sourceFileId, start, partial = '') {
    const stat = fs.statSync(filePath);
    if (stat.size <= start) return { inserted: 0, partialLine: partial, size: stat.size };
    const length = stat.size - start;
    const fd = fs.openSync(filePath, 'r');
    try {
        const buffer = Buffer.alloc(length);
        fs.readSync(fd, buffer, 0, length, start);
        return { ...ingestBuffer(app, buffer, sourceFileId, start, partial), size: stat.size };
    } finally {
        fs.closeSync(fd);
    }
}

function findRotatedFile(logPath, sourceFileId) {
    const directory = path.dirname(logPath);
    const basename = path.basename(logPath);
    try {
        return fs.readdirSync(directory)
            .filter((name) => name === basename || name.startsWith(`${basename}.`))
            .map((name) => path.join(directory, name))
            .find((candidate) => {
                try { return fs.statSync(candidate).isFile() && getFileId(fs.statSync(candidate)) === sourceFileId; }
                catch { return false; }
            }) || null;
    } catch {
        return null;
    }
}

function initialBackfill(app, stat) {
    // English monitoring starts at activation, even if shared access logs predate it.
    if (app.log_host === 'bestpresent.gift') {
        upsertState.run(app.id, app.log_path, getFileId(stat), stat.size, '', 1);
        return 0;
    }
    const bytesToRead = Math.min(stat.size, BACKFILL_BYTES);
    const start = stat.size - bytesToRead;
    const fd = fs.openSync(app.log_path, 'r');
    try {
        const buffer = Buffer.alloc(bytesToRead);
        fs.readSync(fd, buffer, 0, bytesToRead, start);
        let safeBuffer = buffer;
        let safeStart = start;
        if (start > 0) {
            const newline = buffer.indexOf(10);
            if (newline >= 0) {
                safeBuffer = buffer.subarray(newline + 1);
                safeStart += newline + 1;
            }
        }

        const cutoff = Date.now() - BACKFILL_DAYS * 24 * 60 * 60 * 1000;
        const content = safeBuffer.toString('utf8');
        const lines = content.split('\n');
        const partial = lines.pop() || '';
        let offset = safeStart;
        let inserted = 0;
        const transaction = db.transaction(() => {
            lines.forEach((rawLine) => {
                const line = rawLine.replace(/\r$/, '');
                const parsed = parseNginxAccessLine(line);
                if (parsed && parseAccessLogTimestamp(parsed.timestamp) >= cutoff) {
                    inserted += ingestLine(app, line, getFileId(stat), offset);
                }
                offset += Buffer.byteLength(rawLine, 'utf8') + 1;
            });
        });
        transaction();
        upsertState.run(app.id, app.log_path, getFileId(stat), stat.size, partial, 1);
        return inserted;
    } finally {
        fs.closeSync(fd);
    }
}

function ingestApp(app) {
    if (!app.log_path || !fs.existsSync(app.log_path)) return 0;
    const stat = fs.statSync(app.log_path);
    const sourceFileId = getFileId(stat);
    const state = db.prepare('SELECT * FROM visitor_ingestion_state WHERE app_id = ?').get(app.id);

    if (!state?.backfill_complete) return initialBackfill(app, stat);

    let start = Number(state.byte_offset) || 0;
    let partial = state.partial_line || '';
    let inserted = 0;
    if (state.source_file_id !== sourceFileId) {
        const rotatedFile = findRotatedFile(app.log_path, state.source_file_id);
        if (rotatedFile) {
            const rotatedResult = ingestFileRange(app, rotatedFile, state.source_file_id, start, partial);
            inserted += rotatedResult.inserted;
        }
        start = 0;
        partial = '';
    } else if (stat.size < start) {
        start = 0;
        partial = '';
    }
    if (stat.size <= start) {
        upsertState.run(app.id, app.log_path, sourceFileId, stat.size, partial, 1);
        return inserted;
    }
    const result = ingestFileRange(app, app.log_path, sourceFileId, start, partial);
    upsertState.run(app.id, app.log_path, sourceFileId, result.size, result.partialLine, 1);
    return inserted + result.inserted;
}

function purgeExpiredEvents() {
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const events = db.prepare('DELETE FROM visitor_events WHERE occurred_at < ?').run(cutoff).changes;
    db.prepare('DELETE FROM browser_signals WHERE occurred_at < ?').run(cutoff);
    db.prepare('DELETE FROM browser_interactions WHERE occurred_at < ?').run(cutoff);
    db.prepare('DELETE FROM engagement_signals WHERE occurred_at < ?').run(cutoff);
    db.prepare('DELETE FROM engagement_zones WHERE occurred_at < ?').run(cutoff);
    db.prepare('DELETE FROM engagement_zone_views WHERE occurred_at < ?').run(cutoff);
    db.prepare('DELETE FROM engagement_heatmap_cells WHERE occurred_at < ?').run(cutoff);
    db.prepare('DELETE FROM product_events WHERE occurred_at < ?').run(cutoff);
    return events;
}

function refreshStoredEventClassifications() {
    const metadataKey = 'visitor_classification_ruleset';
    const current = db.prepare('SELECT value FROM monitor_metadata WHERE key = ?').get(metadataKey);
    if (current?.value === CLASSIFICATION_RULESET_VERSION) return { scanned: 0, updated: 0 };

    // Only asset extensions changed in this revision. Preserve every bot decision
    // and avoid loading the whole request ledger into memory at server startup.
    if (current?.value === '2026-11-11.1' && CLASSIFICATION_RULESET_VERSION === '2026-12-24.1') {
        const pages = db.prepare('SELECT id, path FROM visitor_events WHERE id > ? AND is_page_view = 1 ORDER BY id LIMIT 2000');
        const demote = db.prepare('UPDATE visitor_events SET is_page_view = 0 WHERE id = ?');
        let scanned = 0, updated = 0, cursor = 0;
        const apply = db.transaction((batch) => {
            for (const row of batch) {
                if (isAssetPath(row.path)) updated += demote.run(row.id).changes;
            }
        });
        for (;;) {
            const batch = pages.all(cursor);
            if (!batch.length) break;
            apply(batch);
            scanned += batch.length;
            cursor = batch[batch.length - 1].id;
        }
        db.prepare('UPDATE monitor_metadata SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ?')
            .run(CLASSIFICATION_RULESET_VERSION, metadataKey);
        return { scanned, updated };
    }

    const rows = db.prepare(`
        SELECT id, ip, method, path, status, user_agent, is_bot, bot_reason,
               bot_classification, bot_confidence, is_page_view
        FROM visitor_events
    `).all();
    const update = db.prepare(`
        UPDATE visitor_events
        SET is_bot = ?, bot_reason = ?, bot_classification = ?, bot_confidence = ?, is_page_view = ?
        WHERE id = ?
    `);
    let updated = 0;
    const transaction = db.transaction(() => {
        rows.forEach((row) => {
            const entry = {
                method: row.method,
                path: row.path,
                status: row.status,
                userAgent: row.user_agent,
                ip: row.ip
            };
            let bot = getBotClassification(entry, row.path || '');
            if (bot.classification === 'candidate' && Number(row.is_bot) === 1) {
                bot = {
                    classification: ['likely_bot', 'internal'].includes(row.bot_classification) ? row.bot_classification : 'bot',
                    confidence: Number(row.bot_confidence) || 100,
                    reason: row.bot_reason || 'previous bot classification'
                };
            }
            const isBot = bot.classification !== 'candidate';
            const pageView = isPageView(entry) ? 1 : 0;
            if (
                Number(row.is_bot) !== Number(isBot) ||
                row.bot_reason !== bot.reason ||
                row.bot_classification !== bot.classification ||
                Number(row.bot_confidence) !== bot.confidence ||
                Number(row.is_page_view) !== pageView
            ) {
                update.run(isBot ? 1 : 0, bot.reason, bot.classification, bot.confidence, pageView, row.id);
                updated++;
            }
        });
        db.prepare(`
            INSERT INTO monitor_metadata (key, value, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `).run(metadataKey, CLASSIFICATION_RULESET_VERSION);
    });
    transaction();
    return { scanned: rows.length, updated };
}


// Complete only the history before the earliest already stored request. This
// avoids counting requests twice when a former live log has since been gzipped.
function backfillArchivedLogs(app) {
    if (app.log_host === 'bestpresent.gift') return 0;
    const crypto = require('crypto');
    const zlib = require('zlib');
    const signature = crypto.createHash('sha256').update(JSON.stringify([app.log_path, app.log_host, app.log_filter, app.log_exclude])).digest('hex').slice(0, 16);
    const key = `archive-backfill-v1:${app.id}:${signature}`;
    if (db.prepare('SELECT value FROM monitor_metadata WHERE key = ?').get(key)) return 0;
    const earliest = db.prepare('SELECT MIN(occurred_at) AS first FROM visitor_events WHERE app_id = ?').get(app.id)?.first;
    const upper = earliest ? Date.parse(earliest) : Date.now();
    const cutoff = Date.now() - BACKFILL_DAYS * 86400000;
    // A changed exclusion also changes the archive key. No timestamp can be
    // both newer than the cutoff and older than an already complete window.
    const finish = (inserted, skipped) => {
        db.prepare('INSERT OR REPLACE INTO monitor_metadata (key, value) VALUES (?, ?)').run(key,
            JSON.stringify({ completed: new Date().toISOString(), inserted, skipped }));
        return inserted;
    };
    if (upper <= cutoff) return finish(0, 0);
    const directory = path.dirname(app.log_path);
    const basename = path.basename(app.log_path);
    const files = fs.readdirSync(directory).filter((name) => name.startsWith(basename + '.') && /^\d+(?:\.gz)?$/.test(name.slice(basename.length + 1)))
        .sort((a, b) => Number(a.slice(basename.length + 1).split('.')[0]) - Number(b.slice(basename.length + 1).split('.')[0]));
    let remaining = BACKFILL_BYTES;
    let inserted = 0;
    let skipped = 0;
    for (const name of files.slice(0, 30)) {
        const target = path.join(directory, name);
        const stat = fs.lstatSync(target);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > remaining || remaining <= 0) { skipped++; continue; }
        let buffer;
        try {
            const raw = fs.readFileSync(target);
            buffer = name.endsWith('.gz') ? zlib.gunzipSync(raw, { maxOutputLength: remaining }) : raw;
        } catch (error) {
            if (error.code === 'ERR_BUFFER_TOO_LARGE') { skipped++; continue; }
            throw error;
        }
        remaining -= buffer.length;
        const source = 'archive:' + crypto.createHash('sha256').update(buffer).digest('hex');
        let offset = 0;
        db.transaction(() => {
            for (const rawLine of buffer.toString('utf8').split('\n')) {
                const line = rawLine.replace(/\r$/, '');
                const entry = parseNginxAccessLine(line);
                const timestamp = entry ? parseAccessLogTimestamp(entry.timestamp) : 0;
                if (timestamp >= cutoff && timestamp < upper) inserted += ingestLine(app, line, source, offset);
                offset += Buffer.byteLength(rawLine, 'utf8') + 1;
            }
        })();
    }
    return finish(inserted, skipped);
}

function runVisitorIngestion() {
    const apps = db.prepare("SELECT * FROM apps WHERE analytics_enabled = 1 AND log_path IS NOT NULL AND log_path != ''").all();
    let inserted = 0;
    apps.forEach((app) => {
        try {
            try {
                inserted += backfillArchivedLogs(app);
            } catch (error) {
                // A damaged historical archive must never stop current traffic.
                console.warn(`Visitor archive backfill failed for ${app.name}:`, error.message);
            }
            inserted += ingestApp(app);
        } catch (error) {
            console.error(`Visitor ingestion failed for ${app.name}:`, error.message);
        }
    });
    purgeExpiredEvents();
    return inserted;
}

function startVisitorIngestion() {
    if (ingestTimer) return;
    const refreshed = refreshStoredEventClassifications();
    if (refreshed.scanned) {
        console.log(`Visitor classification refreshed: ${refreshed.updated}/${refreshed.scanned} events updated.`);
    }
    setTimeout(runVisitorIngestion, 1500);
    ingestTimer = setInterval(runVisitorIngestion, INGEST_INTERVAL_MS);
}

module.exports = {
    locationAvailable: () => Boolean(geoReader),
    getLocation: enrichLocation,
    backfillArchivedLogs,
    BACKFILL_BYTES,
    BACKFILL_DAYS,
    RETENTION_DAYS,
    ingestApp,
    ingestBuffer,
    ingestFileRange,
    purgeExpiredEvents,
    refreshStoredEventClassifications,
    runVisitorIngestion,
    startVisitorIngestion
};
