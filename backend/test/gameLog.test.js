const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-game-'));
process.env.MONITOR_DB_PATH = path.join(temp, 'test.db');
process.env.NODE_ENV = 'test';
process.env.VISITOR_SIGNAL_KEY = 'game-signal-test-key';
const express = require('express');
const databasePath = require.resolve('../database');
let db = require('../database');
const game = require('../gameLog');
const { noteAgentAddress } = require('../internalNetworks');

let server, base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/signals', require('../routes/browserSignals'));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}/signals/site`;
});
test.after(() => { server.close(); db.close(); fs.rmSync(temp, { recursive: true, force: true }); });

const shay = () => db.prepare("SELECT id, name FROM apps WHERE name = 'SHAY'").get();
const range = () => ({ from: new Date(Date.now() - 86400000).toISOString(), to: new Date(Date.now() + 1000).toISOString() });
let event = 0;
const send = (player, run, { waves = [], ip = '1.2.3.4', site = 'https://lawebs.co.il/shay/', ...extra } = {}) => fetch(base, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Visitor-Signal-Key': 'game-signal-test-key', 'X-Visitor-Site-Url': site, 'X-Visitor-IP': ip,
        'X-Visitor-User-Agent': 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Mobile Safari/537.36' },
    body: JSON.stringify({ kind: 'game', event_id: `event_${++event}_1234567890abcdef`, visitor_id: `player_${player}_1234567890`, session_id: 'session_1234567890abcd', path: '/kaid/', ...extra, waves,
        run: { id: 'run_1234567890abcdef', seq: 1, mode: 'patrol', map: 'arena', hero: 'pure', attempt: 1, wave: 1, seconds: 30, age: 40, idle: 0, outcome: 'playing', ...run } })
});

test('a try grows by its snapshots; an older or repeated one changes nothing', async () => {
    const run = { id: 'run_growing_1234567890' };
    assert.equal((await send('a', { ...run, seq: 1, wave: 1 }, { waves: [{ n: 1, seconds: 30, result: 'playing' }] })).status, 201);
    assert.equal(game.gameRuns(shay(), range(), {}).runs[0].status, 'live');
    const last = { ...run, seq: 3, wave: 3, cleared: 2, score: 900, kills: 14, seconds: 150, age: 160, outcome: 'died', killer: 'titanGrab' };
    const waves = [{ n: 1, seconds: 40, hits: 0, grade: 'S', result: 'cleared', name: 'Fast hands' }, { n: 2, seconds: 60, hits: 3, grade: 'B', result: 'cleared' }, { n: 3, seconds: 50, hits: 6, result: 'died' }];
    await send('a', last, { waves });
    assert.equal((await send('a', last, { waves })).status, 200);
    await send('a', { ...run, seq: 2, wave: 2, outcome: 'playing' });
    await send('b', { ...last, seq: 9, wave: 99 }); // (another browser cannot write over it)
    const { runs, total } = game.gameRuns(shay(), range(), {});
    assert.equal(total, 1);
    assert.deepEqual([runs[0].wave, runs[0].cleared, runs[0].seconds, runs[0].status, runs[0].killer], [3, 2, 150, 'died', 'titanGrab']);
    assert.deepEqual(runs[0].waves.map((row) => [row.wave, row.grade, row.result]), [[1, 'S', 'cleared'], [2, 'B', 'cleared'], [3, '', 'died']]);
    assert.equal(runs[0].waves[0].name, 'Fast hands');
});

test('players, best wave, play time, retries and where each wave stops them', async () => {
    await send('a', { id: 'run_retry_1234567890ab', attempt: 2, wave: 5, cleared: 4, seconds: 300, outcome: 'left' }, { waves: [{ n: 1, seconds: 20, result: 'cleared' }, { n: 5, seconds: 9, result: 'playing' }] });
    await send('b', { id: 'run_other_1234567890ab', mode: 'expedition', map: 'ridge', hero: 'dragon', wave: 6, seconds: 60, outcome: 'won' }, { records: { arena: { wave: 12, score: 4000 }, '<b>': { wave: 3 } } });
    const report = game.gameReport(shay(), range(), {});
    assert.deepEqual([report.summary.players, report.summary.runs, report.summary.seconds, report.summary.best_wave, report.summary.retries, report.summary.died, report.summary.won],
        [2, 3, 510, 6, 1, 1, 1]);
    const [a] = report.players.filter((row) => row.runs === 2);
    assert.deepEqual([a.best_wave, a.seconds, a.retries, a.device], [5, 450, 1, 'Mobile']);
    assert.deepEqual(report.waves.filter((row) => row.mode === 'patrol').map((row) => [row.wave, row.tries, row.cleared, row.died]), [[1, 2, 2, 0], [2, 1, 1, 0], [3, 1, 0, 1], [5, 1, 0, 0]]);
    const b = report.players.find((row) => row.runs === 1);
    assert.deepEqual(game.gamePlayer(shay(), b.id).player.records, { arena: { wave: 12, score: 4000 } });
    assert.equal(game.gameReport(shay(), range(), { mode: 'expedition' }).summary.runs, 1);
});

test('the owner\'s games are kept, hidden, and shown on request', async () => {
    noteAgentAddress(db, '5.6.7.8', 'home-pc');
    await send('owner', { id: 'run_owner_1234567890ab', wave: 20 }, { ip: '5.6.7.8' });
    const report = game.gameReport(shay(), range(), {});
    assert.deepEqual([report.summary.best_wave, report.hidden_own], [6, 1]);
    assert.equal(game.gameReport(shay(), range(), { own: '1' }).summary.best_wave, 20);
    const phone = report.players.find((row) => row.runs === 1);
    const saved = game.updatePlayer(shay(), phone.id, { name: ' הטלפון שלי ', mine: true });
    assert.deepEqual([saved.player.name, saved.player.mine], ['הטלפון שלי', true]);
    assert.equal(game.gameReport(shay(), range(), {}).summary.players, 1);
    assert.throws(() => game.updatePlayer(shay(), phone.id, { name: 'x'.repeat(41) }), /ארוך/);
    game.updatePlayer(shay(), phone.id, { mine: false });
});

test('scripted browsers, other sites and malformed tries leave nothing', async () => {
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM game_runs').get().n;
    const before = count();
    for (const ip of ['1.2.3.4', '5.6.7.8']) { // (the second is the owner's network, from the test above)
        assert.equal((await (await send('bot', { id: 'run_bot_1234567890abcd' }, { webdriver: true, ip })).json()).accepted, false, ip);
    }
    for (const [run, extra] of [[{ id: 'short' }], [{ mode: 'cheat' }], [{ outcome: 'x' }], [{ map: '../../x' }], [{ id: 'run_site_1234567890ab' }, { site: 'https://lawebs.co.il/' }]]) {
        const status = (await send('c', { id: 'run_bad_1234567890abcd', ...run }, extra)).status;
        assert.ok([202, 400, 503].includes(status), JSON.stringify(run));
    }
    assert.equal(count(), before);
});

test('a second address keeps the history and the place in the log', () => {
    const id = shay().id;
    db.prepare("UPDATE apps SET url = 'https://lawebs.co.il/kaid/', log_filter = '/kaid' WHERE id = ?").run(id);
    db.prepare("INSERT INTO visitor_events (app_id, source_file_id, source_offset, occurred_at, ip, path, is_page_view) VALUES (?, 'address', 1, '2026-12-01T00:00:00Z', '1.1.1.1', '/kaid/', 1)").run(id);
    db.prepare("INSERT OR REPLACE INTO visitor_ingestion_state (app_id, log_path, byte_offset) VALUES (?, 'log', 77)").run(id);
    db.close();
    delete require.cache[databasePath];
    db = require('../database');
    assert.deepEqual(db.prepare('SELECT url, log_filter FROM apps WHERE id = ?').get(id), { url: 'https://lawebs.co.il/shay/', log_filter: '/kaid|/shay' });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM visitor_events WHERE source_file_id = 'address'").get().n, 1);
    assert.equal(db.prepare('SELECT byte_offset FROM visitor_ingestion_state WHERE app_id = ?').get(id).byte_offset, 77);
});

test('the game takes its stored pages from LA webs once, and nobody else\'s', () => {
    const laWebs = db.prepare("SELECT id FROM apps WHERE name = 'LA webs'").pluck().get();
    // The state before the split: a co-op service without visitor analytics, its pages counted in the portfolio.
    db.prepare("UPDATE apps SET name = 'KAID · משחק משותף', url = NULL, log_path = NULL, log_filter = NULL, log_host = NULL, analytics_enabled = 0 WHERE name = 'SHAY'").run();
    const signal = db.prepare(`INSERT INTO browser_signals (app_id, event_id, occurred_at, ip, visitor_hash, session_hash, path) VALUES (?, ?, '2026-12-01T00:00:00Z', '1.1.1.1', 'v', 's', ?)`);
    ['/', '/kaid/', '/kaid/sounds/', '/kaid-project'].forEach((page, index) => signal.run(laWebs, `split-${index}`, page));
    const request = db.prepare(`INSERT INTO visitor_events (app_id, source_file_id, source_offset, occurred_at, ip, path, is_page_view) VALUES (?, 'split', ?, '2026-12-01T00:00:00Z', '1.1.1.1', ?, ?)`);
    [['/kaid/', 1], ['/kaid/js/main.js', 0], ['/work/koral/', 1]].forEach(([page, view], index) => request.run(laWebs, index, page, view));
    const runs = db.prepare('SELECT COUNT(*) AS n FROM game_runs').get().n;
    db.close();
    delete require.cache[databasePath];
    db = require('../database');
    const paths = (id) => db.prepare("SELECT path FROM browser_signals WHERE app_id = ? AND event_id LIKE 'split-%' ORDER BY path").all(id).map((row) => row.path);
    assert.deepEqual(paths(shay().id), ['/kaid/', '/kaid/sounds/']);
    assert.deepEqual(paths(laWebs), ['/', '/kaid-project']);
    const requests = (id) => db.prepare("SELECT path FROM visitor_events WHERE app_id = ? AND source_file_id = 'split' ORDER BY path").all(id).map((row) => row.path);
    assert.deepEqual(requests(shay().id), ['/kaid/']); // (page views move; the files a visit loads stay raw records of the old site)
    assert.deepEqual(requests(laWebs), ['/kaid/js/main.js', '/work/koral/']);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM apps WHERE systemd_unit = 'kaid-coop.service'").get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game_runs WHERE app_id = ?').get(shay().id).n, runs);
});
