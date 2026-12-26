// Builds the installer: `npm run dist` (`npm run dist -- --dir` for the unpacked app alone).
//
// - Version: package.json's, or the last installer's with the third number up by one when that number was already
//   built. Only the built app carries it: package.json is not rewritten, since a checkout changed by a build blocks
//   the next pull. The last number comes from the installer kept in the output folder, so a failed build uses none up.
// - Signed with the newest "CN=VaultWares" code signing certificate of the Windows user (made by vault-commander's
//   cli/new-signing-certificate.ps1). Without one, e.g. on another computer, the build goes on unsigned and says so. A
//   certificate given the electron-builder way (CSC_LINK, WIN_CSC_LINK, build.win.signtoolOptions) comes first.
// - The installers of earlier versions are removed once the new one is there.
//
// The same file is in every VaultWares Electron app: change them together.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SUBJECT = 'CN=VaultWares';
const INSTALLER = /[ _-]setup[ _-]v?(\d+\.\d+\.\d+)\.exe(\.blockmap)?$/i;

const readPackage = (root) => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const outputDir = (root) => path.resolve(root, readPackage(root).build?.directories?.output || 'dist');

function compare(a, b) {
    const x = a.split('.').map(Number), y = b.split('.').map(Number);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The version a build gets: `own` (package.json's) unless it, or a later one, was built already. */
function nextVersion(own, built) {
    const last = [...built].sort(compare).pop();
    if (!last || compare(own.split(/[-+]/)[0], last) > 0) return own;
    const [major, minor, patch] = last.split('.').map(Number);
    return `${major}.${minor}.${patch + 1}`;
}

/** The installers (and their .blockmap) in the output folder. */
function installers(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).flatMap((file) => {
        const m = file.match(INSTALLER);
        return m ? [{ file, version: m[1] }] : [];
    });
}

const buildVersion = (root = ROOT) => nextVersion(readPackage(root).version, installers(outputDir(root)).map((i) => i.version));

/** Removes every installer but `version`'s, and nothing if that one is not there. Returns the names removed. */
function removeOldInstallers(dir, version) {
    const all = installers(dir);
    if (!all.some((i) => i.version === version && /\.exe$/i.test(i.file))) return [];
    return all.filter((i) => i.version !== version).flatMap(({ file }) => {
        try {
            fs.unlinkSync(path.join(dir, file));
            return [file];
        } catch (e) {
            console.warn(`[build] ${file} stays: ${e.message}`);
            return [];
        }
    });
}

/** Thumbprint of the certificate to sign with, or null. */
function certificate() {
    if (process.platform !== 'win32') return null;
    const env = { ...process.env };
    delete env.PSModulePath;        // PowerShell 7's modules do not load in Windows PowerShell
    const query = `Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert | Where-Object { $_.Subject -eq '${SUBJECT}' -and `
        + '$_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } | Sort-Object NotAfter | Select-Object -Last 1 -ExpandProperty Thumbprint';
    try {
        return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { env, windowsHide: true, encoding: 'utf8' }).trim() || null;
    } catch (e) {
        console.warn(`[build] the certificate store did not answer: ${e.message.split('\n')[0]}`);
        return null;
    }
}

async function main(args) {
    const { build, Platform, DIR_TARGET } = require('electron-builder');
    const dirOnly = args.includes('--dir');
    const version = buildVersion();
    const config = { extraMetadata: { version } };
    const ownCertificate = process.env.CSC_LINK || process.env.WIN_CSC_LINK || readPackage(ROOT).build?.win?.signtoolOptions;
    const thumbprint = ownCertificate ? null : certificate();
    if (thumbprint) config.win = { signtoolOptions: { certificateSha1: thumbprint, signingHashAlgorithms: ['sha256'] } };
    const signature = ownCertificate ? "electron-builder's certificate" : thumbprint ? `signed as ${SUBJECT}` : `NOT signed: no ${SUBJECT} certificate here`;
    console.log(`[build] version ${version}, ${signature}`);

    const platform = Platform.current();
    await build({ targets: dirOnly ? platform.createTarget(DIR_TARGET) : platform.createTarget(), config, publish: 'never' });
    if (dirOnly) return;
    const removed = removeOldInstallers(outputDir(ROOT), version);
    if (removed.length) console.log(`[build] removed ${removed.join(', ')}`);
}

if (require.main === module) {
    main(process.argv.slice(2)).catch((e) => {
        console.error(e);
        process.exit(1);
    });
}

module.exports = { buildVersion, nextVersion, removeOldInstallers };
