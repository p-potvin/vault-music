/**
 * Runs jobs one after the other. A search by meaning goes on in vault-raggae even when its caller has gone, so asking
 * again at once would stack them (michael, Thu 24 Dec 2026): the next one waits for the one running, and one whose
 * caller left while it waited is never started (`gone()`; it resolves to undefined).
 */
function oneAtATime() {
    let last = Promise.resolve();
    return (job, gone = () => false) => {
        const run = last.then(() => (gone() ? undefined : job()));
        last = run.catch(() => {});
        return run;
    };
}

module.exports = { oneAtATime };
