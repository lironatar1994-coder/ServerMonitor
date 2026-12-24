/* Bounded production smoke check. All visits identify as automation. */
const fs = require('node:fs');
const { withinSignalBudget } = require('./signalBudget.cjs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const fromBackend = createRequire(path.join(__dirname, '../backend/package.json'));
fromBackend('dotenv').config({ path: path.join(__dirname, '../backend/.env'), quiet: true });
const { chromium } = fromBackend('playwright');
const db = fromBackend('./database');
const { createSessionToken } = fromBackend('./routes/auth');
const output = process.env.BROWSER_CHECK_RESULT || '/var/lib/lawebs-maintenance/browser-check.json';
const result = { checked: Date.now(), errors: [], failures: [], checks: [], timings: {} };
// Each failure names its area: a monitored site, the monitor dashboard, or the checker itself.
const areaOf = name => /^(monitor-|login-screen|page-drill-down|legacy-monitor-url)/.test(name) ? 'monitor' : 'site';
const siteOf = name => name.startsWith('alenu-') ? 'Alenu' : name.startsWith('site-browser-signal-') ? name.slice('site-browser-signal-'.length) : 'LA webs';
let retries = 2;
const check = async (name, fn) => {
  const area = areaOf(name);
  for (;;) {
    try { await fn(); result.checks.push(name); console.log('PASS', name); return; }
    catch (error) {
      // A killed browser cannot test later sites. Stop here and let the
      // runner record an incomplete check instead of a cascade of outages.
      if (error.name === 'TargetClosedError' || /Target page, context or browser has been closed/.test(error.message)) throw error;
      const message = error.message.slice(0, 350);
      // One slow dashboard render is not a broken screen; the cap keeps a real outage within the runtime limit.
      if (area === 'monitor' && retries > 0) { retries--; console.log('RETRY', name, message); continue; }
      const checker = /runtime budget/.test(message);
      result.errors.push(`${name}: ${message}`);
      result.failures.push({ check: name, area: checker ? 'checker' : area, site: area === 'site' && !checker ? siteOf(name) : null });
      console.log('FAIL', name, message); return;
    }
  }
};
// Run the site probes before dashboard and portfolio timings can consume
// their slot. All pages share one context, with only one probe open at a time.
async function checkSiteSignals(context, gifts) {
  const signalDeadline = Math.min(Date.now() + 55000, result.checked + 160000);
  const signalStep = (timeout, run) => withinSignalBudget(signalDeadline, timeout, run);
  result.timings.beforeSignals = Date.now() - result.checked;
  const sites = db.prepare("SELECT id,name,url,systemd_unit FROM apps WHERE analytics_enabled=1 AND url IS NOT NULL AND trim(url)<>'' ORDER BY id").all();
  const storedSignal = db.prepare('SELECT automation_hint FROM browser_signals WHERE app_id=? AND event_id=?');
  for (const site of sites) await check(`site-browser-signal-${site.name}`, async () => {
    assert.ok(Date.now() < signalDeadline, 'Canonical signal check exceeded its runtime budget');
    const signalPage = await context.newPage();
    // Only the BestPresent scroll test depends on layout. Other pages need
    // their real scripts and signed navigation receipt, not a full render.
    const checkLayout = site.id === gifts?.id;
    const skip = new Set(['image', 'font', 'media']);
    if (!checkLayout) skip.add('stylesheet');
    const coaster = site.systemd_unit === 'ball-coaster-api.service';
    // The Pizza Manager platform has no visitor tag. Its public storefront does.
    const url = site.systemd_unit === 'pizza-manager-platform.service' ? new URL('p/oven-demo/', site.url).href : site.url;
    let postedId;
    await signalPage.route('**/*', route => {
      const req = route.request();
      if (coaster && req.method() === 'POST' && req.url().endsWith('/ball-coaster/.well-known/vee-visitor-signal')) {
        const body = req.postDataJSON();
        if (!body.kind) postedId = body.event_id;
      }
      return skip.has(req.resourceType()) ? route.abort() : route.continue();
    });
    try {
    const receipt = !coaster && signalStep(6000, timeout => signalPage.waitForResponse(response => {
      if (response.request().method() !== 'POST' || !/(?:visit(?:or)?|browser)[-_]signal/.test(response.url())) return false;
      try {
        const body = response.request().postDataJSON();
        return Boolean(body?.event_id && !body.event_type && (!body.kind || body.kind === 'navigation'));
      } catch { return false; }
    }, { timeout })).catch(error => error);
    const response = await signalStep(8000, timeout => signalPage.goto(url, { waitUntil: checkLayout ? 'domcontentloaded' : 'commit', timeout }));
    assert.ok(response.ok(), 'Canonical website did not return a successful response');
    // The WebGL renderer can stall after its POST. Verify this specific event in
    // SQLite even when Chromium never dispatches the corresponding response.
    if (coaster) return await signalStep(8000, async timeout => {
      const until = Date.now() + timeout;
      do {
        if (postedId && storedSignal.get(site.id, postedId)?.automation_hint === 1) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < until);
      throw Object.assign(new Error('Ball Coaster navigation missing or counted as activity'), { name: 'TimeoutError' });
    });
    const received = await receipt;
    if (received instanceof Error) throw received;
    assert.ok(received.ok(), `Browser signal returned HTTP ${received.status()}`);
    const eventId = received.request().postDataJSON().event_id;
    assert.equal(storedSignal.get(site.id, eventId)?.automation_hint, 1,
      'Canonical browser signal missing or counted as visitor activity');
    if (checkLayout) {
      const scrollReceipt = signalStep(4000, timeout => signalPage.waitForResponse(r =>
        r.url().endsWith('/.well-known/vee-visitor-signal') && r.request().method() === 'POST' &&
        r.request().postDataJSON().kind === 'engagement', { timeout })).catch(error => error);
      await signalStep(2500, timeout => signalPage.locator('#menu-btn').press('Enter', { timeout }));
      await signalPage.keyboard.press('Escape');
      await signalPage.evaluate(() => {
        window.scrollTo({ top: (document.documentElement.scrollHeight - innerHeight) * 0.65, behavior: 'instant' });
        window.dispatchEvent(new Event('scroll'));
        window.scrollTo({ top: 0, behavior: 'instant' });
        window.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('pagehide'));
      });
      const receipt = await scrollReceipt;
      if (receipt instanceof Error) throw receipt;
      assert.ok(receipt.ok());
      const body = receipt.request().postDataJSON();
      assert.ok(!body.heatmap && !body.views);
      assert.deepEqual(body.zones, [{zone: 'bp:header:menu', taps: 1}]);
      assert.deepEqual(db.prepare('SELECT zone,taps,automation_hint FROM engagement_zones WHERE app_id=? AND event_id=?').get(site.id, body.event_id),
        {zone: 'bp:header:menu', taps: 1, automation_hint: 1});
      const stored = db.prepare('SELECT scroll_depth,automation_hint FROM engagement_signals WHERE app_id=? AND event_id=?').get(site.id, body.event_id);
      assert.deepEqual(stored, { scroll_depth: 65, automation_hint: 1 });
    }
    } finally { await signalPage.close(); }
  });
  result.timings.signals = Date.now() - result.checked - result.timings.beforeSignals;
}

let previous = {};
try { previous = JSON.parse(fs.readFileSync(output, 'utf8')); } catch { /* first run */ }
let browser;
(async () => {
  const app = db.prepare("SELECT id FROM apps WHERE name='LA webs'").get();
  const user = db.prepare('SELECT id,username FROM users WHERE disabled=0 ORDER BY id LIMIT 1').get();
  const token = createSessionToken(user, '5m');
  const monitor = 'https://monitor.vee-app.co.il/serve-monitor';
  const checkOverview = async () => {
    for (const days of [1, 30, 90]) await check(`monitor-api-${days}d`, async () => {
      const end = new Date(), start = Date.now();
      const query = new URLSearchParams({ from: new Date(end - days * 86400000).toISOString(), to: end.toISOString() });
      const response = await fetch(`${monitor}/api/visitor-analytics/overview?${query}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
      assert.equal(response.status, 200); const data = await response.json();
      assert.ok(Array.isArray(data.sites) && data.sites.some(s => s.app_id === app.id));
      result.timings[`${days}d`] = Date.now() - start;
      assert.ok(result.timings[`${days}d`] < 10000, 'Overview exceeded 10 seconds');
    });
  };
  browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--renderer-process-limit=2'] });
  const context = await browser.newContext({ userAgent: 'Mozilla/5.0 ServerMonitor-Audit-Bot/1.0', viewport: { width: 1365, height: 900 } });
  const gifts = db.prepare("SELECT id FROM apps WHERE systemd_unit='bestpresent-en.service'").get();
  await checkSiteSignals(context, gifts);
  const page = await context.newPage(); page.setDefaultTimeout(25000);
  const failures = [];
  page.on('pageerror', () => failures.push('JavaScript exception'));
  page.on('response', r => { if (r.status() >= 400 && ['script', 'stylesheet', 'image', 'font'].includes(r.request().resourceType())) failures.push(`Resource HTTP ${r.status()}: ${new URL(r.url()).pathname}`); });
  await check('login-screen', async () => { await page.goto(`${monitor}/login`); await page.getByRole('button', { name: 'כניסה', exact: true }).waitFor(); });
  await check('alenu-crm-intake', async () => {
    // Deliberately incomplete: tests public routing and validation without storing any lead.
    const response = await context.request.post('https://alenu.co.il/alenu-crm/api/public/lead', {
      headers: { Origin: 'https://alenu.co.il' }, data: { site:'alenu',kind:'form',requestId:'monitor-invalid-probe' }, timeout:15000 });
    assert.equal(response.status(),400,'Alenu CRM did not validate the incomplete probe');
    const tracker = await context.request.get('https://alenu.co.il/.well-known/server-monitor-growth.js');
    assert.ok(tracker.ok()); assert.ok((await tracker.text()).includes('__monitorAttribution'),'Attribution collector missing');
  });
  await check('alenu-attribution-link', async () => {
    // The collector must reach the page and hand its envelope to the link into Desk. Only opens the page; submits nothing.
    const probe = await context.newPage();
    try {
      await probe.goto('https://alenu.co.il/miluim.html', { waitUntil: 'domcontentloaded', timeout: 15000 });
      await probe.waitForFunction(() => document.querySelector('[data-reserve-start]')?.href.includes('attribution='), null, { timeout: 8000 });
    } finally { await probe.close(); }
  });
  await context.addCookies([{ name: '__Host-monitor', value: token, url: new URL(monitor).origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await check('monitor-identity-cannot-open-vault', async () => { const r = await fetch(monitor + '/api/vault/status', { headers: { Authorization: `Bearer ${token}` } }); assert.equal(r.status, 403); });
  const alenu = db.prepare("SELECT id FROM apps WHERE name='Alenu'").get();
  const routes = [...(gifts ? [`/services/${gifts.id}`] : []), '/visitors', `/visitors/${app.id}`, ...(alenu ? [`/visitors/${alenu.id}`, `/visitors/${alenu.id}?view=sources`] : []), '/infrastructure', '/services', `/services/${app.id}`, '/settings', '/clients', `/clients/${app.id}`];
  for (const route of routes) {
    // Load the route once, then exercise its responsive layout. Any failed
    // assertion forces a fresh navigation on retry or at the next width.
    let loaded = false;
    for (const width of [1365, 390, 320]) await check(`monitor-${width}${route}`, async () => {
      const resizeOnly = loaded;
      loaded = false;
      await page.setViewportSize({ width, height: 900 });
      if (resizeOnly) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      } else {
        await page.goto(monitor + route, { waitUntil: 'domcontentloaded' });
        await page.addStyleTag({ content: '*,*::before,*::after { transition:none!important; animation:none!important; }' });
      }
      if (gifts && route === `/services/${gifts.id}`) {
        await page.getByText('Facebook', { exact: true }).first().waitFor({ timeout: 8000 });
      }
      await page.locator('.page h1').waitFor();
      await page.locator('.skeleton-stack,.page-loader').waitFor({ state: 'hidden' });
      if (gifts && (route === '/visitors' || route === '/clients')) {
        const list = route === '/visitors' ? page.locator('.comparison-list') : page;
        await list.getByText('BestPresent English', { exact: true }).first().waitFor({ timeout: 8000 });
      }
      if (alenu && route === `/visitors/${alenu.id}`) {
        await page.locator('.alenu-journey h2').waitFor();
        await page.locator('.alenu-journey .skeleton-stack').waitFor({ state: 'hidden' });
      }
      assert.equal(await page.locator('.error-state').count(), 0, 'Dashboard reported a loading error');
      if (process.env.BROWSER_CHECK_CAPTURE === '1' && route === `/visitors/${app.id}`) await page.screenshot({ path: path.join(path.dirname(output), `monitor-${width}.png`) });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'Horizontal overflow');
      loaded = true;
    });
  }
  const game = db.prepare("SELECT id FROM apps WHERE systemd_unit='kaid-coop.service'").get();
  await check('monitor-shay-games', async () => {
    assert.ok(game, 'SHAY missing from catalog');
    await page.goto(monitor + `/visitors/${game.id}`, { waitUntil: 'domcontentloaded' });
    const includeOwn = page.locator('.game-log .game-check input');
    await includeOwn.waitFor({ timeout: 8000 });
    const [response] = await Promise.all([
      page.waitForResponse(r => {
        const url = new URL(r.url());
        return url.pathname.endsWith(`/visitor-analytics/apps/${game.id}/game`) && url.searchParams.get('own') === '1';
      }, { timeout: 8000 }),
      includeOwn.click({ timeout: 5000 })
    ]);
    assert.ok(response.ok() && Number.isInteger((await response.json()).summary?.runs), 'Game history unavailable');
  });
  if (gifts) await check('monitor-bestpresent-scroll', async () => {
    await page.goto(monitor + `/visitors/${gifts.id}?view=scroll`, { waitUntil: 'domcontentloaded' });
    for (const title of ['עומק גלילה', 'לחיצות לפי אזור וכפתור', 'שלבי ההכנה']) {
      if (title === 'שלבי ההכנה') await page.getByRole('button', { name: 'תהליך היצירה', exact: true }).click();
      if (title.startsWith('לחיצות')) await page.getByRole('button', { name: 'לחיצות', exact: true }).click();
      await page.locator('h2').filter({ hasText: title }).first().waitFor({ timeout: 8000 });
      for (const width of [1365, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Engagement report overflow');
      }
    }
  });
  await check('page-drill-down-and-plain-labels', async () => {
    await page.setViewportSize({ width: 390, height: 900 });
    // A linked 30-day range keeps a quiet day from leaving no page rows; zero traffic is not a failure.
    const to = new Date(), from = new Date(to - 30 * 86400000);
    await page.goto(`${monitor}/visitors/${app.id}?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })}`);
    await page.locator('.stat__label').filter({ hasText: 'מבקרים משוערים' }).waitFor();
    await page.locator('.skeleton-stack,.page-loader').waitFor({ state: 'hidden' });
    if (!await page.locator('.ranked-row__button').count()) { console.log('NOTE page-drill-down: no recorded pages in 30 days'); return; }
    await page.locator('.ranked-row__button').first().click();
    await page.getByRole('heading', { name: 'פעולות המשך', exact: true }).waitFor();
    await page.locator('.page-view-history h3').waitFor();
    assert.equal(await page.getByRole('group', { name: 'מקור רשימת הצפיות', exact: true }).count(), 1);
    assert.ok(new URL(page.url()).searchParams.get('page'), 'Selected page missing from URL');
    assert.equal(Math.round((await page.locator('.page-insights').boundingBox()).y), 0, 'Mobile panel is not full-screen');
    assert.equal(await page.locator('.page-insights .error-state').count(), 0);
    if (process.env.BROWSER_CHECK_CAPTURE === '1') await page.screenshot({ path: path.join(path.dirname(output), 'page-insights-mobile.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.keyboard.press('Escape');
    await page.locator('.page-insights').waitFor({ state: 'hidden' });
    assert.ok(await page.evaluate(() => document.activeElement.matches('.ranked-row__button')), 'Page row did not regain focus');
    await page.locator('.ranked-row__button').first().click();
    await page.locator('.page-insights').waitFor();
    await page.goBack();
    await page.locator('.page-insights').waitFor({ state: 'hidden' });
  });
  await check('legacy-monitor-url', async () => {
    await page.goto(`https://vee-app.co.il/serve-monitor/visitors/${app.id}`, { waitUntil: 'domcontentloaded' });
    assert.equal(new URL(page.url()).origin, new URL(monitor).origin);
    await page.locator('.stat__label').filter({ hasText: 'מבקרים משוערים' }).waitFor();
    await page.locator('.skeleton-stack').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.error-state').count(), 0);
  });
  const recorded = [];
  page.on('response', response => {
    if (response.url().startsWith('https://lawebs.co.il/.well-known/vee-') && response.request().method() === 'POST') {
      const body = response.request().postDataJSON(); recorded.push({ kind: body.kind || 'navigation', id: body.event_id, status: response.status() });
    }
  });
  await check('portfolio-mobile-navigation-and-engagement', async () => {
    await page.goto('https://lawebs.co.il/');
    await page.locator('#top-bar a[href*="wa.me"]').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#work').scrollIntoViewIfNeeded();
    // One action, so the collector has something to report however quickly the page is left.
    await page.locator('#tab-miryam').press('Enter');
    assert.equal(await page.locator('#panel-miryam a[href="/work/miryam/"]').count(), 1);
    // The collector flushes on page exit as well as on its 15-second tick.
    // Observe the actual HTTP receipt while this page still owns the listener.
    const [engagement] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/.well-known/vee-visitor-signal') &&
        r.request().method() === 'POST' && r.request().postDataJSON()?.kind === 'engagement', { timeout: 8000 }),
      page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    ]);
    assert.ok(engagement.ok(), 'Portfolio engagement was rejected');
    const eventId = engagement.request().postDataJSON().event_id;
    assert.equal(db.prepare('SELECT automation_hint FROM engagement_signals WHERE app_id=? AND event_id=?')
      .get(app.id, eventId)?.automation_hint, 1, 'Portfolio engagement must be excluded');
  });
  await check('portfolio-contact-attribution', async () => {
    // The homepage's click names its place, a project page's names its project. Without motion and by key: on a busy
    // server the homepage's moving canvas covers the link, and a click never finds it standing still.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const [path, area, field, value] of [['/', '#contact', 'placement', 'contact'], ['/work/miryam/', '.contact', 'project', 'miryam']]) {
      await page.goto(`https://lawebs.co.il${path}`);
      // Observe the click without opening WhatsApp or sending any message.
      await page.locator(area).scrollIntoViewIfNeeded();
      await page.waitForFunction(() => typeof window.__monitorAttribution === 'function', null, { timeout: 5000 });
      const link = page.locator(`${area} a[href*="wa.me"]`).first();
      // Keep the link in place and suppress its default navigation even if a different click occurs first.
      await link.evaluate(a => a.addEventListener('click', event => event.preventDefault(), true));
      const receipt = page.waitForResponse(r => r.url().endsWith('/.well-known/vee-growth-signal') &&
        r.request().postDataJSON()?.event_type === 'contact_click', { timeout: 8000 });
      const [r] = await Promise.all([receipt, link.press('Enter', { timeout: 6000 })]);
      assert.ok(r.ok());
      assert.equal(r.request().postDataJSON()[field], value, path);
    }
    await page.emulateMedia({ reducedMotion: null });
  });
  await page.setViewportSize({ width: 1365, height: 900 });
  for (const project of ['koral', 'miryam', 'pinhas', 'reuven', 'sos', 'seder', 'pdf', 'pizza']) await check(`portfolio-project-${project}`, async () => {
    const response = await page.goto(`https://lawebs.co.il/work/${project}/`); assert.equal(response.status(), 200);
    await page.locator('h1').waitFor();
    assert.equal(await page.locator('img').evaluateAll(images => images.filter(i => i.complete && !i.naturalWidth).length), 0);
  });
  await check('tracking-receipts-and-automation-filter', async () => {
    for (const kind of ['navigation', 'growth', 'engagement']) {
      const event = recorded.find(row => row.kind === kind && [200, 201].includes(row.status)); assert.ok(event, `No ${kind} receipt`);
      const table = { navigation: 'browser_signals', growth: 'growth_events', engagement: 'engagement_signals' }[kind];
      assert.equal(db.prepare(`SELECT automation_hint FROM ${table} WHERE app_id=? AND event_id=?`).get(app.id, event.id)?.automation_hint, 1, `${kind} must be excluded`);
    }
  });
  // Use the 16-second opt-out observation window for the API probes.
  // Keep them sequential to avoid competing for the SQLite connection.
  await Promise.all([
    checkOverview(),
    check('internal-browser-opt-out', async () => {
      const before = recorded.length;
      await page.goto('https://lawebs.co.il/?monitor_internal=1');
      assert.equal(await page.evaluate(() => document.cookie.includes('monitor_internal=1')), true);
      const after = recorded.length;
      // Background beacons from the outgoing page may finish during navigation.
      assert.ok(after >= before);
      await page.locator('#work').scrollIntoViewIfNeeded();
      await page.waitForTimeout(16000);
      assert.equal(recorded.length, after, 'Internal browser emitted analytics');
    })
  ]);
  await check('browser-runtime-and-assets', async () => assert.deepEqual(failures, []));
  // End the opt-out scenario and release the page before checking Alenu.
  await page.goto('https://lawebs.co.il/?monitor_internal=0', { waitUntil: 'domcontentloaded', timeout: 8000 });
  await page.close();
  if (alenu) await check('alenu-journey-signals', async () => {
    const probe = await context.newPage();
    const seen = new Map();
    probe.on('response', response => {
      if (!response.url().endsWith('/.well-known/vee-growth-signal') || !response.ok()) return;
      const body = response.request().postDataJSON();
      if (body?.event_type === 'alenu_journey') seen.set(body.label, body);
    });
    await probe.route('**/*', route => {
      const info = new URL(route.request().url());
      if (info.origin !== 'https://alenu.co.il' || info.pathname.startsWith('/alenu-crm/') ||
          ['font', 'media', 'image'].includes(route.request().resourceType())) return route.abort();
      return route.continue();
    });
    try {
      probe.setDefaultTimeout(4000);
      const from = new Date().toISOString();
      const required = ['landing-open', 'page-scroll', 'section-price', 'start-hero', 'selection-open', 'next-details', 'details-open', 'edit-name', 'invalid-phone'];
      await probe.goto('https://alenu.co.il/?static', { waitUntil: 'domcontentloaded', timeout: 6000 });
      await probe.locator('#price').scrollIntoViewIfNeeded();
      if (!seen.has('section-price')) await probe.waitForResponse(response => response.url().endsWith('/.well-known/vee-growth-signal') &&
        response.request().postDataJSON()?.label === 'section-price', { timeout: 3500 });
      await probe.locator('.hero-cta').click();
      await probe.locator('#nextStep').click();
      await probe.locator('#fName').fill('monitor-fixture-name');
      await probe.locator('#requestForm button[type=submit]').click();
      // A beacon from the previous page can reach SQLite after the browser has detached its response listener.
      const stored = db.prepare(`SELECT label,automation_hint FROM growth_events WHERE app_id=? AND occurred_at>=?
        AND event_type='alenu_journey' AND browser_session_hash<>''
        AND browser_session_hash=(SELECT browser_session_hash FROM growth_events WHERE app_id=? AND event_id=?)`);
      let received = new Map();
      for (let attempt = 0; attempt < 12; attempt++) {
        const id = seen.get('selection-open')?.event_id;
        if (id) received = new Map(stored.all(alenu.id, from, alenu.id, id).map(row => [row.label, row.automation_hint]));
        if (required.every(label => received.has(label))) break;
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      const missing = required.filter(label => !received.has(label));
      assert.deepEqual(missing, [], 'Missing Alenu journey signals');
      for (const label of required) {
        assert.equal(received.get(label), 1, 'Synthetic journey must stay out of visitor analytics');
      }
      const field = seen.get('edit-name');
      assert.ok(field && !JSON.stringify(field).includes('monitor-fixture-name'), 'No safe field-edit receipt');
    } finally { await probe.close(); }
  });
  await context.close();
})().catch(error => {
  result.errors.push(`Browser check could not finish: ${error.message.slice(0, 350)}`);
  result.failures.push({ check: 'runner', area: 'checker', site: null });
}).finally(async () => {
  if (browser) await browser.close();
  db.close();
  result.timings.total = Date.now() - result.checked;
  result.checked = Date.now();
  // `verified` is the last run that actually reached the sites, so a checker fault cannot hide for long.
  const previousVerified = previous.verified ?? (previous.errors?.length ? 0 : previous.checked || 0);
  result.verified = result.failures.some(item => item.area === 'checker') ? previousVerified : result.checked;
  fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${output}.tmp`, JSON.stringify(result, null, 2), { mode: 0o600 });
  fs.renameSync(`${output}.tmp`, output);
  console.log(JSON.stringify(result)); process.exitCode = result.errors.length ? 1 : 0;
});
