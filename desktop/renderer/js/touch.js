/**
 * Phones and tablets (docs/PLAN-20261206-WEB-REDESIGN.md, step 3): the web app's touch layout, with touch.css.
 * Loaded by the web app only (src/routes/web-app.js); the desktop app's window never gets it.
 *
 *   phone (< 768 px)   a header (menu, search), the views, a mini player, the tab bar; the sidebar is a drawer; the
 *                      mini player opens Now Playing full screen; the queue and lyrics are sheets over it
 *   tablet             the sidebar starts collapsed to icons (until the person expands it)
 *   touch              a tap on a song plays it (a double click on the desktop); a long press opens the menu a right
 *                      click opens (iOS sends no contextmenu on a long press)
 */
(function () {
    const phone = window.matchMedia('(max-width: 767.98px)');
    const tablet = window.matchMedia('(min-width: 768px) and (max-width: 1100px)');
    const coarse = window.matchMedia('(pointer: coarse)');
    const $ = (id) => document.getElementById(id);
    const TABS = [
        { view: 'listen', icon: 'home', label: 'Listen' },
        { view: 'songs', icon: 'music', label: 'Library' },
        { view: 'for_you', icon: 'sparkle', label: 'For You' },
        { view: 'requests', icon: 'inbox', label: 'Requests' },
        { view: null, icon: 'menu', label: 'More' },
    ];

    function build() {
        const app = $('app');
        // the phone's header: the drawer's button and the search box (moved here from the sidebar while on a phone)
        const header = document.createElement('div');
        header.id = 'm-header';
        header.innerHTML = '<button id="m-menu" class="icon-btn" title="Menu" aria-label="Menu"></button><div id="m-search-slot"></div>';
        app.insertBefore(header, $('audio-main'));
        const tabs = document.createElement('nav');
        tabs.id = 'm-tabs';
        tabs.innerHTML = TABS.map((t, i) => `<button data-tab="${i}" aria-label="${t.label}" ${t.view ? `data-view="${t.view}"` : ''}><span class="m-tab__icon"></span><span>${t.label}</span></button>`).join('');
        app.appendChild(tabs);
        const scrim = document.createElement('div');
        scrim.id = 'm-scrim';
        app.appendChild(scrim);
        // Now Playing's own buttons: close it, and the song's menu
        const close = document.createElement('button');
        close.id = 'm-np-close';
        close.className = 'bar-btn';
        close.title = 'Close';
        const more = document.createElement('button');
        more.id = 'm-np-more';
        more.className = 'bar-btn';
        more.title = "The song's menu";
        $('audio-bottom-bar').append(close, more);

        if (window.icon) {
            $('m-menu').innerHTML = icon('menu', 20);
            tabs.querySelectorAll('button').forEach((b, i) => { b.querySelector('.m-tab__icon').innerHTML = icon(TABS[i].icon, 20); });
            close.innerHTML = icon('chevron-down', 22);
            more.innerHTML = icon('more-h', 20);
        }

        $('m-menu').addEventListener('click', () => setDrawer(true));
        scrim.addEventListener('click', () => { setDrawer(false); closeSheets(); });
        tabs.addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            if (!b.dataset.view) return setDrawer(!document.body.classList.contains('m-nav-open'));
            setNowPlaying(false);
            setDrawer(false);
            App.go(b.dataset.view);
        });
        // a view chosen in the drawer closes it
        $('nav').addEventListener('click', (e) => { if (e.target.closest('.nav-item, .mt-side')) setDrawer(false); });
        // the mini player opens Now Playing (its own buttons keep their jobs)
        $('audio-bottom-bar').addEventListener('click', (e) => {
            if (!phone.matches || document.body.classList.contains('m-np-open')) return;
            if (e.target.closest('button, a, input, #audio-bar-progress-track')) return;
            setNowPlaying(true);
        });
        close.addEventListener('click', () => setNowPlaying(false));
        more.addEventListener('click', (e) => {
            const lcd = $('audio-bar-lcd');
            const r = more.getBoundingClientRect();
            lcd.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom }));
        });
        // the title, artist and album links leave Now Playing (and the queue or lyrics over it) for their view
        ['audio-bar-title', 'audio-bar-album'].forEach(id => $(id).addEventListener('click', () => setNowPlaying(false)));
        window.addEventListener('vault-music-go', () => { closeSheets(); setNowPlaying(false); });
    }

    function setDrawer(open) { document.body.classList.toggle('m-nav-open', open && phone.matches); }
    function setNowPlaying(open) {
        document.body.classList.toggle('m-np-open', open && phone.matches);
        if (!open) closeSheets();
    }
    function closeSheets() {
        // the queue and lyrics panels toggle with their buttons; a tap outside (the scrim) closes them too
        for (const id of ['queue-panel', 'lyrics-panel']) {
            const p = $(id);
            if (p && !p.hidden) (id === 'queue-panel' ? $('audio-bar-queue') : $('audio-bar-lyrics')).click();
        }
    }

    /** The search box lives in the header on a phone, in the sidebar otherwise. */
    function placeSearch() {
        const box = document.querySelector('.nav-search');
        if (!box) return;
        const slot = $('m-search-slot');
        if (phone.matches && box.parentElement !== slot) slot.appendChild(box);
        else if (!phone.matches && box.parentElement === slot) $('nav').insertBefore(box, $('nav-items'));
    }
    function currentTab() {
        const view = (window.App && App.currentKey && App.currentKey()) || '';
        document.querySelectorAll('#m-tabs button[data-view]').forEach(b => {
            const v = b.dataset.view;
            b.classList.toggle('is-active', v === view || (v === 'songs' && /^(all|songs|artists|albums|playlists|recent_playlists|favorites|offline|album:|rel:|artist:|artist-songs:|pl:|apple:)/.test(view)));
        });
    }
    function layout() {
        placeSearch();
        if (!phone.matches) { setDrawer(false); setNowPlaying(false); }
        // a tablet starts with the sidebar as icons, unless the person chose (Ctrl+B or its button)
        if (tablet.matches && window.SETTINGS && SETTINGS.navCollapsed === undefined) document.body.classList.add('nav-collapsed');
        document.body.classList.toggle('is-touch', coarse.matches);
    }

    // ── touch: a tap plays a song, a long press opens its menu ──
    let press = null;
    let lastLongPress = 0;
    // Android sends its own contextmenu on a long press too: the one just after ours is dropped (one menu, not two)
    function onNativeMenu(e) {
        if (e.isTrusted && Date.now() - lastLongPress < 1000) { e.preventDefault(); e.stopImmediatePropagation(); }
    }
    function onTouchStart(e) {
        if (e.touches.length !== 1) { press = null; return; }
        const t = e.touches[0];
        const target = e.target;
        press = { x: t.clientX, y: t.clientY, target, fired: false };
        press.timer = setTimeout(() => {
            if (!press) return;
            press.fired = true;
            lastLongPress = Date.now();
            if (navigator.vibrate) navigator.vibrate(10);
            target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: press.x, clientY: press.y }));
        }, 480);
    }
    function onTouchMove(e) {
        if (!press) return;
        const t = e.touches[0];
        if (Math.abs(t.clientX - press.x) > 10 || Math.abs(t.clientY - press.y) > 10) { clearTimeout(press.timer); press = null; }
    }
    function onTouchEnd(e) {
        if (!press) return;
        clearTimeout(press.timer);
        if (press.fired) e.preventDefault();          // the long press opened a menu: no click after it
        press = null;
    }
    // a tap on a song (not on its links or buttons) plays it: the desktop's double click
    function onClick(e) {
        if (!coarse.matches) return;
        const row = e.target.closest('.audio-track-row, .aa-row');
        if (!row || e.target.closest('a, button, input')) return;
        row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    }

    /**
     * Requests, Downloads, Catalog Matching and the other management tables: each cell gets its column's header as
     * data-label, and the table the class m-cards; touch.css shows such a table as cards on a phone.
     */
    let labelQueued = false;
    function labelTables() {
        labelQueued = false;
        for (const t of $('view').querySelectorAll('table.table')) {
            const heads = [...t.querySelectorAll(':scope > thead th')].map(th => th.textContent.trim());
            if (!heads.length) continue;
            t.classList.add('m-cards');
            for (const tr of t.querySelectorAll(':scope > tbody > tr')) {
                if (tr.dataset.mLabelled) continue;
                tr.dataset.mLabelled = '1';
                [...tr.children].forEach((td, i) => { if (heads[i]) td.dataset.label = heads[i]; });
            }
        }
    }
    function queueLabels() {
        if (labelQueued) return;
        labelQueued = true;
        requestAnimationFrame(labelTables);
    }

    function init() {
        build();
        layout();
        currentTab();
        [phone, tablet, coarse].forEach(m => m.addEventListener('change', layout));
        document.addEventListener('touchstart', onTouchStart, { passive: true });
        document.addEventListener('touchmove', onTouchMove, { passive: true });
        document.addEventListener('touchend', onTouchEnd);
        document.addEventListener('touchcancel', () => { if (press) clearTimeout(press.timer); press = null; });
        document.addEventListener('click', onClick);
        window.addEventListener('contextmenu', onNativeMenu, true);
        // the views change through App.go / App.open (and back / forward): the tab bar follows
        const view = $('view');
        new MutationObserver(currentTab).observe(view, { childList: true });
        new MutationObserver(queueLabels).observe(view, { childList: true, subtree: true });
        // a queue or lyrics sheet open: the scrim behind it closes it
        const sheets = () => document.body.classList.toggle('m-sheet-open', phone.matches && ['queue-panel', 'lyrics-panel'].some(id => $(id) && !$(id).hidden));
        ['queue-panel', 'lyrics-panel'].forEach(id => $(id) && new MutationObserver(sheets).observe($(id), { attributes: true, attributeFilter: ['hidden'] }));
        window.addEventListener('popstate', () => setTimeout(currentTab, 0));
        // the settings arrive after start-up (the tablet's default sidebar needs them)
        setTimeout(layout, 1500);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
