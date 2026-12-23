// SHAY's play log: who played (an anonymous id kept in that browser), each try, and every wave in it.
// The game posts a whole snapshot of the current try through its signal bridge; a later one replaces it.
const db = require('./database');
const { findSignalApp, getAutomationHint, getSignalKey, normalizeIp, validateSignalBody } = require('./browserSignals');
const { getAgentType } = require('./logParser');
const { getLocation } = require('./visitorAnalytics');
const crypto = require('crypto');

const GAME = 'SHAY';
const MODES = ['expedition', 'patrol', 'story', 'training', 'prologue'];
const OUTCOMES = ['playing', 'left', 'died', 'won'];
const WAVE_RESULTS = ['playing', 'cleared', 'died'];
const RETENTION_DAYS = 400;
const LIVE_MS = 150000; // The game reports at least every 45 seconds of play.
const DAY = 86400000;
const MAX_RUNS_A_DAY = 300, MAX_NEW_PLAYERS_A_DAY = 2000;
const RUN_PAGE = 25, PLAYER_LIMIT = 200;

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const whole = (value, max) => Math.min(max, Math.max(0, Math.round(Number(value) || 0)));
const word = (value) => (/^[A-Za-z0-9-]{1,32}$/.test(String(value ?? '')) ? String(value) : '');
const title = (value) => String(value ?? '').replace(/[^\p{L}\p{N} '’.,!?:-]/gu, '').trim().slice(0, 48);

function cleanRecords(value) {
    const records = {};
    for (const [map, row] of Object.entries(value && typeof value === 'object' ? value : {}).slice(0, 16)) {
        const wave = whole(row?.wave, 9999), score = whole(row?.score, 1e9);
        if (word(map) && (wave || score)) records[map] = { wave, score };
    }
    return records;
}

function cleanRun(body) {
    const run = body?.run;
    if (!/^[A-Za-z0-9_-]{16,96}$/.test(String(run?.id || '')) || !MODES.includes(run.mode) || !OUTCOMES.includes(run.outcome) || !word(run.map)) {
        throw fail('Invalid game run');
    }
    const waves = [];
    for (const row of Array.isArray(body.waves) ? body.waves.slice(0, 60) : []) {
        const wave = whole(row?.n, 9999);
        if (!wave || !WAVE_RESULTS.includes(row.result)) continue;
        waves.push({ wave, name: title(row.name), seconds: whole(row.seconds, 86400), hits: whole(row.hits, 99999),
            grade: /^[SABC]$/.test(row.grade) ? row.grade : '', result: row.result });
    }
    return {
        id: run.id, seq: whole(run.seq, 1e6), mode: run.mode, map: word(run.map), hero: word(run.hero), coop: word(run.coop),
        attempt: Math.max(1, whole(run.attempt, 9999)), wave: whole(run.wave, 9999), cleared: whole(run.cleared, 9999),
        score: whole(run.score, 1e9), kills: whole(run.kills, 1e6), hits: whole(run.hits, 1e6), seconds: whole(run.seconds, DAY / 1000),
        outcome: run.outcome, killer: word(run.killer), input: word(run.input), build: /^[\d.]{1,16}$/.test(run.build) ? run.build : '',
        // Ages, never the device's clock. A try kept while offline can be up to two weeks old.
        age: whole(run.age, 14 * 86400), idle: whole(run.idle, 14 * 86400), waves
    };
}

function recordGameSignal({ body, ip, userAgent, siteUrl }) {
    const key = getSignalKey();
    if (!key) throw fail('Browser signal integration is not configured', 503);
    const address = normalizeIp(ip);
    if (!address) throw fail('Invalid visitor address');
    const signal = validateSignalBody(body);
    const app = findSignalApp(siteUrl);
    if (app?.name !== GAME) throw fail('Game signal site is not configured', 503); // (the game keeps the try and sends it again)
    const run = cleanRun(body);
    const hint = getAutomationHint({ body, ip: address, userAgent, path: signal.path, appId: app.id });
    // Scripted browsers leave nothing, on the owner's network too: that is where the game is tested from.
    // A hosting network (2) is a VPN here: a robot does not play for minutes.
    if (hint === 1 || body.webdriver === true) return { accepted: false, automated: true, duplicate: true };
    const now = Date.now(), iso = (ms) => new Date(ms).toISOString();
    const updated = iso(now - Math.min(run.idle, run.age) * 1000);
    const hash = crypto.createHmac('sha256', key).update(`${app.id}:player:${signal.visitorId}`).digest('hex');

    return db.transaction(() => {
        let player = db.prepare('SELECT id, records FROM game_players WHERE app_id = ? AND player_hash = ?').get(app.id, hash);
        const stored = db.prepare('SELECT id, player_id, seq FROM game_runs WHERE app_id = ? AND run_id = ?').get(app.id, run.id);
        if (stored && (stored.player_id !== player?.id || stored.seq >= run.seq)) return { accepted: true, duplicate: true };
        const since = iso(now - DAY);
        if (!player && db.prepare('SELECT COUNT(*) AS n FROM game_players WHERE app_id = ? AND first_seen >= ?').get(app.id, since).n >= MAX_NEW_PLAYERS_A_DAY) throw fail('Too many new players', 429);
        if (player && !stored && db.prepare('SELECT COUNT(*) AS n FROM game_runs WHERE player_id = ? AND started_at >= ?').get(player.id, since).n >= MAX_RUNS_A_DAY) throw fail('Too many runs', 429);

        const place = getLocation(address);
        const device = getAgentType({ userAgent: String(userAgent || '') });
        const records = cleanRecords(body.records);
        if (!player) {
            const number = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM game_players WHERE app_id = ?').get(app.id).n;
            const id = db.prepare(`INSERT INTO game_players (app_id, player_hash, number, first_seen, last_seen, device, country, city, records)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(app.id, hash, number, iso(now - run.age * 1000), updated, device,
                place.countryCode, place.city || place.region, JSON.stringify(records)).lastInsertRowid;
            player = { id: Number(id) };
        } else {
            const before = JSON.parse(player.records || '{}');
            for (const [map, row] of Object.entries(records)) {
                before[map] = { wave: Math.max(row.wave, before[map]?.wave || 0), score: Math.max(row.score, before[map]?.score || 0) };
            }
            db.prepare(`UPDATE game_players SET last_seen = MAX(last_seen, ?), device = ?, country = COALESCE(?, country), city = COALESCE(?, city), records = ? WHERE id = ?`)
                .run(updated, device, place.countryCode, place.city || place.region, JSON.stringify(before), player.id);
        }

        const values = { app: app.id, player: player.id, run: run.id, started: iso(now - run.age * 1000), updated, own: hint === 3 ? 1 : 0, ...run };
        delete values.waves; delete values.id; delete values.age; delete values.idle;
        const row = db.prepare(`INSERT INTO game_runs (app_id, player_id, run_id, seq, started_at, updated_at, mode, map, hero, coop, attempt,
                wave, cleared, score, kills, hits, seconds, outcome, killer, input, build, own)
            VALUES (@app, @player, @run, @seq, @started, @updated, @mode, @map, @hero, @coop, @attempt,
                @wave, @cleared, @score, @kills, @hits, @seconds, @outcome, @killer, @input, @build, @own)
            ON CONFLICT(app_id, run_id) DO UPDATE SET seq = excluded.seq, updated_at = excluded.updated_at, hero = excluded.hero, coop = excluded.coop,
                wave = excluded.wave, cleared = excluded.cleared, score = excluded.score, kills = excluded.kills, hits = excluded.hits,
                seconds = excluded.seconds, outcome = excluded.outcome, killer = excluded.killer, input = excluded.input
            RETURNING id`).get(values);
        const wave = db.prepare(`INSERT INTO game_waves (run, wave, name, seconds, hits, grade, result) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(run, wave) DO UPDATE SET name = excluded.name, seconds = excluded.seconds, hits = excluded.hits, grade = excluded.grade, result = excluded.result`);
        for (const item of run.waves) wave.run(row.id, item.wave, item.name, item.seconds, item.hits, item.grade, item.result);
        return { accepted: true, duplicate: Boolean(stored) };
    }).immediate();
}

// ---------- reading ----------
const STATUS = `CASE WHEN r.outcome = 'playing' AND r.updated_at >= @live THEN 'live' WHEN r.outcome = 'playing' THEN 'left' ELSE r.outcome END`;
const RUN_FIELDS = `r.id, r.player_id, p.number, p.name, (r.own = 1 OR p.mine = 1) AS own, r.started_at, r.updated_at, r.mode, r.map, r.hero, r.coop, r.attempt,
    r.wave, r.cleared, r.score, r.kills, r.hits, r.seconds, r.killer, r.input, r.build, ${STATUS} AS status`;

function scope(app, range, query = {}) {
    const mode = MODES.includes(query.mode) ? query.mode : '';
    const own = query.own === '1';
    return {
        where: `r.app_id = @app AND r.started_at >= @from AND r.started_at < @to ${own ? '' : 'AND r.own = 0 AND p.mine = 0'} ${mode ? 'AND r.mode = @mode' : ''}`,
        params: { app: app.id, from: range.from, to: range.to, live: new Date(Date.now() - LIVE_MS).toISOString(), ...(mode ? { mode } : {}) }
    };
}
const FROM = 'FROM game_runs r JOIN game_players p ON p.id = r.player_id';

// better-sqlite3 refuses named values a statement does not use.
const pick = (sql, params) => Object.fromEntries(Object.entries(params).filter(([name]) => new RegExp(`@${name}\\b`).test(sql)));
const all = (sql, params) => db.prepare(sql).all(pick(sql, params));
const one = (sql, params) => db.prepare(sql).get(pick(sql, params));

const totals = ({ where, params }) => one(`SELECT COUNT(DISTINCT r.player_id) AS players, COUNT(*) AS runs, COALESCE(SUM(r.seconds), 0) AS seconds,
    COALESCE(MAX(r.wave), 0) AS best_wave, COUNT(*) FILTER (WHERE r.attempt > 1) AS retries, COUNT(*) FILTER (WHERE r.wave > 0) AS fights,
    COUNT(*) FILTER (WHERE r.outcome = 'died') AS died, COUNT(*) FILTER (WHERE r.outcome = 'won') AS won,
    COUNT(DISTINCT CASE WHEN p.first_seen >= @from THEN p.id END) AS new_players ${FROM} WHERE ${where}`, params);

function withWaves(runs) {
    const waves = db.prepare('SELECT wave, name, seconds, hits, grade, result FROM game_waves WHERE run = ? ORDER BY wave');
    return runs.map((run) => ({ ...run, own: Boolean(run.own), waves: waves.all(run.id) }));
}

function gameReport(app, range, query) {
    const picked = scope(app, range, query);
    const length = Date.parse(range.to) - Date.parse(range.from);
    const before = scope(app, { from: new Date(Date.parse(range.from) - length).toISOString(), to: range.from }, query);
    const everything = scope(app, range, { ...query, own: '1' });
    const ranked = (column) => all(`SELECT r.${column} AS label, COUNT(*) AS requests ${FROM} WHERE ${picked.where} AND r.${column} <> '' GROUP BY r.${column} ORDER BY requests DESC, label LIMIT 12`, picked.params);
    return {
        summary: totals(picked),
        previous: totals(before),
        hidden_own: query.own === '1' ? 0 : totals(everything).runs - totals(picked).runs,
        last_run_at: db.prepare('SELECT MAX(started_at) AS at FROM game_runs WHERE app_id = ?').get(app.id).at,
        measured_since: db.prepare('SELECT MIN(started_at) AS at FROM game_runs WHERE app_id = ?').get(app.id).at,
        players: all(`SELECT p.id, p.number, p.name, p.device, p.country, p.city, p.first_seen, (p.mine = 1 OR MAX(r.own) = 1) AS own,
                COUNT(*) AS runs, MAX(r.wave) AS best_wave, MAX(r.score) AS best_score, SUM(r.seconds) AS seconds, SUM(r.kills) AS kills,
                COUNT(*) FILTER (WHERE r.attempt > 1) AS retries, COUNT(*) FILTER (WHERE r.outcome = 'died') AS died, MAX(r.updated_at) AS last_played,
                MAX(${STATUS} = 'live') AS live
            ${FROM} WHERE ${picked.where} GROUP BY p.id ORDER BY last_played DESC LIMIT ${PLAYER_LIMIT}`, picked.params)
            .map((row) => ({ ...row, own: Boolean(row.own), live: Boolean(row.live), new: row.first_seen >= range.from })),
        // Expedition waves are numbered along its whole road; Patrol starts again at 1 on every map.
        waves: all(`SELECT r.mode, w.wave, MAX(w.name) AS name, COUNT(DISTINCT w.name) AS names, COUNT(*) AS tries, COUNT(DISTINCT r.player_id) AS players,
                COUNT(*) FILTER (WHERE w.result = 'cleared') AS cleared, COUNT(*) FILTER (WHERE w.result = 'died') AS died,
                ROUND(AVG(CASE WHEN w.result = 'cleared' THEN w.seconds END)) AS seconds, ROUND(AVG(CASE WHEN w.result = 'cleared' THEN w.hits END), 1) AS hits
            ${FROM} JOIN game_waves w ON w.run = r.id WHERE ${picked.where} AND r.mode IN ('expedition', 'patrol')
            GROUP BY r.mode, w.wave ORDER BY r.mode, w.wave LIMIT 200`, picked.params)
            .map(({ names, ...row }) => ({ ...row, name: names === 1 ? row.name : '' })),
        killers: ranked('killer'), heroes: ranked('hero'), maps: ranked('map')
    };
}

function gameRuns(app, range, query) {
    const { where, params } = scope(app, range, query);
    const page = Math.max(1, whole(query.page, 100000));
    const status = ['died', 'won', 'left', 'live'].includes(query.status) ? query.status : '';
    const filter = `${where} ${status ? `AND ${STATUS} = @status` : ''}`;
    const values = { ...params, status };
    const total = one(`SELECT COUNT(*) AS n ${FROM} WHERE ${filter}`, values).n;
    return { total, page, limit: RUN_PAGE, runs: withWaves(all(`SELECT ${RUN_FIELDS} ${FROM} WHERE ${filter}
        ORDER BY r.started_at DESC, r.id DESC LIMIT ${RUN_PAGE} OFFSET ${(page - 1) * RUN_PAGE}`, values)) };
}

function gamePlayer(app, id, query = {}) {
    const player = db.prepare(`SELECT id, number, name, mine, device, country, city, first_seen, last_seen, records FROM game_players WHERE app_id = ? AND id = ?`).get(app.id, Number(id));
    if (!player) throw fail('השחקן לא נמצא.', 404);
    const page = Math.max(1, whole(query.page, 100000));
    const params = { player: player.id, live: new Date(Date.now() - LIVE_MS).toISOString() };
    const summary = one(`SELECT COUNT(*) AS runs, COALESCE(SUM(r.seconds), 0) AS seconds, COALESCE(MAX(r.wave), 0) AS best_wave, COALESCE(MAX(r.score), 0) AS best_score,
        COALESCE(SUM(r.kills), 0) AS kills, COUNT(*) FILTER (WHERE r.attempt > 1) AS retries, COALESCE(MAX(r.attempt), 0) AS longest_streak,
        COUNT(*) FILTER (WHERE r.outcome = 'died') AS died, COUNT(*) FILTER (WHERE r.outcome = 'won') AS won,
        COUNT(DISTINCT substr(r.started_at, 1, 10)) AS days ${FROM} WHERE r.player_id = @player`, params);
    return {
        player: { ...player, mine: Boolean(player.mine), records: JSON.parse(player.records || '{}') }, summary,
        page, limit: RUN_PAGE, runs: withWaves(all(`SELECT ${RUN_FIELDS} ${FROM} WHERE r.player_id = @player
            ORDER BY r.started_at DESC, r.id DESC LIMIT ${RUN_PAGE} OFFSET ${(page - 1) * RUN_PAGE}`, params))
    };
}

/** The owner's own label for a player, and whether that player is the owner (hidden like the home network). */
function updatePlayer(app, id, body) {
    const player = db.prepare('SELECT id, name, mine FROM game_players WHERE app_id = ? AND id = ?').get(app.id, Number(id));
    if (!player) throw fail('השחקן לא נמצא.', 404);
    const name = body?.name === undefined ? player.name : String(body.name).replace(/\p{C}/gu, '').trim();
    if (name.length > 40) throw fail('השם ארוך מדי (עד 40 תווים).');
    const mine = body?.mine === undefined ? player.mine : body.mine === true ? 1 : 0;
    db.prepare('UPDATE game_players SET name = ?, mine = ? WHERE id = ?').run(name, mine, player.id);
    return gamePlayer(app, player.id);
}

function purgeGameLog(now = Date.now()) {
    const cutoff = new Date(now - RETENTION_DAYS * DAY).toISOString();
    db.prepare('DELETE FROM game_runs WHERE started_at < ?').run(cutoff);
    db.prepare('DELETE FROM game_players WHERE last_seen < ?').run(cutoff);
}

module.exports = { GAME, recordGameSignal, gameReport, gameRuns, gamePlayer, updatePlayer, purgeGameLog };
