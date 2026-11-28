/* Shared helpers: DOM, formatting, the server API, toasts and dialogs. */
(function () {
    window.el = (id) => document.getElementById(id);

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

    window.normKey = (v) => String(v || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
        .replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

    // ── The vault-music API ──
    window.api = async (path, { method = 'GET', body = null, timeout = 30000 } = {}) => {
        const res = await fetch(window.SERVER + path, {
            method,
            headers: body ? { 'content-type': 'application/json' } : {},
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(timeout),
        });
        const text = await res.text();
        let data;
        try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
    window.showPromptDialog = (title, value = '') => dialog({ title, input: value });
    window.showConfirmDialog = (body, title = 'Are you sure?', okLabel = 'OK', danger = false) =>
        dialog({ title, body, okLabel, danger }).then(v => v === true);

    /** A small menu at the pointer: items are { label, onClick, danger?, accent?, check? } or 'sep'. */
    window.showMenu = (ev, items, id = 'ctx-menu') => {
        ev.preventDefault();
        ev.stopPropagation();
        const old = el(id);
        if (old) old.remove();
        const menu = document.createElement('div');
        menu.id = id;
        menu.className = 'mt-menu';
        menu.style.left = `${Math.min(ev.clientX, window.innerWidth - 230)}px`;
        menu.style.top = `${Math.max(8, Math.min(ev.clientY, window.innerHeight - 40 - items.length * 30))}px`;
        for (const it of items) {
            if (it === 'sep') { const s = document.createElement('div'); s.className = 'mt-menu__sep'; menu.appendChild(s); continue; }
            if (it.none) { const s = document.createElement('div'); s.className = 'mt-menu__none'; s.textContent = it.none; menu.appendChild(s); continue; }
            const r = document.createElement('div');
            r.className = 'mt-menu__item' + (it.danger ? ' is-danger' : '') + (it.accent ? ' is-accent' : '');
            r.innerHTML = (it.check !== undefined ? `<span class="mt-menu__check">${it.check ? '✓' : ''}</span>` : '') + `<span>${escapeHtml(it.label)}</span>`;
            r.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!it.keepOpen) menu.remove();
                it.onClick(r);
            });
            menu.appendChild(r);
        }
        document.body.appendChild(menu);
        setTimeout(() => {
            const close = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', close); } };
            document.addEventListener('mousedown', close);
        }, 0);
        return menu;
    };
})();
