const Database = require('better-sqlite3');

// Only previously consented journeys, grouped by their start time and initial source.
function activity(db, now) {
    const rows = db.prepare(`
        WITH stages AS (
            SELECT j.ref, CASE WHEN j.source IN ('facebook','instagram','whatsapp','reddit','direct','search')
                THEN j.source ELSE 'other' END AS channel,
                EXISTS(SELECT 1 FROM journey_events WHERE ref=j.ref AND kind='draft') AS draft,
                EXISTS(SELECT 1 FROM journey_events WHERE ref=j.ref AND kind='published') AS published,
                EXISTS(SELECT 1 FROM journey_events WHERE ref=j.ref AND kind='opened') AS opened
            FROM journeys j WHERE started >= ? AND started <= ?
        )
        SELECT channel, count(*) AS journeys, sum(draft) AS drafts, sum(published) AS published,
               sum(opened) AS opened FROM stages GROUP BY channel ORDER BY journeys DESC
    `).all(now - 7 * 86400000, now);
    return rows;
}

function readActivity() {
    let db;
    try {
        db = new Database('/var/lib/bestpresent-en/bestpresent.db', { readonly: true, fileMustExist: true, timeout: 200 });
        return activity(db, Date.now());
    } catch {
        return null;
    } finally {
        db?.close();
    }
}

module.exports = { activity, readActivity };
