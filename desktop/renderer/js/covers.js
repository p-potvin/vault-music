/* Covers made and saved in the app (michael, 20 Dec 2026): the playlist cover picker (its artists' pictures, a collage,
   a generated abstract, a picture of your own) and "Download cover art".

   Whatever is picked becomes one picture, sent to the covers store like a chosen file (Tracks.useCover), so every device
   shows it. Pictures are read through the server, never file://: a canvas may not read a local file's pixels. */
(function () {
    const SIZE = 600;

    /** The song's picture as the server gives it: the folder's cover, else the one in the file. */
    function artUrl(it) {
        if (!it) return null;
        if (it.coverUrl && /^https?:/.test(it.coverUrl)) return it.coverUrl;
        if (it.coverUrl) return it.coverUrl;
        return it.vw_id && it.artFile ? `${window.SERVER || ''}/api/v1/app/art/${encodeURIComponent(it.vw_id)}` : null;
    }
    const loadImage = (src) => new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('the picture did not load'));
        img.src = src;
    });
    const canvas = () => { const c = document.createElement('canvas'); c.width = c.height = SIZE; return c; };
    /** The picture over a square of the canvas, cropped to its middle. */
    function square(g, img, x, y, s) {
        const k = Math.min(img.naturalWidth, img.naturalHeight);
        g.drawImage(img, (img.naturalWidth - k) / 2, (img.naturalHeight - k) / 2, k, k, x, y, s, s);
    }
    const toBlob = (c) => new Promise((resolve, reject) => {
        try { c.toBlob(b => (b ? resolve(b) : reject(new Error('the picture could not be made'))), 'image/jpeg', 0.92); } catch (e) { reject(e); }
    });
    const toBase64 = (blob) => new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1]);
        r.onerror = () => reject(new Error('the picture could not be read'));
        r.readAsDataURL(blob);
    });

    async function collage(srcs) {
        const imgs = await Promise.all(srcs.slice(0, 4).map(loadImage));
        const c = canvas(), g = c.getContext('2d'), h = SIZE / 2;
        imgs.forEach((img, i) => square(g, img, (i % 2) * h, Math.floor(i / 2) * h, h));
        return c;
    }

    // ── colours: a cover's main ones, or the app's (michael, Mon 28 Dec 2026), mixed in OKLab so no mix turns grey ──
    const linear = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    function toLab(r, g, b) {
        [r, g, b] = [linear(r), linear(g), linear(b)];
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
    }
    function toCss([L, a, b]) {
        const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
        const out = (v) => Math.round(255 * Math.max(0, Math.min(1, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
        return `rgb(${out(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)}, ${out(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)}, ${out(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)})`;
    }
    const chroma = (c) => Math.hypot(c[1], c[2]);
    const apart = (a, b) => { const d = Math.abs(Math.atan2(a[2], a[1]) - Math.atan2(b[2], b[1])) * 180 / Math.PI; return Math.min(d, 360 - d); };
    /** The main colours in some pixels (RGBA), three at most, the most present first; the vivid ones count more. */
    function mainColours(data) {
        const bins = new Map();
        for (let i = 0; i < data.length; i += 4) {
            const c = toLab(data[i], data[i + 1], data[i + 2]), ch = chroma(c);
            const k = ch < 0.03 ? 'grey' : Math.floor((Math.atan2(c[2], c[1]) + Math.PI) / (Math.PI / 9));
            const w = k === 'grey' ? 0.003 : ch;              // black, white and grey lead only where there is no colour
            const b = bins.get(k) || [0, 0, 0, 0];
            bins.set(k, [b[0] + c[0] * w, b[1] + c[1] * w, b[2] + c[2] * w, b[3] + w]);
        }
        const all = [...bins].map(([k, [L, a, b, w]]) => ({ grey: k === 'grey', w, c: [L / w, a / w, b / w] })).sort((a, b) => b.w - a.w);
        const out = [];
        for (const x of all) if (out.length < 3 && x.w >= all[0].w * 0.12 && out.every(o => !x.grey && !o.grey && apart(o.c, x.c) >= 35)) out.push(x);
        return out.map(o => o.c);
    }
    const coloursOf = new Map();         // picture -> its pixels, small, or null when it does not load
    /** The main colours of some covers together; [] when none can be read. */
    async function palette(srcs) {
        const parts = await Promise.all(srcs.slice(0, 6).map(async (src) => {
            if (!coloursOf.has(src)) {
                if (coloursOf.size > 300) coloursOf.clear();
                coloursOf.set(src, loadImage(src).then((img) => {
                    const c = document.createElement('canvas');
                    c.width = c.height = 32;
                    const g = c.getContext('2d', { willReadFrequently: true });
                    g.drawImage(img, 0, 0, 32, 32);
                    return g.getImageData(0, 0, 32, 32).data;
                }).catch(() => null));
            }
            return coloursOf.get(src);
        }));
        const pixels = parts.filter(Boolean).flatMap(d => [...d]);
        return pixels.length ? mainColours(pixels) : [];
    }
    /** The app's own: its accent, alone or with its second colours. */
    function appColours(pick) {
        const css = getComputedStyle(document.documentElement);
        const [accent, cyan, gold] = [['--vault-accent', '#b07cff'], ['--vault-cyan', '#4deeea'], ['--vault-gold', '#f0b94b']].map(([v, or]) => {
            const hex = /^#[0-9a-f]{6}$/i.test(css.getPropertyValue(v).trim()) ? css.getPropertyValue(v).trim() : or;
            return toLab(...[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
        });
        return [[accent], [accent, cyan], [accent, gold], [cyan, accent], [gold, accent]][Math.floor(pick * 5)];
    }
    /** Dark to light through two colours: v from 0 to 1. The lightness is the ramp's own, so every motif keeps its contrast. */
    function ramp(from, to) {
        const at = (c, L, k) => { const m = Math.min(1, 0.19 / (chroma(c) || 1)); return [L, c[1] * k * m, c[2] * k * m]; };
        const stops = [[0, at(from, 0.2, 0.45)], [0.4, at(from, 0.48, 1)], [0.75, at(to, 0.7, 0.95)], [1, at(to, 0.86, 0.6)]];
        return (v) => {
            v = Math.max(0, Math.min(1, v));
            const i = Math.max(1, stops.findIndex(([t]) => v <= t));
            const [[t0, a], [t1, b]] = [stops[i - 1], stops[i]], k = (v - t0) / (t1 - t0);
            return toCss(a.map((x, j) => x + (b[j] - x) * k));
        };
    }

    // ── generated: a motif drawn from a seed, in those colours ──
    function random(seed) {
        let s = seed >>> 0 || 1;
        return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    }
    const MOTIFS = [
        function rings(g, r, shade) {
            const x = SIZE * (0.2 + r() * 0.6), y = SIZE * (0.2 + r() * 0.6), step = 26 + r() * 30;
            for (let k = 22; k > 0; k--) { g.fillStyle = shade(k % 2 ? 0.25 + k / 50 : 0.75 - k / 60); g.beginPath(); g.arc(x, y, k * step, 0, 7); g.fill(); }
        },
        function waves(g, r, shade) {
            const step = 60, amp = 30 + r() * 50, ph = r() * 6;
            for (let k = 0; k < 10; k++) {
                g.fillStyle = shade(0.15 + k * 0.08);
                g.beginPath(); g.moveTo(0, SIZE);
                const y = (x) => k * 62 + Math.sin(x * 0.011 + ph + k * 0.7) * amp;
                g.lineTo(0, y(0));
                for (let x = 0; x < SIZE; x += step) g.quadraticCurveTo(x + step / 2, 2 * y(x + step / 2) - (y(x) + y(x + step)) / 2, x + step, y(x + step));
                g.lineTo(SIZE, SIZE); g.fill();
            }
        },
        function tiles(g, r, shade) {
            const n = 4 + Math.floor(r() * 4), s = SIZE / n;
            for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
                g.fillStyle = shade(0.2 + r() * 0.3); g.fillRect(x * s, y * s, s + 1, s + 1);
                g.fillStyle = shade(0.5 + r() * 0.4); g.beginPath();
                const q = Math.floor(r() * 4), cx = x * s + (q % 2) * s, cy = y * s + (q > 1 ? s : 0);
                g.moveTo(cx, cy); g.arc(cx, cy, s, [0, Math.PI / 2, -Math.PI / 2, Math.PI][q], [Math.PI / 2, Math.PI, 0, Math.PI * 1.5][q]); g.fill();
            }
        },
        function beams(g, r, shade) {
            const x = SIZE * r(), y = SIZE * (r() > 0.5 ? 1.05 : -0.05), n = 14 + Math.floor(r() * 10);
            for (let k = 0; k < n; k++) {
                g.fillStyle = shade(0.2 + ((k * 7) % n) / n * 0.65);
                const a = k / n * Math.PI * 2, b = (k + 1.02) / n * Math.PI * 2;
                g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 1500, y + Math.sin(a) * 1500); g.lineTo(x + Math.cos(b) * 1500, y + Math.sin(b) * 1500); g.fill();
            }
        },
        function hills(g, r, shade) {
            g.fillStyle = shade(0.85); g.beginPath(); g.arc(SIZE * (0.25 + r() * 0.5), SIZE * 0.36, 70 + r() * 50, 0, 7); g.fill();
            for (let k = 0; k < 5; k++) {
                g.fillStyle = shade(0.6 - k * 0.11); g.beginPath(); g.moveTo(0, SIZE);
                let y = SIZE * (0.45 + k * 0.11); g.lineTo(0, y);
                for (let x = 0; x < SIZE; x += 75) { const ny = SIZE * (0.4 + k * 0.12) + r() * 70; g.quadraticCurveTo(x + 37, (y + ny) / 2 - 30, x + 75, ny); y = ny; }
                g.lineTo(SIZE, SIZE); g.fill();
            }
        },
        function dots(g, r, shade) {
            const n = 9 + Math.floor(r() * 5), s = SIZE / n, fx = r() * SIZE, fy = r() * SIZE;
            for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
                const cx = (x + 0.5) * s, cy = (y + 0.5) * s, d = Math.hypot(cx - fx, cy - fy) / SIZE;
                g.fillStyle = shade(0.9 - d * 0.5); g.beginPath(); g.arc(cx, cy, s * Math.max(0.08, 0.5 - d * 0.4), 0, 7); g.fill();
            }
        },
        function bars(g, r, shade) {
            const n = 7 + Math.floor(r() * 6), w = SIZE / n;
            for (let k = 0; k < n; k++) {
                const top = SIZE * (0.2 + r() * 0.55);
                for (let j = 0; j < 4; j++) { const y = top + (SIZE - top) * j / 4; g.fillStyle = shade(0.35 + j * 0.16); g.fillRect(k * w, y, w + 1, SIZE - y); }
            }
        },
        function stripes(g, r, shade) {
            const w = 26 + r() * 50, lean = (r() > 0.5 ? 1 : -1) * SIZE * (0.4 + r() * 0.8);
            for (let x = -SIZE * 1.3, k = 0; x < SIZE * 2.4; x += w, k++) {
                g.fillStyle = shade([0.2, 0.45, 0.7, 0.35, 0.85][k % 5]);
                g.beginPath(); g.moveTo(x, 0); g.lineTo(x + w + 1, 0); g.lineTo(x + w + 1 + lean, SIZE); g.lineTo(x + lean, SIZE); g.fill();
            }
        },
        function triangles(g, r, shade) {
            const n = 4 + Math.floor(r() * 3), s = SIZE / n;
            for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
                const [X, Y] = [x * s, y * s], flip = r() > 0.5;
                for (const pts of flip ? [[X, Y, X + s, Y, X, Y + s], [X + s, Y, X + s, Y + s, X, Y + s]] : [[X, Y, X + s, Y, X + s, Y + s], [X, Y, X + s, Y + s, X, Y + s]]) {
                    g.fillStyle = shade(0.15 + r() * 0.75); g.beginPath(); g.moveTo(pts[0], pts[1]); g.lineTo(pts[2], pts[3]); g.lineTo(pts[4], pts[5]); g.fill();
                }
            }
        },
        function petals(g, r, shade) {
            const n = 6 + Math.floor(r() * 6), x = SIZE * (0.35 + r() * 0.3), y = SIZE * (0.35 + r() * 0.3);
            for (let ring = 3; ring > 0; ring--) for (let k = 0; k < n; k++) {
                const a = (k + (ring % 2) / 2) / n * Math.PI * 2, d = ring * 125, w = 1.1 / n * Math.PI;
                g.fillStyle = shade(0.95 - ring * 0.2 - (k % 2) * 0.08);
                g.beginPath(); g.moveTo(x, y);
                g.quadraticCurveTo(x + Math.cos(a - w) * d, y + Math.sin(a - w) * d, x + Math.cos(a) * d * 1.15, y + Math.sin(a) * d * 1.15);
                g.quadraticCurveTo(x + Math.cos(a + w) * d, y + Math.sin(a + w) * d, x, y); g.fill();
            }
        },
    ];
    /** Records a motif as SVG: the few canvas calls the motifs use. */
    function svgPen() {
        const out = [];
        let d = '', open = false;
        const f = (v) => Math.round(v * 10) / 10;
        return { out, fillStyle: '',
            beginPath() { d = ''; open = false; }, moveTo(x, y) { d += `M${f(x)} ${f(y)}`; open = true; }, lineTo(x, y) { d += `L${f(x)} ${f(y)}`; },
            quadraticCurveTo(a, b, x, y) { d += `Q${f(a)} ${f(b)} ${f(x)} ${f(y)}`; },
            arc(x, y, r, a, b) {
                if (b - a >= 6.28) { d += `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0`; return; }
                d += `${open ? 'L' : 'M'}${f(x + Math.cos(a) * r)} ${f(y + Math.sin(a) * r)}A${f(r)} ${f(r)} 0 ${b - a > Math.PI ? 1 : 0} 1 ${f(x + Math.cos(b) * r)} ${f(y + Math.sin(b) * r)}`;
            },
            fill() { out.push(`<path fill="${this.fillStyle}" d="${d}"/>`); },
            fillRect(x, y, w, h) { out.push(`<path fill="${this.fillStyle}" d="M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}z"/>`); } };
    }
    const drawn = new Map();
    /** The same generated cover as a CSS background (a small SVG), for the lists and cards. */
    function background(name) {
        if (!drawn.has(name)) {
            if (drawn.size > 500) drawn.clear();
            const pen = svgPen();
            paint(pen, name, 0);
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" preserveAspectRatio="xMidYMid slice">${pen.out.join('')}</svg>`;
            drawn.set(name, `background: url('data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29')}') center / cover;`);
        }
        return drawn.get(name);
    }
    /** A generated cover for `name`, in `colours` (else the app's); another `variant`, another motif and order of them. */
    function abstract(name, variant = 0, colours = []) {
        const c = canvas();
        paint(c.getContext('2d'), name, variant, colours);
        return c;
    }
    /** What a name and a variant always give: the same motif, in the same shape. */
    function drawnFrom(name, variant) {
        let seed = 2166136261;
        for (const ch of `${name}|${variant}`) { seed ^= ch.codePointAt(0); seed = Math.imul(seed, 16777619); }
        const r = random(seed);
        for (let i = 0; i < 4; i++) r();
        const pick = r();
        r();
        return { r, pick, motif: Math.floor(r() * MOTIFS.length) };
    }
    function paint(g, name, variant, colours = []) {
        const { r, pick, motif } = drawnFrom(name, variant);
        const two = colours.length ? [colours[variant % colours.length], colours[(variant + 1) % colours.length]] : appColours(pick);
        const shade = ramp(two[0], two[1] || two[0]);
        g.fillStyle = shade(0.08); g.fillRect(0, 0, SIZE, SIZE);
        // counted from the first variant's motif: ten in a row are ten different ones
        MOTIFS[((variant ? drawnFrom(name, 0).motif : motif) + variant) % MOTIFS.length](g, r, shade);
    }

    const shuffled = (list) => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    /** One picture per album among `items`. */
    function albumArts(items) {
        const out = new Map();
        for (const it of items) { const src = artUrl(it); const k = it.album ? albumKeyOf(it) : src; if (src && !out.has(k)) out.set(k, src); }
        return [...out.values()];
    }

    /** The picker: for a playlist, or any list whose cover can be chosen. */
    function pick({ key, name, items = [] }) {
        const songs = items.filter(i => i && !i.missing);
        const own = albumArts(songs);
        const artists = new Set(songs.map(i => normKey(artistText(i.artist))).filter(Boolean));
        const near = artists.size ? shuffled(albumArts(LIB.items.filter(i => artists.has(normKey(artistText(i.artist)))))) : [];
        const pictures = [...new Set([...own.slice(0, 12), ...near])].slice(0, 24);
        const chosen = Boolean((SETTINGS.playlistCovers || {})[key]);
        const back = showHtmlDialog(`<h3>Cover of “${escapeHtml(name)}”</h3>
            ${pictures.length ? '<h4 class="cv-head">From its artists</h4><div class="cv-grid" data-cv="pictures"></div>' : ''}
            ${pictures.length >= 4 ? '<h4 class="cv-head">Collage</h4><div class="cv-grid" data-cv="collages"></div>' : ''}
            <h4 class="cv-head">Generated</h4><div class="cv-grid" data-cv="abstracts"></div>
            <div class="row"><button class="btn" data-cv-do="more">${icon('refresh', 13)} Others</button><span class="grow"></span>
                ${chosen ? '<button class="btn" data-cv-do="reset">Automatic cover</button>' : ''}<button class="btn" data-cv-do="file">${icon('image', 13)} Your own picture…</button><button class="btn" data-cv-do="cancel">Cancel</button></div>`, 'dialog--wide cv-dialog', { closeButton: false });
        let busy = false;
        const use = async (make) => {
            if (busy) return;
            busy = true;
            back.classList.add('is-busy');
            try { if (await Tracks.useCover(key, await make())) back.remove(); }
            catch (e) { showToast(`The cover could not be made: ${e.message}`, 'error'); }
            busy = false;
            back.classList.remove('is-busy');
        };
        const asPicture = async (c) => ({ data: await toBase64(await toBlob(c)) });
        const tile = (box, content, label, make) => {
            const b = document.createElement('button');
            b.className = 'cv-tile';
            b.setAttribute('aria-label', label);
            b.append(content);
            b.onclick = () => use(make);
            box.append(b);
        };
        // the generated ones wait for the colours of its own covers
        const colours = palette(own.length ? own : near).catch(() => []);
        let round = 0;
        const draw = async () => {
            const box = (n) => { const d = back.querySelector(`[data-cv="${n}"]`); if (d) d.innerHTML = ''; return d; };
            const p = box('pictures'), c = box('collages'), a = box('abstracts');
            const show = round ? shuffled(pictures) : pictures;
            if (p) show.slice(0, 12).forEach((src, i) => {
                const img = document.createElement('img');
                img.src = src; img.alt = ''; img.loading = 'lazy';
                img.onerror = () => img.closest('.cv-tile') && img.closest('.cv-tile').remove();
                tile(p, img, `Picture ${i + 1}`, async () => { const cv = canvas(); square(cv.getContext('2d'), await loadImage(src), 0, 0, SIZE); return asPicture(cv); });
            });
            if (c) for (let i = 0; i < 6; i++) {
                const four = i === 0 && !round && own.length >= 4 ? own.slice(0, 4) : shuffled(own.length >= 8 ? own : pictures).slice(0, 4);
                const d = document.createElement('div');
                d.className = 'mt-cover mt-cover--collage';
                d.innerHTML = four.map(s => `<img src="${escapeHtml(s)}" alt="">`).join('');
                tile(c, d, `Collage ${i + 1}`, async () => asPicture(await collage(four)));
            }
            const now = round, found = await colours;
            if (now !== round) return;                       // "Others" was pressed meanwhile
            for (let i = 0; i < 6; i++) {
                const cv = abstract(name, now * 6 + i, found);
                tile(a, cv, `Generated cover ${i + 1}`, () => asPicture(cv));
            }
        };
        draw();
        back.addEventListener('click', (e) => {
            const act = e.target.closest('[data-cv-do]');
            if (!act) return;
            const what = act.dataset.cvDo;
            if (what === 'more') { round++; draw(); }
            else if (what === 'cancel') back.remove();
            else if (what === 'reset') { back.remove(); Tracks.removeCover(key); }
            else if (what === 'file') use(async () => { const pic = await window.vm.pickImageData(); if (pic && pic.error) throw new Error(pic.error); return pic; });
        });
    }

    // ── Download cover art ──
    /** Saves the cover shown for a playlist, an album or a release: `src` a picture's address (a release not here). */
    async function download({ key = null, name, items = [], src = null }) {
        try {
            let blob = null;
            const chosen = key && Tracks.chosenCover(key);
            const arts = src ? [] : albumArts(items.filter(i => i && !i.missing));
            const one = chosen || src || (arts.length && arts.length < 4 ? arts[0] : null);
            if (one && !/^file:/.test(one)) {
                // the file itself when it can be had (its full size), else its pixels
                blob = await fetch(one).then(r => (r.ok ? r.blob() : null)).catch(() => null);
                if (!blob) { const img = await loadImage(one); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); blob = await toBlob(c); }
            } else blob = await toBlob(arts.length >= 4 ? await collage(arts) : abstract(name));
            const ext = { 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' }[blob.type] || 'jpg';
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${String(name || 'cover').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'cover'}.${ext}`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        } catch (e) { showToast(`The cover could not be downloaded: ${e.message}`, 'error'); }
    }
    const menuEntry = (what) => ({ label: 'Download cover art', icon: 'image', onClick: () => download(what) });

    window.Covers = { pick, download, menuEntry, background, mainColours, ramp };
})();
