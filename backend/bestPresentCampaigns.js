const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const { validateLink } = require('./sources');
const pages = new Set(require('../ops/bestpresent-pages.json'));
const host = 'bestpresent.gift';
const fail = (status, message) => { throw Object.assign(new Error(message), {status}); };

// One placement per request. The website cannot target another app or supply a redirect URL.
function create(db, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !['campaign','channel','path','code'].includes(key) || typeof body[key] !== 'string')) {
        fail(400, 'Supply campaign, channel and optionally path and code.');
    }
    const campaign = body.campaign?.trim();
    const {channel, path = '/'} = body;
    if (!campaign || !channel || !pages.has(path)) fail(400, 'Choose a campaign name, channel and public BestPresent page.');
    const medium = channel === 'email' ? 'email' : channel === 'qr' ? 'qr' :
        ['whatsapp','sms','telegram'].includes(channel) ? 'messaging' : 'social';
    const code = body.code?.trim().toLowerCase() || crypto.createHash('sha256')
        .update(JSON.stringify([campaign,channel,path])).digest('hex').slice(0,12);
    return db.transaction(() => {
        const app = db.prepare("SELECT id FROM apps WHERE systemd_unit='bestpresent-en.service' AND url=? AND analytics_enabled=1").get('https://bestpresent.gift/');
        if (!app) fail(503, 'BestPresent is unavailable.');
        const existing = db.prepare('SELECT * FROM tracked_links WHERE host=? AND code=?').get(host,code);
        const result = {campaign, channel, medium, path, code, url:'https://' + host + '/l/' + code};
        if (existing) {
            if (existing.app_id !== app.id || ['campaign','channel','medium','path'].some(k => existing[k] !== result[k])) {
                fail(409, 'This short code is in use. Choose another code.');
            }
            return {...result, id:existing.id, created:false};
        }
        validateLink(db, {app_id:app.id, campaign, channel, path, code, medium});
        const recent = db.prepare("SELECT COUNT(*) AS n FROM tracked_links WHERE app_id=? AND created_by='bestpresent-en' AND created_at>=?")
            .get(app.id,new Date(Date.now()-3600000).toISOString());
        if (recent.n >= 30) fail(429,'Too many new campaign links. Retry later.');
        const inserted = db.prepare(`INSERT INTO tracked_links(app_id,host,code,channel,campaign,path,created_by,created_at,medium)
            VALUES(?,?,?,?,?,?,'bestpresent-en',?,?)`).run(app.id,host,code,channel,campaign,path,new Date().toISOString(),medium);
        return {...result,id:inserted.lastInsertRowid,created:true};
    }).immediate();
}

function service(db) {
    const app = express();
    app.disable('x-powered-by');
    app.post('/campaigns', express.json({limit:'2kb'}), (req,res) => {
        const result = create(db,req.body);
        res.status(result.created ? 201 : 200).json(result);
    });
    app.use((err,req,res,next) => {
        if (err.type) return res.status(400).json({message:'Invalid campaign request.'});
        if ([400,409,429].includes(err.status)) return res.status(err.status).json({message:err.message});
        res.status(503).json({message:'Campaign service unavailable.'});
    });
    return app;
}

// Private Unix socket only. Keep the directory root-owned and closed to other sites.
function start(db) {
    const dir = '/run/bestpresent-campaigns';
    const socket = dir + '/api.sock';
    const gid = fs.statSync('/var/lib/bestpresent-en').gid;
    if (!gid) throw new Error('Missing BestPresent group');
    fs.mkdirSync(dir, {recursive:true,mode:0o700});
    const folder = fs.lstatSync(dir);
    if (!folder.isDirectory() || folder.uid !== 0 || (folder.mode & 0o022)) throw new Error('Invalid campaign directory');
    fs.chownSync(dir,0,gid);
    fs.chmodSync(dir,0o750);
    if (fs.existsSync(socket)) {
        if (!fs.lstatSync(socket).isSocket()) throw new Error('Invalid campaign socket');
        fs.unlinkSync(socket);
    }
    const server = service(db).listen(socket, () => {
        try {
            fs.chownSync(socket,0,gid);
            fs.chmodSync(socket,0o660);
        } catch (error) { server.close(); console.error('Campaign socket permissions failed',error.code); }
    });
    server.on('error', error => console.error('Campaign socket unavailable',error.code));
}

module.exports = {create,service,start};
