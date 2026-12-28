/* The app's own tooltips, as in vault-hub (michael, Mon 28 Dec 2026), for every element with a title: nothing to add to
   one. While the mouse is on it the title is set aside, so Windows draws none, and it is put back when the mouse leaves.
   A shortcut in brackets at the end is drawn as a key; a text the element already shows in full is not repeated. */
(function () {
    const WAIT_MS = 450;
    const KEY = /^([^\n]+) \((\S|Space|Esc|Del|(?:Ctrl|Alt|Shift)\+\w+)\)$/;
    let cur = null;                  // { el, text, named } the element the mouse is on
    let box = null;
    let timer = 0;
    let x = 0;

    const cutOff = (el) => [el, ...el.querySelectorAll('*')].some(n => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'visible');
    const watch = new MutationObserver(() => {             // its text changed under the mouse ("Shuffle: On")
        if (!cur || !cur.el.hasAttribute('title')) return;
        cur.text = cur.el.getAttribute('title');
        setAside();
        if (!box) return;
        if (cur.text.trim()) show(); else hide();
    });
    function setAside() {
        const { el } = cur;
        if (!el.hasAttribute('aria-label') && !el.textContent.trim() && cur.text) { el.setAttribute('aria-label', cur.text); cur.named = true; }
        else if (cur.named) el.setAttribute('aria-label', cur.text);
        el.removeAttribute('title');
        watch.takeRecords();
    }
    function hide() {
        clearTimeout(timer);
        if (box) { box.remove(); box = null; }
    }
    function leave() {
        hide();
        if (!cur) return;
        watch.disconnect();
        if (!cur.el.hasAttribute('title')) cur.el.setAttribute('title', cur.text);
        if (cur.named) cur.el.removeAttribute('aria-label');
        cur = null;
    }
    function enter(el) {
        if (cur && cur.el === el) return;
        leave();
        if (!el) return;
        cur = { el, text: el.getAttribute('title') || '', named: false };
        if (!cur.text.trim()) return;
        setAside();
        watch.observe(el, { attributes: true, attributeFilter: ['title'] });
        timer = setTimeout(show, WAIT_MS);
    }
    function show() {
        if (box) { box.remove(); box = null; }
        const { el } = cur || {};
        const text = cur ? cur.text.trim() : '';
        if (!text || !el.isConnected || (el.textContent.trim() === text && !cutOff(el))) return;
        box = document.createElement('div');
        box.className = 'tip';
        box.setAttribute('role', 'tooltip');
        const k = KEY.exec(text);
        box.textContent = k ? k[1] : text;
        if (k) { const key = document.createElement('kbd'); key.textContent = k[2]; box.append(key); }
        (document.fullscreenElement || document.body).append(box);
        const r = el.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
        const mid = r.width > 320 ? x : r.left + r.width / 2;               // a whole row: where the mouse is
        box.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, mid - w / 2))}px`;
        box.style.top = `${r.top - h - 8 >= 8 ? r.top - h - 8 : Math.min(innerHeight - h - 8, r.bottom + 8)}px`;
    }

    // a finger has nothing to hover with
    if (!window.matchMedia('(hover: hover)').matches) return;
    /** The nearest element with a title; the one the mouse is on already has lost its own for now. */
    const titled = (n) => { for (; n && n.nodeType === 1; n = n.parentElement) if ((cur && n === cur.el) || n.hasAttribute('title')) return n; return null; };
    document.addEventListener('mouseover', (e) => enter(titled(e.target)));
    document.addEventListener('mousemove', (e) => { x = e.clientX; }, { passive: true });
    document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) leave(); });
    window.addEventListener('blur', leave);
    for (const k of ['mousedown', 'keydown', 'scroll', 'wheel', 'dragstart']) window.addEventListener(k, hide, { capture: true, passive: true });
    setInterval(() => { if (cur && !cur.el.isConnected) leave(); }, 500);      // the list was drawn again under the mouse
})();
