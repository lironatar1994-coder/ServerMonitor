// Playwright treats a zero timeout as unlimited. Never start with an expired
// deadline or blame a site for a timeout shortened by the shared checker limit.
async function withinSignalBudget(deadline, normalMs, run) {
    const timeout = Math.min(normalMs, deadline - Date.now());
    if (timeout <= 0) throw new Error('Canonical signal check exceeded its runtime budget');
    try {
        return await run(timeout);
    } catch (error) {
        if (timeout < normalMs && error.name === 'TimeoutError') {
            throw new Error('Canonical signal check exceeded its runtime budget', { cause: error });
        }
        throw error;
    }
}

module.exports = { withinSignalBudget };
