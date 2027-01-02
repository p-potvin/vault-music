// The iOS app's texts (ios/VaultMusic): every text shown is in a string catalog, in English and French. The app is
// only built by hand on GitHub, and a text missing there shows in English without any error.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'ios', 'VaultMusic');
const LANGS = ['fr', 'fr-CA'];
const read = f => fs.readFileSync(path.join(DIR, f), 'utf8');
const catalog = f => JSON.parse(read(f)).strings;

/** The string literals of a Swift source, `\(…)` as `%`, comments left out: [{ text, line, args }]. */
function literals(src) {
    const out = [];
    let i = 0;
    const lineAt = p => src.slice(0, p).split('\n').length;
    function string() {                       // src[i] is the opening quote
        const at = i++;
        const args = [];
        let text = '';
        while (src[i] !== '"') {
            if (src[i] === '\\' && src[i + 1] === '(') {
                i += 2;
                const from = i;
                for (let depth = 1; depth; ) {
                    if (src[i] === '"') { string(); continue; }
                    if (src[i] === '(') depth++;
                    if (src[i] === ')') depth--;
                    i++;
                }
                args.push(src.slice(from, i - 1));
                text += '%';
            } else if (src[i] === '\\') { text += src.slice(i, i + 2); i += 2; } else text += src[i++];
        }
        i++;
        out.push({ text, args, line: lineAt(at), before: src.slice(Math.max(0, at - 60), at) });
    }
    while (i < src.length) {
        if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; } else if (src[i] === '"') string();
        else i++;
    }
    return out;
}

const blank = key => key.replace(/%(\d\$)?(lld|@)/g, '%');
const specs = s => (s.match(/%(?:\d\$)?(?:lld|@)/g) || []).map(x => x.replace(/\d\$/, '')).sort().join();
const values = loc => loc.stringUnit ? [loc.stringUnit.value] : Object.values(loc.variations.plural).map(v => v.stringUnit.value);

// names and examples, the same in every language
const SAME = new Set(['Vault Music', 'VaultWares', 'Apple Music', 'AirPlay', 'Clopeux-Desktop', 'Logo', 'GET', 'POST', 'PUT', 'DELETE',
    'iPhone', 'iPad', 'FLAC', 'ALAC', 'WAV', 'SIMULATOR_MODEL_IDENTIFIER', 'VaultMusic', 'Unknown',
    'unknown album', '%.1f kHz',
    // the system's Favorite Songs playlist, as AppleImport.swift looks for it
    'favorite songs', 'favourite songs', 'chansons favorites', 'morceaux favoris', 'chansons préférées', 'morceaux préférés']);

const strings = catalog('Localizable.xcstrings');
const server = catalog('Server.xcstrings');
const known = new Set(Object.keys(strings).map(blank));
const used = new Set();
const missing = [];
for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.swift') && f !== 'ServerText.swift')) {      // its own check is below
    for (const l of literals(read(f))) {
        const key = l.text;
        used.add(key);
        if (known.has(key) || SAME.has(key) || !/[A-Za-z]{2}/.test(key)) continue;
        // shown: what goes into a text, or reads like one (a capital first, or several words)
        const shown = /(localized: |Text\(|Label\(|Button\(|Toggle\(|Section\(|Title\(|show\(|ProgressView\(|Content\(|accessibility\w+\()$/.test(l.before);
        const internal = /(forHTTPHeaderField: |forInfoDictionaryKey: |Name\(|CIFilter\(name: |appendingPathComponent\(|userAgent = |charactersIn: |headers|\["x-device-id": AppConfig\.deviceId, |\.contains\(|verbatim: |pattern: |of: |of\(|AVURLAssetHTTP|options: \[)$/.test(l.before)
            || /^(https?:|VaultMusic-iOS|AVURLAsset)/.test(key);
        if (shown ? !internal : !internal && (/^[A-Z]/.test(key) || /[a-z] [a-z]/i.test(key))) missing.push(`${f}:${l.line} "${key}"`);
    }
}
assert.deepStrictEqual(missing, [], 'texts of the app that no string catalog has');
console.log('  ✓ every text of the app is in a string catalog');

for (const key of Object.keys(strings)) assert(used.has(blank(key)), `Localizable.xcstrings: nothing in the app says "${key}"`);
const info = read('Info.plist');
const infoStrings = catalog('InfoPlist.xcstrings');
for (const k of info.match(/NS\w+UsageDescription/g)) assert(infoStrings[k], `InfoPlist.xcstrings lacks ${k}`);
for (const k of Object.keys(infoStrings)) assert(info.includes(`<string>${infoStrings[k].localizations.en.stringUnit.value}</string>`), `${k}: not the English of Info.plist`);
console.log('  ✓ nothing in the catalogs is left over');

for (const [name, all] of [['Localizable', strings], ['Server', server], ['InfoPlist', infoStrings]]) {
    for (const [key, entry] of Object.entries(all)) {
        for (const lang of LANGS) {
            const loc = (entry.localizations || {})[lang];
            assert(loc, `${name}: "${key}" has no ${lang}`);
            for (const v of values(loc)) {
                assert(v.trim(), `${name}: "${key}" is empty in ${lang}`);
                if (name !== 'InfoPlist') assert.strictEqual(specs(v), specs(key), `${name}: "${key}" in ${lang}: other placeholders`);
            }
            if (loc.variations) assert(loc.variations.plural.one && loc.variations.plural.other, `${name}: "${key}" in ${lang}: one and other`);
        }
        // one French, for phones set to French (Canada) and to French (France)
        assert.deepStrictEqual(entry.localizations.fr, entry.localizations['fr-CA'], `${name}: "${key}": fr and fr-CA differ`);
    }
}
console.log('  ✓ French for all of them, with the same placeholders');

// iOS does not translate a storyboard at launch: Info.plist names another one per language, the same but for its words
const launch = infoStrings.UILaunchStoryboardName.localizations;
const words = s => s.replace(/ text="[^"]*"/g, '');
assert.strictEqual(words(read(`${launch.fr.stringUnit.value}.storyboard`)), words(read(`${launch.en.stringUnit.value}.storyboard`)), 'the launch screens differ');

const templates = [...read('ServerText.swift').matchAll(/\("([^"]*%@[^"]*)", (?:true|false)\)/g)].map(m => m[1]);
assert.deepStrictEqual([...templates].sort(), Object.keys(server).filter(k => k.includes('%@')).sort(), 'ServerText.templates and Server.xcstrings');
const project = fs.readFileSync(path.join(DIR, '..', 'VaultMusic.xcodeproj', 'project.pbxproj'), 'utf8');
for (const f of fs.readdirSync(DIR).filter(f => /\.(swift|xcstrings|storyboard)$/.test(f))) {
    assert.strictEqual(project.split(`/* ${f} in `).length - 1, 2, `${f} is not in the Xcode project`);
}
console.log('  ✓ the files are in the Xcode project');
