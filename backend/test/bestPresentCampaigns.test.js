const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const {service} = require('../bestPresentCampaigns');
const {destination} = require('../sources');

test('private campaign API fixes host, reuses links and rejects conflicting or unsafe input',async t=>{
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE apps(id INTEGER,name TEXT,url TEXT,systemd_unit TEXT,analytics_enabled INTEGER);
        INSERT INTO apps VALUES (45,'BestPresent English','https://bestpresent.gift/','bestpresent-en.service',1);
        CREATE TABLE tracked_links(id INTEGER PRIMARY KEY,app_id,host,code,channel,campaign,path,created_by,created_at,medium,UNIQUE(host,code));`);
    const server = service(db).listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    t.after(()=>{server.close();db.close();});
    const post = body => fetch('http://127.0.0.1:'+server.address().port+'/campaigns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const body = {channel:'facebook',campaign:'Friends birthday',path:'/start'};
    const responses = await Promise.all([post(body),post(body)]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);
    const [a,b] = await Promise.all(responses.map(r=>r.json()));
    assert.equal(a.id,b.id);
    assert.equal(a.url,b.url);
    assert.match(a.url,/^https:\/\/bestpresent\.gift\/l\/[a-f0-9]{12}$/);
    const row = db.prepare('SELECT * FROM tracked_links').get();
    assert.equal(destination(row),'https://bestpresent.gift/start?utm_source=facebook&utm_medium=social&utm_campaign=Friends+birthday&utm_content='+a.code);
    assert.equal((await post({...body,code:a.code,channel:'reddit'})).status,409);
    for(const change of [{app_id:44},{path:'//other.com'},{path:'/create'},{path:'/account'},{channel:'fake'},{code:'bad code'},{campaign:''},{path:123}])
        assert.equal((await post({...body,...change})).status,400);
    assert.equal(db.prepare('SELECT count(*) n FROM tracked_links').get().n,1);
    const custom = await (await post({...body,channel:'whatsapp',code:'friend'})).json();
    assert.equal(custom.url,'https://bestpresent.gift/l/friend');
    assert.equal(custom.medium,'messaging');
});
