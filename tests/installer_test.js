// The version a build gets, and which installers it removes (scripts/build-installer.cjs).
const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const { nextVersion, removeOldInstallers } = require('../desktop/scripts/build-installer.cjs');

assert.equal(nextVersion('1.4.0', []), '1.4.0', 'never built');
assert.equal(nextVersion('1.4.0', ['1.3.9']), '1.4.0', 'a new release keeps its number');
assert.equal(nextVersion('1.4.0', ['1.4.0']), '1.4.1', 'built again: the third number goes up');
assert.equal(nextVersion('1.4.0', ['1.4.9', '1.4.10']), '1.4.11', 'numbers, not text');
assert.equal(nextVersion('1.4.1', ['1.4.3']), '1.4.4', 'never below what was built');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'installers-'));
try {
    const names = ['App Setup 1.3.0.exe', 'App Setup 1.3.0.exe.blockmap', 'app-setup-1.4.0.exe', 'app-setup-1.4.0.exe.blockmap', 'latest.yml', 'notes 1.3.0.txt'];
    for (const n of names) fs.writeFileSync(path.join(dir, n), '');
    assert.deepEqual(removeOldInstallers(dir, '1.5.0'), [], 'the new installer is missing: nothing goes');
    assert.deepEqual(removeOldInstallers(dir, '1.4.0').sort(), names.slice(0, 2));
    assert.deepEqual(fs.readdirSync(dir).sort(), names.slice(2).sort());
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
console.log('✓ build versions and old installers');
