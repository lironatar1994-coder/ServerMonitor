const Database = require('better-sqlite3');

// The site's counters are per Israeli calendar day. Never join them to visitor IDs.
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year:'numeric', month:'2-digit', day:'2-digit' });
const launch = Date.parse('2026-12-17T00:00:00+02:00');

function progress(db, range) {
    const from = Math.max(launch, Date.parse(range.from));
    const to = Date.parse(range.to);
    if (to <= from) return { beforeLaunch: true };
    const first = day.format(from), last = day.format(to - 1);
    const stages = Object.fromEntries(db.prepare(`
        SELECT step, SUM(n) AS total FROM counts WHERE day BETWEEN ? AND ?
          AND step IN ('begun','pick','editor','signup','published','opened','answered') GROUP BY step
        UNION ALL
        SELECT step, SUM(n) AS total FROM steps WHERE day BETWEEN ? AND ?
          AND step IN ('who','name','feel','sites','preview','photos','made') GROUP BY step
    `).all(first,last,first,last).map(row => [row.step,row.total]));
    // Current state of retained gifts created in the exact selected window.
    const gifts = db.prepare(`SELECT COUNT(*) AS created, COUNT(CASE WHEN rev > 1 THEN 1 END) AS saved,
        COUNT(published_at) AS published, COUNT(first_opened_at) AS opened
        FROM gifts WHERE created_at >= ? AND created_at < ?`).get(from,to);
    return { first, last, stages, gifts };
}

function readProgress(range) {
    let db;
    try {
        db = new Database('/var/lib/bestpresent-en/bestpresent.db', { readonly:true, fileMustExist:true, timeout:200 });
        return db.transaction(() => progress(db, range))();
    } catch {
        return null;
    } finally {
        db?.close();
    }
}

module.exports = { progress, readProgress };
