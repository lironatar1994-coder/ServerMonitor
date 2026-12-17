const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { activity } = require('../giftActivity');

test('only seven-day aggregate gift journeys leave the source, including unfinished starts', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE journeys(ref TEXT, started INTEGER, source TEXT);
        CREATE TABLE journey_events(ref TEXT, kind TEXT);
        INSERT INTO journeys VALUES ('private',800000000,'facebook'),('expired',0,'instagram'),('partial',799999999,'private-source');
        INSERT INTO journey_events VALUES ('private','draft'),('private','draft'),('private','published'),('private','opened');`);
    const rows = activity(db,800000000).sort((a,b)=>a.channel.localeCompare(b.channel));
    assert.deepEqual(rows,[
        {channel:'facebook',journeys:1,drafts:1,published:1,opened:1},
        {channel:'other',journeys:1,drafts:0,published:0,opened:0}
    ]);
    db.close();
});
