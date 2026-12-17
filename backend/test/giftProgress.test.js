const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { progress } = require('../giftProgress');

test('calendar counters stay separate from the exact draft cohort, including at Israeli midnight', () => {
    const db = new Database(':memory:');
    const from = '2026-12-16T23:00:00Z', to = '2026-12-17T22:00:00Z';
    db.exec(`CREATE TABLE counts(day,step,n);
        CREATE TABLE steps(day,step,n);
        CREATE TABLE gifts(created_at,rev,published_at,first_opened_at);
        INSERT INTO counts VALUES ('2026-12-16','editor',6),('2026-12-17','editor',3),
            ('2026-12-17','pick',1),('2026-12-17','pick',2),('2026-12-17','private',4);
        INSERT INTO steps VALUES ('2026-12-17','photos',1),('2026-12-18','photos',2);
        INSERT INTO gifts VALUES (${Date.parse(from)},1,NULL,NULL),(${Date.parse(from)+1},4,1,2),
            (${Date.parse(from)-1},4,1,2),(${Date.parse(to)},1,NULL,NULL);`);
    assert.deepEqual(progress(db,{from,to}), {
        first:'2026-12-17', last:'2026-12-17', stages:{editor:3,pick:3,photos:1},
        gifts:{created:2,saved:1,published:1,opened:1}
    });
    assert.deepEqual(progress(db,{from:'2026-12-10',to:'2026-12-15'}), {beforeLaunch:true});
    db.close();
});
