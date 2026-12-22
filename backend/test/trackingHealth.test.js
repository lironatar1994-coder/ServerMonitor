const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { trackingHealth } = require('../trackingHealth');
const { withinSignalBudget } = require('../../ops/signalBudget.cjs');

test('only a checker-limited timeout is a budget failure', async () => {
    const timeout = Object.assign(new Error('page timed out'), { name: 'TimeoutError' });
    const deadline = Date.now() + 4000;
    await assert.rejects(withinSignalBudget(Date.now() - 1, 8000, () => assert.fail('expired step started')), /runtime budget/);
    await assert.rejects(withinSignalBudget(deadline, 8000, ms => {
        assert.ok(ms > 0 && ms <= 4000);
        throw timeout;
    }), /runtime budget/);
    await assert.rejects(withinSignalBudget(deadline, 600, ms => {
        assert.equal(ms, 600);
        throw timeout;
    }), /page timed out/);
    await assert.rejects(withinSignalBudget(deadline, 8000, () => { throw new Error('connection refused'); }), /connection refused/);
    assert.equal(await withinSignalBudget(deadline, 8000, async () => 200), 200);
});

test('browser health allows six-hour cadence but exposes failures and stale results', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracking-health-'));
    const previous = process.env.BROWSER_CHECK_RESULT;
    process.env.BROWSER_CHECK_RESULT = path.join(dir, 'check.json');
    try {
        const write = (hours, errors = []) => fs.writeFileSync(process.env.BROWSER_CHECK_RESULT,
            JSON.stringify({ checked: Date.now() - hours * 3600000, errors }));
        write(6.5); assert.equal(trackingHealth().status, 'ok');
        write(7.1); assert.equal(trackingHealth().status, 'stale');
        write(0, ['resource limit']); assert.equal(trackingHealth().status, 'failed');
        fs.unlinkSync(process.env.BROWSER_CHECK_RESULT);
        assert.equal(trackingHealth().status, 'unavailable');
    } finally {
        if (previous === undefined) delete process.env.BROWSER_CHECK_RESULT;
        else process.env.BROWSER_CHECK_RESULT = previous;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('checker-only faults are incomplete, not failed, and failures keep their site', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracking-areas-'));
    const previous = process.env.BROWSER_CHECK_RESULT;
    process.env.BROWSER_CHECK_RESULT = path.join(dir, 'check.json');
    const write = (body) => fs.writeFileSync(process.env.BROWSER_CHECK_RESULT, JSON.stringify({ checked: Date.now(), ...body }));
    try {
        write({ errors: ['runner: killed'], failures: [{ check: 'runner', area: 'checker', site: null }] });
        assert.equal(trackingHealth().status, 'incomplete');
        write({ errors: ['site-browser-signal-Alenu: timeout', 'runner: killed'],
            failures: [{ check: 'site-browser-signal-Alenu', area: 'site', site: 'Alenu' }, { check: 'runner', area: 'checker', site: null }] });
        assert.equal(trackingHealth().status, 'failed');
        assert.deepEqual(trackingHealth().items[0], { check: 'site-browser-signal-Alenu', area: 'site', site: 'Alenu' });
        // Results written before failure areas existed are classified from their text.
        write({ errors: ['Browser check did not complete; inspect lawebs-browser-check.service'] });
        assert.equal(trackingHealth().status, 'incomplete');
        write({ errors: ['portfolio-project-sos: 500', 'monitor-390/visitors: Horizontal overflow'] });
        assert.deepEqual(trackingHealth().items.map(item => [item.area, item.site]), [['site', 'LA webs'], ['monitor', null]]);
    } finally {
        if (previous === undefined) delete process.env.BROWSER_CHECK_RESULT;
        else process.env.BROWSER_CHECK_RESULT = previous;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
