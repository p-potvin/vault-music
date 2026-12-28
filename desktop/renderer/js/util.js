/* Shared helpers: DOM, formatting, the server API, toasts and dialogs. */
(function () {
    window.el = (id) => document.getElementById(id);

    // ── vaultsqware icons (js/icons.js): <x data-icon="name" data-size="16"> is filled in by applyIcons ──
    window.icon = (name, size = 16, cls = '') => (window.ICON ? window.ICON(name, size, cls) : '');
    window.applyIcons = (root = document) => {
        root.querySelectorAll('[data-icon]').forEach((n) => {
            const name = n.dataset.icon;
            if (n.dataset.iconShown === name) return;
            const keep = [...n.childNodes].filter(c => c.nodeType === 1 && !c.classList.contains('vwi'));
            n.innerHTML = icon(name, parseInt(n.dataset.size, 10) || 16);
            keep.forEach(c => n.appendChild(c));            // e.g. the repeat-one badge
            n.dataset.iconShown = name;
        });
    };
    /** Swaps an element's icon (play / pause, volume levels, maximize / restore). */
    window.setIcon = (node, name) => {
        if (!node) return;
        node.dataset.icon = name;
        applyIcons(node.parentNode || document);
    };

    window.escapeHtml = (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    /** A local path as a file:// URL (each segment encoded: '#', '?', '%' are legal in file names). */
    window.fileUrl = (p) => {
        if (!p) return '';
        if (/^(https?|file|data|blob):/i.test(p)) return p;
        const parts = String(p).replace(/\\/g, '/').split('/');
        return 'file:///' + parts.map((seg, i) => (i === 0 && /^[a-z]:$/i.test(seg)) ? seg : encodeURIComponent(seg)).join('/');
    };

    window.formatDuration = (secs) => {
        const s = Math.max(0, Math.floor(Number(secs) || 0));
        const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
        return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
    };

    window.formatBytes = (n) => {
        const v = Number(n) || 0;
        if (v < 1024) return `${v} B`;
        const units = ['KB', 'MB', 'GB', 'TB'];
        let x = v / 1024, i = 0;
        while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
        return `${x.toFixed(x < 10 ? 1 : 0)} ${units[i]}`;
    };

    // src/services/names.js nameKey (phase 6: "$" as "s", "&" as "and", every script kept), brackets dropped too
    window.normKey = (v) => String(v || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase()
        .replace(/\([^()]*\)|\[[^[\]]*\]/g, ' ').replace(/\$/g, 's')
        .replace(/\s+/g, ' ').replace(/ ?& ?/g, ' and ').replace(/ ['’‘]?n['’‘]? /g, ' and ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

    // The focus ring is for the keyboard: a button clicked with the mouse keeps the focus, and Chromium then draws the
    // ring at the next key pressed (Space, a shortcut). body.by-keyboard says Tab moved the focus (style.css).
    window.addEventListener('keydown', (e) => { if (e.key === 'Tab') document.body.classList.add('by-keyboard'); }, true);
    window.addEventListener('pointerdown', () => document.body.classList.remove('by-keyboard'), true);

    /** One signal that aborts when either does (AbortSignal.any, which older phones lack). */
    function either(a, b) {
        const c = new AbortController();
        for (const s of [a, b]) {
            if (s.aborted) c.abort(s.reason);
            else s.addEventListener('abort', () => c.abort(s.reason), { once: true });
        }
        return c.signal;
    }

    // ── Artists shown one way: "A, B", each a link to its own page (src/services/artist-names.js says who a credit is) ──
    // For display and for finding an artist's songs: requests and matching use the name as the file has it.
    const JOINED = /[,;&/]|\b(?:feat|ft|featuring|with|and)\b/i;
    const credits = new Map();           // a name as written -> its artists
    const asked = new Set();             // names the server was asked about already
    /** The artists of a credit, one by one; a name nobody could take apart is one. */
    window.artistsOf = (name) => {
        if (!name) return [];
        const list = credits.get(name) || (name.includes(';') ? name.split(';').map(s => s.trim()).filter(Boolean) : null);
        return list && list.length ? list : [name];
    };
    window.artistText = (name) => (name ? artistsOf(name).join(', ') : name || '');
    /** Who the names are, as they came with the library ({ name: [artist, …] }). */
    window.knowArtists = (known) => { for (const [name, list] of Object.entries(known || {})) credits.set(name, list); };
    /** Asks for the names not known yet; true when some are shown differently now. */
    window.learnArtists = async (names) => {
        const ask = [...new Set(names)].filter(n => n && JOINED.test(n) && !credits.has(n) && !asked.has(n));
        let changed = false;
        for (let i = 0; i < ask.length; i += 2000) {
            const part = ask.slice(i, i + 2000);
            part.forEach(n => asked.add(n));
            try {
                const d = await api('/api/v1/app/artist-names', { method: 'POST', body: { names: part }, timeout: 60000 });
                // a server from before 1.58.0 only says how each name is shown
                const got = d.credits || Object.fromEntries(Object.entries(d.names || {}).map(([n, shown]) => [n, [shown]]));
                for (const [name, list] of Object.entries(got)) { credits.set(name, list); changed = true; }
            } catch (e) { part.forEach(n => asked.delete(n)); throw e; }
        }
        return changed;
    };

    const goTo = (key, text, title) => `<a class="go" href="#" draggable="false" data-go="${escapeHtml(key)}" title="${escapeHtml(title)}">${escapeHtml(text)}</a>`;
    const linksOf = (name) => artistsOf(name).map(a => goTo(`artist:${a}`, a, `Go to ${a}`)).join(', ');
    /** A credit as links, each artist its own; `names`: a credit as written, or a list of artists. */
    window.artistLinks = (names, empty = '') => {
        const list = (Array.isArray(names) ? names : [names]).filter(Boolean);
        if (!list.length) return escapeHtml(empty);
        return list.map(name => {
            if (/^(unknown|various) artists?$/i.test(name)) return escapeHtml(name);
            if (!credits.has(name) && !asked.has(name) && JOINED.test(name)) learnSoon(name);
            return `<span class="credit" data-credit="${escapeHtml(name)}">${linksOf(name)}</span>`;
        }).join(', ');
    };
    /** A song's album as a link. */
    window.albumLink = (item) => (item && item.album ? goTo(`album:${albumKeyOf(item)}`, item.album, `Go to the album "${item.album}"`) : '');

    // names drawn before anyone said who they are (songs of the catalog): asked for together, then drawn again in place
    let soon = null;
    function learnSoon(name) {
        if (soon) { soon.add(name); return; }
        soon = new Set([name]);
        setTimeout(async () => {
            const names = [...soon];
            soon = null;
            try { if (!(await learnArtists(names))) return; } catch (_) { return; }        // asked again the next time they are drawn
            document.querySelectorAll('.credit').forEach(n => { if (names.includes(n.dataset.credit) && credits.has(n.dataset.credit)) n.innerHTML = linksOf(n.dataset.credit); });
        }, 150);
    }

    // one listener for every such link, before the row or card it is on: following it neither plays nor opens that
    const linkAt = (e) => e.target.closest && e.target.closest('a.go[data-go]');
    document.addEventListener('click', (e) => {
        const a = linkAt(e);
        if (!a) return;
        e.preventDefault();
        e.stopPropagation();
        window.dispatchEvent(new CustomEvent('vault-music-go'));
        App.open(a.dataset.go);
    }, true);
    document.addEventListener('dblclick', (e) => { if (linkAt(e)) e.stopPropagation(); }, true);

    // ── The vault-music API ──
    window.api = async (path, { method = 'GET', body = null, timeout = 30000, signal = null, headers = {} } = {}) => {
        const res = await fetch(window.SERVER + path, {
            method,
            headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
            body: body ? JSON.stringify(body) : undefined,
            signal: signal ? either(signal, AbortSignal.timeout(timeout)) : AbortSignal.timeout(timeout),
        });
        const text = await res.text();
        let data;
        try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
        if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
        // songs the answer names that are on the server but not in the user's library: they play, marked as such
        if (data && Array.isArray(data.here) && window.LIB && LIB.adopt) LIB.adopt(data.here);
        // a request for a song that was there already: it is the user's now
        if (data && data.inLibrary && Array.isArray(data.promoted) && window.LIB && LIB.keep) LIB.keep(data.promoted.map(p => p.id), { asked: true });
        return data;
    };

    // ── Toasts ──
    window.showToast = (msg, kind = 'info') => {
        const t = document.createElement('div');
        t.className = `toast toast--${kind}`;
        t.textContent = msg;
        el('toast-root').appendChild(t);
        setTimeout(() => t.remove(), kind === 'error' ? 6000 : 3200);
    };

    // ── Dialogs ──
    function dialog({ title, body = '', input = null, okLabel = 'OK', danger = false, cancel = true }) {
        return new Promise((resolve) => {
            const back = document.createElement('div');
            back.className = 'dialog-backdrop';
            back.innerHTML = `<div class="dialog" role="dialog" aria-modal="true">
                <h3>${escapeHtml(title)}</h3>
                ${body ? `<p>${escapeHtml(body)}</p>` : ''}
                ${input !== null ? `<input class="input" id="dlg-input" value="${escapeHtml(input)}">` : ''}
                <div class="row">
                    ${cancel ? '<button class="btn" data-a="cancel">Cancel</button>' : ''}
                    <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-a="ok">${escapeHtml(okLabel)}</button>
                </div></div>`;
            const done = (ok) => {
                const v = input !== null ? back.querySelector('#dlg-input').value : true;
                back.remove();
                resolve(ok ? v : null);
            };
            back.addEventListener('click', (e) => {
                if (e.target === back) done(false);
                const a = e.target.dataset && e.target.dataset.a;
                if (a) done(a === 'ok');
            });
            back.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') done(true);
                if (e.key === 'Escape') done(false);
            });
            el('dialog-root').appendChild(back);
            const focus = back.querySelector('#dlg-input') || back.querySelector('[data-a="ok"]');
            focus.focus();
            if (focus.select) focus.select();
        });
    }
    /** A read-only dialog of trusted HTML (built with escapeHtml), closed by its button, Escape or the backdrop. */
    window.showHtmlDialog = (html, className = '', { closeButton = true, dismissable = true } = {}) => {
        const back = document.createElement('div');
        back.className = 'dialog-backdrop';
        back.innerHTML = `<div class="dialog ${className}" role="dialog" aria-modal="true" tabindex="-1">${html}
            ${closeButton ? '<div class="row"><button class="btn btn-primary" data-a="close">Close</button></div>' : ''}</div>`;
        const close = () => back.remove();
        back.addEventListener('click', (e) => {
            if ((dismissable && e.target === back) || (e.target.dataset && e.target.dataset.a === 'close')) close();
        });
        if (dismissable) back.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
        el('dialog-root').appendChild(back);
        back.querySelector('.dialog').focus();
        return back;
    };

    window.showPromptDialog = (title, value = '') => dialog({ title, input: value });
    window.showConfirmDialog = (body, title = 'Are you sure?', okLabel = 'OK', danger = false) =>
        dialog({ title, body, okLabel, danger }).then(v => v === true);

    /** Keeps a menu inside the window: at (x, y), moved left / up as far as it needs. */
    function placeMenu(menu, x, y, altX = null) {
        const w = menu.offsetWidth, h = menu.offsetHeight;
        let left = x;
        if (left + w > window.innerWidth - 8) left = altX !== null ? altX - w : window.innerWidth - 8 - w;
        menu.style.left = `${Math.max(8, left)}px`;
        menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 8 - h))}px`;
    }

    /** The rows of a menu; an item with `submenu` (items, or a function giving them) opens it on hover. */
    function fillMenu(menu, items, root) {
        for (const it of items) {
            if (it === 'sep') { const s = document.createElement('div'); s.className = 'mt-menu__sep'; menu.appendChild(s); continue; }
            if (it.none) { const s = document.createElement('div'); s.className = 'mt-menu__none'; s.textContent = it.none; menu.appendChild(s); continue; }
            if (it.heading) { const s = document.createElement('div'); s.className = 'mt-menu__heading'; s.textContent = it.heading; menu.appendChild(s); continue; }
            const r = document.createElement('div');
            r.className = 'mt-menu__item' + (it.danger ? ' is-danger' : '') + (it.accent ? ' is-accent' : '') + (it.submenu ? ' has-sub' : '');
            r.innerHTML = (it.check !== undefined ? `<span class="mt-menu__check">${it.check ? icon('check', 13) : ''}</span>` : '')
                + (it.icon ? `<span class="mt-menu__icon">${icon(it.icon, 14)}</span>` : '')
                + `<span class="mt-menu__label">${escapeHtml(it.label)}</span>` + (it.submenu ? `<span class="mt-menu__arrow">${icon('chevron-right', 12)}</span>` : '');
            if (it.submenu) {
                r.addEventListener('mouseenter', () => openSub(menu, r, it.submenu, root));
                r.addEventListener('click', (e) => { e.stopPropagation(); openSub(menu, r, it.submenu, root); });
            } else {
                // hovering a plain row closes a submenu its menu has open
                r.addEventListener('mouseenter', () => { const s = menu.querySelector(':scope > .mt-menu--sub'); if (s) s.remove(); });
                r.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (!it.keepOpen) root.remove();
                    it.onClick(r);
                });
            }
            menu.appendChild(r);
        }
    }

    function openSub(menu, row, submenu, root) {
        const old = menu.querySelector(':scope > .mt-menu--sub');
        if (old && old._row === row) return;
        if (old) old.remove();
        const sub = document.createElement('div');
        sub.className = 'mt-menu mt-menu--sub';
        sub._row = row;
        fillMenu(sub, typeof submenu === 'function' ? submenu() : submenu, root);
        menu.appendChild(sub);          // inside the menu: a click in it is not "outside"
        const rect = row.getBoundingClientRect();
        placeMenu(sub, rect.right + 2, rect.top - 4, rect.left - 2);
    }

    /**
     * A small menu at the pointer: items are { label, onClick, danger?, accent?, check?, submenu? }, 'sep',
     * { heading } or { none }.
     */
    window.showMenu = (ev, items, id = 'ctx-menu') => {
        ev.preventDefault();
        ev.stopPropagation();
        const old = el(id);
        if (old) old.remove();
        const menu = document.createElement('div');
        menu.id = id;
        menu.className = 'mt-menu';
        fillMenu(menu, items, menu);
        document.body.appendChild(menu);
        placeMenu(menu, ev.clientX, ev.clientY);
        setTimeout(() => {
            // the window losing the focus closes it too; the title bar takes clicks while a menu is open (style.css)
            const close = (e) => {
                if (e.type === 'mousedown' && menu.contains(e.target)) return;
                menu.remove();
                document.removeEventListener('mousedown', close);
                window.removeEventListener('blur', close);
            };
            document.addEventListener('mousedown', close);
            window.addEventListener('blur', close);
        }, 0);
        return menu;
    };
})();
