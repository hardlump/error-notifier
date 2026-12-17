// popup.js
(function () {
    'use strict';

    const { DEFAULTS, TYPE_META, mergeConfig, siteToMatches, formatReport } = self.NotifierShared;
    const $ = (id) => document.getElementById(id);

    const CATCH_LABELS = [
        ['jsErrors', 'JS-ошибки (uncaught)'],
        ['promises', 'Необработанные Promise'],
        ['consoleError', 'console.error'],
        ['consoleWarn', 'console.warn'],
        ['consoleAssert', 'console.assert'],
        ['fetch', 'fetch: 4xx/5xx и сетевые ошибки'],
        ['xhr', 'XHR: 4xx/5xx и сетевые ошибки'],
        ['resources', 'Загрузка ресурсов (img, script, css)'],
        ['websocket', 'WebSocket'],
        ['csp', 'Нарушения CSP'],
        ['slowRequests', 'Медленные запросы'],
    ];

    const GROUPS = [
        ['all', 'Все'],
        ['js', 'JS'],
        ['console', 'Консоль'],
        ['net', 'Сеть'],
        ['resource', 'Ресурсы'],
        ['csp', 'CSP'],
    ];

    const ICON_COPY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>';
    const ICON_OK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8.5l3 3 7-7"/></svg>';
    const ICON_TRASH = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>';

    const ICON_MINUS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3.5 8h9"/></svg>';
    const ICON_PLUS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3.5 8h9M8 3.5v9"/></svg>';
    const ICON_CHEVRON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>';

    let config = mergeConfig({});
    let tab = null;
    let entries = [];
    let group = 'all';
    let query = '';
    const openSigs = new Set();

    const el = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    };

    // ------------------------------------------------------------
    // Свои контролы вместо стандартных
    // ------------------------------------------------------------

    // input[type=number] → [−] [значение] [+]
    function enhanceNumber(input) {
        const wrap = el('div', 'stepper');
        input.before(wrap);
        const mk = (icon, label) => {
            const b = el('button', 'step-btn');
            b.type = 'button';
            b.tabIndex = -1;
            b.setAttribute('aria-label', label);
            b.innerHTML = icon;
            return b;
        };
        const dec = mk(ICON_MINUS, 'Уменьшить');
        const inc = mk(ICON_PLUS, 'Увеличить');
        wrap.append(dec, input, inc);

        const update = () => {
            const v = Number(input.value);
            dec.disabled = input.min !== '' && v <= Number(input.min);
            inc.disabled = input.max !== '' && v >= Number(input.max);
        };
        const bump = (dir) => {
            if (input.value === '') input.value = input.min || 0;
            if (dir > 0) input.stepUp(); else input.stepDown();
            input.dispatchEvent(new Event('change'));
            update();
        };
        dec.addEventListener('click', () => bump(-1));
        inc.addEventListener('click', () => bump(1));
        input.addEventListener('input', update);
        input.addEventListener('change', update);
        input._sync = update;
    }

    // <select> → кнопка + список (с клавиатурой, переворотом стрелки и открытием вверх)
    function enhanceSelect(select) {
        const dd = el('div', 'dd');
        const btn = el('button', 'dd-btn');
        btn.type = 'button';
        btn.id = select.id + '-dd';
        btn.setAttribute('aria-haspopup', 'listbox');
        btn.setAttribute('aria-expanded', 'false');
        const label = el('span', 'dd-label');
        btn.append(label);
        btn.insertAdjacentHTML('beforeend', ICON_CHEVRON);
        const menu = el('div', 'dd-menu');
        menu.setAttribute('role', 'listbox');
        menu.addEventListener('mousedown', (e) => e.preventDefault()); // фокус остаётся на кнопке
        dd.append(btn, menu);
        select.hidden = true;
        select.after(dd);
        const ownLabel = document.querySelector(`label[for="${select.id}"]`);
        if (ownLabel) ownLabel.htmlFor = btn.id;

        let active = -1;
        const opts = Array.from(select.options).map((o, i) => {
            const it = el('div', 'dd-opt', o.textContent);
            it.setAttribute('role', 'option');
            it.dataset.value = o.value;
            it.addEventListener('mousemove', () => setActive(i, false));
            it.addEventListener('click', () => { choose(o.value); close(); btn.focus(); });
            menu.append(it);
            return it;
        });

        function sync() {
            const o = select.options[select.selectedIndex];
            label.textContent = o ? o.textContent : '';
            opts.forEach((it) => {
                const sel = it.dataset.value === select.value;
                it.classList.toggle('selected', sel);
                it.setAttribute('aria-selected', String(sel));
            });
        }
        function setActive(i, scroll) {
            active = i;
            opts.forEach((it, j) => it.classList.toggle('active', j === i));
            if (scroll !== false && opts[i]) opts[i].scrollIntoView({ block: 'nearest' });
        }
        function choose(v) {
            if (select.value !== v) {
                select.value = v;
                select.dispatchEvent(new Event('change'));
            }
            sync();
        }
        const isOpen = () => dd.classList.contains('open');
        const outside = (e) => { if (!dd.contains(e.target)) close(); };
        function open() {
            const r = btn.getBoundingClientRect();
            const below = window.innerHeight - r.bottom;
            dd.classList.toggle('up', below < menu.scrollHeight + 12 && r.top > below);
            dd.classList.add('open');
            btn.setAttribute('aria-expanded', 'true');
            setActive(select.selectedIndex);
            document.addEventListener('mousedown', outside, true);
        }
        function close() {
            dd.classList.remove('open');
            btn.setAttribute('aria-expanded', 'false');
            document.removeEventListener('mousedown', outside, true);
        }

        btn.addEventListener('click', () => (isOpen() ? close() : open()));
        btn.addEventListener('keydown', (e) => {
            const n = opts.length;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (!isOpen()) return open();
                setActive((active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n);
            } else if (e.key === 'Home' && isOpen()) {
                e.preventDefault(); setActive(0);
            } else if (e.key === 'End' && isOpen()) {
                e.preventDefault(); setActive(n - 1);
            } else if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (isOpen() && active >= 0) { choose(opts[active].dataset.value); close(); } else open();
            } else if (e.key === 'Escape' && isOpen()) {
                e.preventDefault();
                e.stopPropagation();
                close();
            } else if (e.key === 'Tab') {
                close();
            }
        });
        btn.addEventListener('blur', () => setTimeout(() => {
            if (!dd.contains(document.activeElement)) close();
        }, 0));

        select._sync = sync;
        sync();
    }

    function syncControls() {
        document.querySelectorAll('input[type="number"], select').forEach((n) => n._sync && n._sync());
    }

    // ------------------------------------------------------------
    // Связь со страницей
    // ------------------------------------------------------------
    function sendToTab(action) {
        return new Promise((resolve) => {
            if (!tab) return resolve(null);
            chrome.tabs.sendMessage(tab.id, { action }, (res) => {
                resolve(chrome.runtime.lastError ? null : res);
            });
        });
    }

    function setToggleLabel(hidden) {
        $('toggleButton').textContent = hidden ? 'Показать тосты' : 'Скрыть тосты';
    }

    // ------------------------------------------------------------
    // Сохранение настроек
    // ------------------------------------------------------------
    let savedTimer = null;
    function save(patch) {
        Object.assign(config, patch);
        chrome.storage.sync.set(patch, () => {
            const mark = $('savedMark');
            mark.classList.add('show');
            clearTimeout(savedTimer);
            savedTimer = setTimeout(() => mark.classList.remove('show'), 1200);
        });
    }

    const debounce = (fn, ms) => {
        let t;
        return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
    };

    // ------------------------------------------------------------
    // События
    // ------------------------------------------------------------
    function matchesQuery(e) {
        if (!query) return true;
        const hay = [e.title, e.url, e.message, e.method, e.status, e.stack].join('\n').toLowerCase();
        return hay.includes(query);
    }

    function groupOf(e) {
        return (TYPE_META[e.type] && TYPE_META[e.type].group) || 'other';
    }

    function visibleEntries() {
        return entries
            .filter((e) => group === 'all' || groupOf(e) === group)
            .filter(matchesQuery)
            .sort((a, b) => b.time - a.time);
    }

    function renderChips() {
        const box = $('chips');
        box.textContent = '';
        GROUPS.forEach(([key, label]) => {
            const n = key === 'all' ? entries.length : entries.filter((e) => groupOf(e) === key).length;
            if (key !== 'all' && !n) return;
            const chip = el('button', 'chip' + (group === key ? ' active' : ''), label);
            chip.append(el('span', 'n', String(n)));
            chip.addEventListener('click', () => { group = key; render(); });
            box.append(chip);
        });
    }

    function copyButton(getText, title) {
        const b = el('button', 'icon-btn');
        b.title = title || 'Копировать';
        b.innerHTML = ICON_COPY;
        b.addEventListener('click', (ev) => {
            ev.stopPropagation();
            navigator.clipboard.writeText(getText()).then(() => {
                b.innerHTML = ICON_OK;
                b.classList.add('done');
                setTimeout(() => { b.innerHTML = ICON_COPY; b.classList.remove('done'); }, 1200);
            });
        });
        return b;
    }

    function renderList() {
        const list = $('eventList');
        list.textContent = '';
        const items = visibleEntries();
        items.forEach((e) => {
            const meta = TYPE_META[e.type] || { color: '#888', label: e.type };
            const item = el('div', 'item' + (openSigs.has(e.sig) ? ' open' : ''));
            item.style.setProperty('--c', meta.color);

            const head = el('div', 'item-head');
            head.append(el('span', 'item-title', e.title || meta.label));
            if (e.count > 1) head.append(el('span', 'item-count', '×' + e.count));
            head.append(el('span', 'item-time', new Date(e.time).toLocaleTimeString('ru-RU')));
            head.append(copyButton(() => formatReport(e), 'Копировать для багрепорта'));
            item.append(head);

            if (e.url) {
                const url = el('div', 'item-url');
                url.title = e.url;
                if (e.method) url.append(el('b', null, e.method));
                url.append(document.createTextNode(e.url));
                item.append(url);
            }
            if (e.message) item.append(el('div', 'item-msg', e.message));
            if (e.stack) item.append(el('pre', 'item-stack', e.stack));

            item.addEventListener('click', () => {
                if (window.getSelection().toString()) return; // не мешаем выделять текст
                if (openSigs.has(e.sig)) openSigs.delete(e.sig); else openSigs.add(e.sig);
                item.classList.toggle('open');
            });
            list.append(item);
        });

        $('emptyState').hidden = items.length > 0 || !$('inactiveNotice').hidden;
        const total = entries.reduce((s, e) => s + (e.count || 1), 0);
        $('eventsCount').textContent = total ? (total > 999 ? '999+' : String(total)) : '';
        const noData = !entries.length;
        $('copyAllButton').disabled = noData;
        $('exportButton').disabled = noData;
    }

    function render() {
        renderChips();
        renderList();
    }

    async function loadHistory() {
        if (!tab) return;
        const key = `h:${tab.id}`;
        const data = await chrome.storage.session.get(key);
        entries = data[key] || [];
        render();
    }

    // ------------------------------------------------------------
    // Настройки
    // ------------------------------------------------------------
    function renderCatch() {
        const box = $('catchList');
        box.textContent = '';
        CATCH_LABELS.forEach(([key, label]) => {
            const row = el('div', 'field');
            const id = 'catch-' + key;
            const lbl = el('label', null, label);
            lbl.htmlFor = id;
            const sw = el('label', 'switch');
            const input = el('input');
            input.type = 'checkbox';
            input.id = id;
            input.checked = !!config.catch[key];
            input.addEventListener('change', () => {
                save({ catch: Object.assign({}, config.catch, { [key]: input.checked }) });
            });
            const track = el('span', 'track');
            track.append(el('span', 'thumb'));
            sw.append(input, track);
            row.append(lbl, sw);
            box.append(row);
        });
    }

    function siteMatchesTab(site) {
        if (!tab || !tab.url) return false;
        let url;
        try { url = new URL(tab.url); } catch (_) { return false; }
        return siteToMatches(site).some((p) => {
            const m = p.match(/^(\*|https?):\/\/([^/]+)/);
            if (!m) return false;
            const host = m[2];
            const actual = url.host;
            if (host.startsWith('*.')) {
                const base = host.slice(2);
                return actual === base || actual.endsWith('.' + base);
            }
            return actual === host;
        });
    }

    function renderSites() {
        const box = $('siteList');
        box.textContent = '';
        if (!config.sites.length) box.append(el('div', 'hint', 'Список пуст — расширение нигде не работает.'));
        config.sites.forEach((site, i) => {
            const row = el('div', 'site' + (siteMatchesTab(site) ? ' current' : ''));
            row.title = siteToMatches(site).join(', ');
            row.append(el('span', null, site));
            const del = el('button', 'icon-btn');
            del.title = 'Удалить';
            del.innerHTML = ICON_TRASH;
            del.addEventListener('click', () => {
                const sites = config.sites.slice();
                sites.splice(i, 1);
                save({ sites });
                renderSites();
            });
            row.append(del);
            box.append(row);
        });
    }

    function siteHint(text, isError) {
        const h = $('siteHint');
        h.textContent = text;
        h.classList.toggle('error', !!isError);
    }

    function addSite() {
        const input = $('siteInput');
        const value = input.value.trim();
        if (!value) return;
        const matches = siteToMatches(value);
        if (!matches.length) {
            siteHint('Не понял адрес. Примеры: example.com, localhost:3000, *://*.example.com/*', true);
            return;
        }
        if (config.sites.includes(value)) {
            siteHint('Этот сайт уже в списке.', true);
            return;
        }
        // permissions.request нужно вызывать синхронно в обработчике клика
        chrome.permissions.request({ origins: matches }, (granted) => {
            if (chrome.runtime.lastError || !granted) {
                siteHint('Доступ к сайту не выдан.', true);
                return;
            }
            save({ sites: config.sites.concat(value) });
            input.value = '';
            renderSites();
            siteHint('Добавлено. Перезагрузите страницу сайта, чтобы начать отслеживание.');
        });
    }

    function fillSettings() {
        renderCatch();
        $('duration').value = Math.round(config.duration / 1000);
        $('maxToasts').value = config.maxToasts;
        $('position').value = config.position;
        $('slowRequestMs').value = config.slowRequestMs;
        $('ignorePatterns').value = config.ignorePatterns.join('\n');
        $('ignoreStatuses').value = config.ignoreStatuses.join(', ');
        renderSites();
        syncControls();
    }

    const clampInt = (v, min, max, fallback) => {
        const n = parseInt(v, 10);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    };

    function bindSettings() {
        document.querySelectorAll('#panel-settings input[type="number"]').forEach(enhanceNumber);
        document.querySelectorAll('#panel-settings select').forEach(enhanceSelect);
        $('duration').addEventListener('change', (e) => {
            const sec = clampInt(e.target.value, 2, 120, 8);
            e.target.value = sec;
            save({ duration: sec * 1000 });
        });
        $('maxToasts').addEventListener('change', (e) => {
            const n = clampInt(e.target.value, 1, 20, 5);
            e.target.value = n;
            save({ maxToasts: n });
        });
        $('position').addEventListener('change', (e) => save({ position: e.target.value }));
        $('slowRequestMs').addEventListener('change', (e) => {
            const ms = clampInt(e.target.value, 1000, 120000, 3000);
            e.target.value = ms;
            save({ slowRequestMs: ms });
        });
        $('ignorePatterns').addEventListener('input', debounce((e) => {
            save({ ignorePatterns: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean) });
        }, 500));
        $('ignoreStatuses').addEventListener('input', debounce((e) => {
            const list = e.target.value.split(/[\s,;]+/).map(Number).filter((n) => n >= 100 && n <= 599);
            save({ ignoreStatuses: [...new Set(list)] });
        }, 500));

        $('addSiteButton').addEventListener('click', addSite);
        $('siteInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addSite(); });

        $('shortcutLink').addEventListener('click', () => {
            chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
        });

        // Подтверждение сброса вторым нажатием вместо системного confirm()
        let armTimer = null;
        $('resetButton').addEventListener('click', (ev) => {
            const b = ev.currentTarget;
            if (!b.classList.contains('armed')) {
                b.classList.add('armed');
                b.textContent = 'Нажмите ещё раз для сброса';
                armTimer = setTimeout(() => {
                    b.classList.remove('armed');
                    b.textContent = 'Сбросить настройки';
                }, 3000);
                return;
            }
            clearTimeout(armTimer);
            b.classList.remove('armed');
            b.textContent = 'Сбросить настройки';
            chrome.storage.sync.clear(() => {
                config = mergeConfig({});
                chrome.storage.sync.set(JSON.parse(JSON.stringify(DEFAULTS)), () => {
                    fillSettings();
                    $('enabledToggle').checked = config.isEnabled;
                });
            });
        });
    }

    // ------------------------------------------------------------
    // Инициализация
    // ------------------------------------------------------------
    function bindTabs() {
        document.querySelectorAll('.tab').forEach((btn) => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
                $('panel-events').hidden = btn.dataset.tab !== 'events';
                $('panel-settings').hidden = btn.dataset.tab !== 'settings';
            });
        });
    }

    function bindEvents() {
        $('enabledToggle').addEventListener('change', (e) => save({ isEnabled: e.target.checked }));

        $('search').addEventListener('input', (e) => {
            query = e.target.value.trim().toLowerCase();
            renderList();
        });

        $('toggleButton').addEventListener('click', async () => {
            const res = await sendToTab('toggleToasts');
            if (res) setToggleLabel(res.hidden);
        });

        $('clearButton').addEventListener('click', async () => {
            await sendToTab('clearToasts');
            if (tab) chrome.runtime.sendMessage({ type: 'clear-history', tabId: tab.id });
            entries = [];
            openSigs.clear();
            render();
        });

        $('copyAllButton').addEventListener('click', () => {
            const text = visibleEntries().map(formatReport).join('\n\n' + '-'.repeat(40) + '\n\n');
            navigator.clipboard.writeText(text).then(() => {
                const b = $('copyAllButton');
                b.textContent = 'Скопировано';
                setTimeout(() => { b.textContent = 'Копировать'; }, 1200);
            });
        });

        $('exportButton').addEventListener('click', () => {
            let host = 'page';
            try { host = new URL(entries[0].pageUrl).host.replace(/[^a-z0-9.-]/gi, '_'); } catch (_) { /* noop */ }
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), entries }, null, 2)],
                { type: 'application/json' });
            const a = el('a');
            a.href = URL.createObjectURL(blob);
            a.download = `errors_${host}_${stamp}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        });

        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'session' && tab && changes[`h:${tab.id}`]) {
                entries = changes[`h:${tab.id}`].newValue || [];
                render();
            }
        });
    }

    async function init() {
        bindTabs();
        bindEvents();
        bindSettings();

        config = mergeConfig(await chrome.storage.sync.get(null));
        $('enabledToggle').checked = config.isEnabled;

        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        try { $('pageHost').textContent = tab && tab.url ? new URL(tab.url).host : 'страница без доступа'; } catch (_) { /* noop */ }

        fillSettings();

        const state = await sendToTab('getState');
        $('inactiveNotice').hidden = !!state;
        $('toggleButton').disabled = !state;
        if (state) setToggleLabel(state.hidden);

        const cmds = await chrome.commands.getAll();
        const cmd = cmds.find((c) => c.name === 'toggle-toasts');
        $('shortcut').textContent = (cmd && cmd.shortcut) || 'не задана';

        await loadHistory();
    }

    init();
})();
