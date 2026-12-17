// global-notifier.js — выполняется в MAIN world страницы на document_start,
// до скриптов сайта. Ставит перехватчики сразу, а настройки получает от
// изолированного content script (error-notifier.js) через postMessage.
// События, пришедшие до настроек, буферизуются и не теряются.

(function () {
    'use strict';

    if (window.__errorNotifierInstalled__) return;
    Object.defineProperty(window, '__errorNotifierInstalled__', { value: true });

    const MSG = '__ERROR_NOTIFIER__';
    const MAX_DOM_TOASTS = 50;
    const MAX_ENTRIES = 300;

    // Держать в синхроне с TYPE_META в defaults.js
    const TYPES = {
        js:        { label: 'JS Error',          icon: '💥', color: '#ef4444' },
        promise:   { label: 'Unhandled Promise', icon: '⛓', color: '#a855f7' },
        console:   { label: 'console.error',     icon: '✖', color: '#ef4444' },
        warn:      { label: 'console.warn',      icon: '⚠', color: '#f59e0b' },
        assert:    { label: 'console.assert',    icon: '≠', color: '#f97316' },
        http:      { label: 'HTTP',              icon: '⇅', color: '#f97316' },
        network:   { label: 'Network Error',     icon: '⌁', color: '#ef4444' },
        slow:      { label: 'Медленный запрос',  icon: '⏱', color: '#eab308' },
        websocket: { label: 'WebSocket',         icon: '⇄', color: '#06b6d4' },
        resource:  { label: 'Resource',          icon: '▧', color: '#fb923c' },
        csp:       { label: 'CSP',               icon: '⛨', color: '#ec4899' },
    };

    const nativeConsole = {
        log: console.log.bind(console),
        error: console.error,
        warn: console.warn,
        assert: console.assert,
    };

    let config = null;            // null — настройки ещё не пришли
    const pending = [];           // события до прихода настроек
    const entries = new Map();    // signature -> { entry, el }
    let ignoreMatchers = [];
    let hidden = false;
    let expanded = false;
    let busy = false;             // защита от рекурсии (ошибка внутри нашего же кода)

    const post = (kind, data) => {
        try { window.postMessage(Object.assign({ [MSG]: 'toIso', kind }, data), '*'); } catch (_) { /* noop */ }
    };

    // -----------------------------------------------------------------
    // Утилиты
    // -----------------------------------------------------------------
    const cut = (s, n) => {
        s = String(s == null ? '' : s);
        return s.length > n ? s.slice(0, n) + '…' : s;
    };
    const stripAnsi = (s) => String(s).replace(/\u001b\[[\d;]*m/g, '');
    const absUrl = (u) => {
        try { return new URL(String(u), location.href).href; } catch (_) { return String(u || ''); }
    };
    const noQuery = (u) => String(u || '').split(/[?#]/)[0];
    const fmtMs = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(1) + ' с' : Math.round(ms) + ' мс');

    function fmtArg(a) {
        if (typeof a === 'string') return a;
        if (a instanceof Error) return `${a.name}: ${a.message}`;
        if (a === undefined) return 'undefined';
        if (typeof a === 'function') return `ƒ ${a.name || 'anonymous'}()`;
        if (typeof a === 'symbol' || typeof a === 'bigint') return a.toString();
        if (a && typeof a === 'object') {
            if (typeof Element !== 'undefined' && a instanceof Element) {
                const cls = typeof a.className === 'string' && a.className.trim()
                    ? '.' + a.className.trim().split(/\s+/).join('.') : '';
                return `<${a.localName}${a.id ? '#' + a.id : ''}${cls}>`;
            }
            try {
                const seen = new WeakSet();
                const json = JSON.stringify(a, (k, v) => {
                    if (v instanceof Error) return { name: v.name, message: v.message };
                    if (typeof v === 'bigint') return v.toString() + 'n';
                    if (typeof v === 'function') return `ƒ ${v.name || 'anonymous'}()`;
                    if (v && typeof v === 'object') {
                        if (seen.has(v)) return '[Circular]';
                        seen.add(v);
                    }
                    return v;
                }, 2);
                return cut(json === undefined ? String(a) : json, 1500);
            } catch (_) {
                return Object.prototype.toString.call(a);
            }
        }
        return String(a);
    }

    // Поддержка %s %d %o %c, как в настоящей консоли
    function formatConsole(argsLike) {
        let args = Array.from(argsLike);
        if (typeof args[0] === 'string' && /%[sdifoOc]/.test(args[0])) {
            let i = 1;
            const first = args[0].replace(/%([sdifoOc%])/g, (m, f) => {
                if (f === '%') return '%';
                if (i >= args.length) return m;
                const v = args[i++];
                if (f === 'c') return '';
                if (f === 'd' || f === 'i') return String(parseInt(v, 10));
                if (f === 'f') return String(parseFloat(v));
                return fmtArg(v);
            });
            args = [first].concat(args.slice(i));
        }
        const err = args.find((a) => a instanceof Error);
        return {
            message: stripAnsi(args.map(fmtArg).join(' ')),
            stack: err && err.stack ? err.stack : null,
        };
    }

    // Стек места вызова console.* (без наших кадров)
    function callerStack() {
        const s = new Error().stack || '';
        return s.split('\n').slice(3).join('\n').trim() || null;
    }

    function compileIgnore(list) {
        return (list || []).map((p) => String(p).trim()).filter(Boolean).map((p) => {
            const m = p.match(/^\/(.+)\/([a-z]*)$/);
            if (m) {
                try {
                    const re = new RegExp(m[1], m[2].replace(/g/g, ''));
                    return (s) => re.test(s);
                } catch (_) { /* невалидный regex — считаем подстрокой */ }
            }
            const low = p.toLowerCase();
            return (s) => s.toLowerCase().includes(low);
        });
    }

    const isIgnored = (e) => {
        if (!ignoreMatchers.length) return false;
        const hay = [e.url, e.title, e.message].filter(Boolean).join('\n');
        return ignoreMatchers.some((fn) => fn(hay));
    };

    // Краткое описание тела ответа с ошибкой (JSON / HTML / текст)
    function summarizeBody(text) {
        text = String(text || '').trim();
        if (!text) return '';
        if (/^</.test(text)) {
            const title = text.match(/<title[^>]*>([^<]*)<\/title>/i);
            if (title && title[1].trim()) return cut(title[1].trim(), 300);
            return cut(text.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
                .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), 300);
        }
        try { return cut(JSON.stringify(JSON.parse(text), null, 2), 800); } catch (_) { /* не JSON */ }
        return cut(text, 800);
    }

    // -----------------------------------------------------------------
    // Регистрация события
    // -----------------------------------------------------------------
    function report(raw, catchKeys) {
        if (!config) {
            if (pending.length < 500) pending.push([raw, catchKeys]);
            return;
        }
        if (!config.isEnabled) return;
        if (catchKeys.some((k) => !config.catch[k])) return;
        if (raw.type === 'slow' && raw.ms < config.slowRequestMs) return;
        if (raw.status && config.ignoreStatuses.indexOf(raw.status) !== -1) return;
        if (isIgnored(raw)) return;

        const sig = raw.sig || [raw.type, raw.method, noQuery(raw.url), raw.status, cut(raw.message, 200)].join('|');
        const now = Date.now();
        let rec = entries.get(sig);
        if (rec) {
            rec.entry.count++;
            rec.entry.time = now;
        } else {
            const entry = {
                sig,
                type: raw.type,
                title: raw.title || TYPES[raw.type].label,
                message: cut(raw.message || '', 3000),
                url: raw.url || '',
                method: raw.method || '',
                status: raw.status || 0,
                stack: raw.stack ? cut(raw.stack, 6000) : '',
                count: 1,
                firstTime: now,
                time: now,
                pageUrl: location.href,
                userAgent: navigator.userAgent,
            };
            rec = { entry, el: null };
            entries.set(sig, rec);
            if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
        }
        post('event', { entry: rec.entry });
        try { renderToast(rec); } catch (e) { nativeConsole.log('[Notifier] render failed', e); }
    }

    function guarded(fn) {
        return function () {
            if (busy) return;
            busy = true;
            try { fn.apply(this, arguments); } catch (_) { /* never break the page */ } finally { busy = false; }
        };
    }

    // -----------------------------------------------------------------
    // UI: Shadow DOM, чтобы стили сайта и тостов не влияли друг на друга
    // -----------------------------------------------------------------
    const CSS = `
        :host { all: initial; }
        * { box-sizing: border-box; }
        .wrap {
            display: flex; flex-direction: column-reverse; align-items: flex-start; gap: 8px;
            font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
            color: #e7e8eb;
        }
        :host([data-pos^="top"]) .wrap { flex-direction: column; }
        :host([data-pos$="right"]) .wrap { align-items: flex-end; }
        .list { display: flex; flex-direction: inherit; align-items: inherit; gap: 8px; }
        .list.expanded {
            max-height: calc(100vh - 90px); overflow-y: auto; overscroll-behavior: contain;
            padding: 2px 6px 2px 2px;
        }
        .list::-webkit-scrollbar, .msg::-webkit-scrollbar, .stack::-webkit-scrollbar { width: 10px; height: 10px; }
        .list::-webkit-scrollbar-track, .msg::-webkit-scrollbar-track, .stack::-webkit-scrollbar-track,
        .stack::-webkit-scrollbar-corner { background: transparent; }
        .list::-webkit-scrollbar-thumb, .msg::-webkit-scrollbar-thumb, .stack::-webkit-scrollbar-thumb {
            background-color: #3a3d46; border-radius: 999px; border: 3px solid transparent;
            background-clip: content-box; min-height: 28px;
        }
        .list::-webkit-scrollbar-thumb:hover, .msg::-webkit-scrollbar-thumb:hover,
        .stack::-webkit-scrollbar-thumb:hover { background-color: #555a66; }
        .list::-webkit-scrollbar-button, .msg::-webkit-scrollbar-button, .stack::-webkit-scrollbar-button { display: none; }
        .list.expanded::-webkit-scrollbar-thumb { background-color: rgba(120,124,136,.55); }

        .toast {
            --c: #ef4444;
            position: relative; flex: none; width: 400px; max-width: calc(100vw - 32px);
            background: #1b1c20; border: 1px solid #2c2e35; border-left: 4px solid var(--c);
            border-radius: 10px; padding: 9px 10px 11px 12px; overflow: hidden;
            box-shadow: 0 10px 30px rgba(0,0,0,.35), 0 2px 6px rgba(0,0,0,.25);
            animation: en-in .22s cubic-bezier(.2,.8,.3,1);
        }
        .toast.out { animation: en-out .18s ease-in forwards; }
        .toast.overflow { display: none; }
        .list.expanded .toast.overflow { display: block; }

        .head { display: flex; align-items: center; gap: 7px; min-height: 22px; }
        .icon { color: var(--c); width: 16px; text-align: center; font-size: 13px; flex: none; }
        .title { font-weight: 650; color: var(--c); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .count {
            flex: none; background: var(--c); color: #111; border-radius: 999px;
            padding: 0 6px; font-size: 11px; font-weight: 700; line-height: 17px;
        }
        .count:empty { display: none; }
        .time { margin-left: auto; color: #8a8d96; font-size: 11px; font-variant-numeric: tabular-nums; flex: none; }
        .btn {
            all: unset; flex: none; cursor: pointer; color: #8a8d96; width: 22px; height: 22px;
            display: grid; place-items: center; border-radius: 6px;
        }
        .btn:hover { background: #2c2e35; color: #fff; }
        .btn:focus-visible { outline: 2px solid var(--c); }
        .btn svg { width: 14px; height: 14px; }
        .btn.done { color: #22c55e; }

        .mono { font: 12px/1.45 ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace; }
        .url { margin-top: 5px; color: #c3c6cd; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .url b { color: var(--c); font-weight: 700; margin-right: 6px; }
        .msg {
            margin-top: 4px; color: #e7e8eb; white-space: pre-wrap; word-break: break-word;
            display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden;
        }
        .toast.open .msg { display: block; -webkit-line-clamp: unset; max-height: 260px; overflow: auto; }
        .stack {
            display: none; margin: 6px 0 0; max-height: 200px; overflow: auto; white-space: pre;
            color: #9a9da6; background: #131417; border-radius: 6px; padding: 6px 8px; font-size: 11px;
        }
        .toast.open .stack { display: block; }
        .more-link { all: unset; cursor: pointer; margin-top: 5px; display: inline-block; font-size: 11px; color: #8a8d96; }
        .more-link:hover { color: #fff; }

        .bar {
            position: absolute; left: 0; bottom: 0; height: 2px; width: 100%;
            background: var(--c); opacity: .75; transform-origin: left;
            animation: en-shrink var(--d, 8000ms) linear forwards;
        }
        .list:hover .bar, .toast.open .bar { animation-play-state: paused; }

        .ctrl { display: flex; gap: 6px; }
        .ctrl[hidden] { display: none; }
        .pill {
            all: unset; cursor: pointer; background: #1b1c20; color: #c3c6cd; border: 1px solid #2c2e35;
            border-radius: 999px; padding: 3px 11px; font-size: 12px; box-shadow: 0 4px 14px rgba(0,0,0,.3);
        }
        .pill:hover { color: #fff; border-color: #464955; }
        .pill[hidden] { display: none; }

        @keyframes en-shrink { from { transform: scaleX(1); } to { transform: scaleX(0); } }
        @keyframes en-in { from { opacity: 0; transform: translateY(8px) scale(.98); } }
        @keyframes en-out { to { opacity: 0; transform: translateY(8px) scale(.98); } }
        @media (prefers-reduced-motion: reduce) { .toast, .toast.out { animation: none; } }
    `;

    const ICON_COPY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>';
    const ICON_OK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8.5l3 3 7-7"/></svg>';
    const ICON_CLOSE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

    let ui = null;

    function ensureUI() {
        if (!ui) {
            const host = document.createElement('error-notifier-root');
            const root = host.attachShadow({ mode: 'closed' });
            const style = document.createElement('style');
            style.textContent = CSS;
            const wrap = document.createElement('div');
            wrap.className = 'wrap';
            const list = document.createElement('div');
            list.className = 'list';
            const ctrl = document.createElement('div');
            ctrl.className = 'ctrl';
            const more = document.createElement('button');
            more.className = 'pill';
            more.addEventListener('click', () => { expanded = !expanded; layout(); });
            const closeAll = document.createElement('button');
            closeAll.className = 'pill';
            closeAll.textContent = 'Закрыть все';
            closeAll.addEventListener('click', () => {
                expanded = false;
                Array.from(list.children).forEach((el) => el.remove());
                layout();
            });
            ctrl.append(more, closeAll);
            wrap.append(list, ctrl);
            root.append(style, wrap);
            ui = { host, list, ctrl, more };
            applyHostStyle();
        }
        if (!ui.host.isConnected) {
            const parent = document.body || document.documentElement;
            if (!parent) return null;
            parent.appendChild(ui.host);
        }
        return ui;
    }

    function applyHostStyle() {
        if (!ui) return;
        const pos = (config && config.position) || 'bottom-left';
        const [v, h] = pos.split('-');
        const visible = !hidden && (!config || config.isEnabled);
        ui.host.setAttribute('data-pos', pos);
        ui.host.setAttribute('style', [
            'all:initial', 'position:fixed', 'z-index:2147483647',
            `${v}:16px`, `${h}:16px`, `display:${visible ? 'block' : 'none'}`,
        ].map((d) => d + ' !important').join(';'));
    }

    function layout() {
        if (!ui) return;
        const items = Array.from(ui.list.children);
        const max = (config && config.maxToasts) || 5;
        let overflow = 0;
        items.forEach((el, i) => {
            const over = i >= max;
            el.classList.toggle('overflow', over);
            if (over) overflow++;
        });
        if (!overflow) expanded = false;
        ui.list.classList.toggle('expanded', expanded);
        ui.more.hidden = !overflow;
        ui.more.textContent = expanded ? 'Свернуть' : `Ещё ${overflow}`;
        ui.ctrl.hidden = items.length < 2;
    }

    const h = (tag, cls, text) => {
        const el = document.createElement(tag);
        if (cls) el.className = cls;
        if (text != null) el.textContent = text;
        return el;
    };

    function restartBar(el) {
        const bar = el.querySelector('.bar');
        if (!bar) return;
        bar.style.animation = 'none';
        void bar.offsetWidth; // reflow — перезапуск анимации
        bar.style.animation = '';
    }

    function dismiss(el) {
        if (!el.isConnected || el.classList.contains('out')) return;
        const done = () => { el.remove(); layout(); };
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
        el.classList.add('out');
        setTimeout(done, 250);
    }

    function copyText(text) {
        const legacy = () => {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('style', 'position:fixed;top:0;left:0;opacity:0;');
            document.documentElement.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (_) { /* noop */ }
            ta.remove();
        };
        if (navigator.clipboard && window.isSecureContext) {
            return navigator.clipboard.writeText(text).catch(legacy);
        }
        legacy();
        return Promise.resolve();
    }

    function formatReport(e) {
        const lines = [`[${e.title}]`];
        if (e.url) lines.push(`${e.method ? e.method + ' ' : ''}${e.url}`);
        if (e.message) lines.push(e.message);
        if (e.count > 1) lines.push(`Повторов: ${e.count}`);
        lines.push(`Время: ${new Date(e.time).toLocaleString('ru-RU')}`);
        lines.push(`Страница: ${e.pageUrl}`);
        if (e.stack) lines.push('', 'Стек:', e.stack);
        lines.push('', `User-Agent: ${e.userAgent}`);
        return lines.join('\n');
    }

    function updateMeta(rec) {
        const el = rec.el;
        el.querySelector('.count').textContent = rec.entry.count > 1 ? `×${rec.entry.count}` : '';
        el.querySelector('.time').textContent = new Date(rec.entry.time).toLocaleTimeString('ru-RU');
    }

    function renderToast(rec) {
        const u = ensureUI();
        if (!u) return;
        const e = rec.entry;

        // Повтор: обновляем счётчик, поднимаем наверх, перезапускаем таймер
        if (rec.el && rec.el.isConnected && !rec.el.classList.contains('out')) {
            updateMeta(rec);
            if (u.list.firstChild !== rec.el) u.list.prepend(rec.el);
            restartBar(rec.el);
            layout();
            return;
        }

        const t = TYPES[e.type];
        const el = h('div', 'toast');
        el.style.setProperty('--c', t.color);
        el.style.setProperty('--d', (config.duration || 8000) + 'ms');
        el.setAttribute('role', 'alert');

        const head = h('div', 'head');
        const copyBtn = h('button', 'btn');
        copyBtn.title = 'Копировать для багрепорта';
        copyBtn.innerHTML = ICON_COPY;
        copyBtn.addEventListener('click', () => {
            copyText(formatReport(rec.entry)).then(() => {
                copyBtn.innerHTML = ICON_OK;
                copyBtn.classList.add('done');
                setTimeout(() => { copyBtn.innerHTML = ICON_COPY; copyBtn.classList.remove('done'); }, 1200);
            });
        });
        const closeBtn = h('button', 'btn');
        closeBtn.title = 'Закрыть';
        closeBtn.innerHTML = ICON_CLOSE;
        closeBtn.addEventListener('click', () => dismiss(el));
        const title = h('span', 'title', e.title);
        title.title = e.title;
        head.append(h('span', 'icon', t.icon), title, h('span', 'count'), h('span', 'time'), copyBtn, closeBtn);
        el.append(head);

        if (e.url) {
            const url = h('div', 'url mono');
            url.title = e.url;
            if (e.method) url.append(h('b', null, e.method));
            url.append(document.createTextNode(e.url));
            el.append(url);
        }
        if (e.message) el.append(h('div', 'msg mono', e.message));

        const longMsg = e.message && (e.message.length > 280 || e.message.split('\n').length > 4);
        if (e.stack || longMsg) {
            const toggle = h('button', 'more-link', e.stack ? 'Стек ▾' : 'Подробнее ▾');
            toggle.addEventListener('click', () => {
                const open = el.classList.toggle('open');
                toggle.textContent = (e.stack ? 'Стек ' : 'Подробнее ') + (open ? '▴' : '▾');
            });
            el.append(toggle);
            if (e.stack) el.append(h('pre', 'stack mono', e.stack));
        }

        const bar = h('div', 'bar');
        bar.addEventListener('animationend', (ev) => {
            if (ev.animationName === 'en-shrink') dismiss(el);
        });
        el.append(bar);

        rec.el = el;
        updateMeta(rec);
        u.list.prepend(el);
        while (u.list.children.length > MAX_DOM_TOASTS) u.list.lastElementChild.remove();
        layout();
    }

    function clearAll() {
        entries.clear();
        expanded = false;
        if (ui) { ui.list.textContent = ''; layout(); }
    }

    function setHidden(v) {
        hidden = v;
        applyHostStyle();
        post('visibility', { hidden });
    }

    function applyConfig(c) {
        const first = !config;
        config = c;
        config.ignoreStatuses = (c.ignoreStatuses || []).map(Number).filter(Boolean);
        ignoreMatchers = compileIgnore(c.ignorePatterns);
        applyHostStyle();
        layout();
        if (ui) ui.list.querySelectorAll('.toast').forEach((el) => el.style.setProperty('--d', (c.duration || 8000) + 'ms'));
        if (first) pending.splice(0).forEach(([raw, keys]) => report(raw, keys));
    }

    // -----------------------------------------------------------------
    // Связь с изолированным content script
    // -----------------------------------------------------------------
    window.addEventListener('message', (ev) => {
        const d = ev.data;
        if (ev.source !== window || !d || d[MSG] !== 'toMain') return;
        if (d.kind === 'config') applyConfig(d.config);
        else if (d.kind === 'clear') clearAll();
        else if (d.kind === 'setHidden') setHidden(!!d.hidden);
    });
    post('ready');

    // -----------------------------------------------------------------
    // 1. console.error / console.warn / console.assert
    // -----------------------------------------------------------------
    console.error = function () {
        nativeConsole.error.apply(console, arguments);
        guarded((args) => {
            const f = formatConsole(args);
            report({ type: 'console', message: f.message, stack: f.stack || callerStack() }, ['consoleError']);
        })(arguments);
    };

    console.warn = function () {
        nativeConsole.warn.apply(console, arguments);
        guarded((args) => {
            const f = formatConsole(args);
            report({ type: 'warn', message: f.message, stack: f.stack || callerStack() }, ['consoleWarn']);
        })(arguments);
    };

    console.assert = function (cond) {
        nativeConsole.assert.apply(console, arguments);
        if (cond) return;
        guarded((args) => {
            const rest = Array.prototype.slice.call(args, 1);
            const f = formatConsole(rest);
            report({ type: 'assert', message: f.message || 'Assertion failed', stack: callerStack() }, ['consoleAssert']);
        })(arguments);
    };

    // -----------------------------------------------------------------
    // 2. Непойманные JS-ошибки и ошибки загрузки ресурсов
    // -----------------------------------------------------------------
    window.addEventListener('error', guarded((ev) => {
        const tgt = ev.target;
        if (tgt && tgt !== window && tgt.nodeType === 1) {
            const url = tgt.currentSrc || tgt.src || tgt.href || '';
            if (!url) return;
            report({
                type: 'resource',
                title: `Resource · <${tgt.localName}>`,
                url: absUrl(url),
                message: `Не удалось загрузить <${tgt.localName}>`,
            }, ['resources']);
            return;
        }
        const err = ev.error;
        report({
            type: 'js',
            message: ev.message || (err ? String(err) : 'Unknown error'),
            url: ev.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : '',
            stack: err && err.stack ? err.stack : '',
        }, ['jsErrors']);
    }), true);

    // -----------------------------------------------------------------
    // 3. Необработанные промисы
    // -----------------------------------------------------------------
    window.addEventListener('unhandledrejection', guarded((ev) => {
        const r = ev.reason;
        const isErr = r instanceof Error || (r && typeof r === 'object' && 'message' in r && 'stack' in r);
        report({
            type: 'promise',
            message: isErr ? `${r.name || 'Error'}: ${r.message}` : fmtArg(r),
            stack: isErr ? r.stack : '',
        }, ['promises']);
    }));

    // -----------------------------------------------------------------
    // 4. Нарушения Content Security Policy
    // -----------------------------------------------------------------
    document.addEventListener('securitypolicyviolation', guarded((e) => {
        const directive = e.effectiveDirective || e.violatedDirective;
        const src = e.sourceFile ? `\nИсточник: ${e.sourceFile}:${e.lineNumber}` : '';
        report({
            type: 'csp',
            title: `CSP · ${directive}${e.disposition === 'report' ? ' (report-only)' : ''}`,
            url: e.blockedURI || '',
            message: `Заблокировано политикой: ${e.violatedDirective}${src}`,
        }, ['csp']);
    }), true);

    // -----------------------------------------------------------------
    // 5. HTTP: общая обработка ответа fetch / XHR
    // -----------------------------------------------------------------
    function handleHttp(src, method, url, status, statusText, ms, body) {
        if (status >= 400) {
            report({
                type: 'http',
                title: `HTTP ${status}${statusText ? ' ' + statusText : ''}`,
                method, url, status,
                message: summarizeBody(body),
                sig: ['http', method, noQuery(url), status].join('|'),
            }, [src]);
        } else if (status > 0 && ms >= 1000) {
            report({
                type: 'slow',
                title: `Медленный запрос · ${fmtMs(ms)}`,
                method, url, ms,
                message: `Ответ ${status} за ${fmtMs(ms)}`,
                sig: ['slow', method, noQuery(url)].join('|'),
            }, [src, 'slowRequests']);
        }
    }

    // -----------------------------------------------------------------
    // 6. fetch
    // -----------------------------------------------------------------
    const nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
        window.fetch = function (input, init) {
            let url = '';
            let method = 'GET';
            try {
                if (typeof Request !== 'undefined' && input instanceof Request) {
                    url = input.url;
                    method = input.method;
                } else {
                    url = String(input);
                }
                if (init && init.method) method = init.method;
                url = absUrl(url);
                method = String(method).toUpperCase();
            } catch (_) { /* noop */ }
            const t0 = performance.now();

            return nativeFetch.apply(this, arguments).then((res) => {
                try {
                    // mode: 'no-cors' → opaque-ответ: status 0, url пустой.
                    // Это НЕ ошибка — именно отсюда были ложные «Fetch Error: Status 0».
                    if (res.type === 'opaque' || res.type === 'opaqueredirect') return res;
                    const ms = performance.now() - t0;
                    const finalUrl = url || res.url;
                    if (res.status >= 400) {
                        const body = Promise.race([
                            res.clone().text(),
                            new Promise((r) => setTimeout(() => r(''), 1500)),
                        ]).catch(() => '');
                        body.then((text) => guarded(() =>
                            handleHttp('fetch', method, finalUrl, res.status, res.statusText, ms, text))());
                    } else {
                        guarded(() => handleHttp('fetch', method, finalUrl, res.status, res.statusText, ms, ''))();
                    }
                } catch (_) { /* noop */ }
                return res;
            }, (err) => {
                // Отмена запроса (AbortController) — не ошибка
                if (!(err && err.name === 'AbortError')) {
                    guarded(() => report({
                        type: 'network',
                        title: 'Network Error · fetch',
                        method, url,
                        message: `${(err && err.name) || 'Error'}: ${(err && err.message) || err}\nВозможные причины: CORS, DNS, нет соединения, сертификат.`,
                        sig: ['network', method, noQuery(url)].join('|'),
                    }, ['fetch']))();
                }
                throw err;
            });
        };
    }

    // -----------------------------------------------------------------
    // 7. XMLHttpRequest
    // -----------------------------------------------------------------
    const XHR = window.XMLHttpRequest;
    if (XHR) {
        const xhrInfo = new WeakMap();
        const nativeOpen = XHR.prototype.open;
        const nativeSend = XHR.prototype.send;

        XHR.prototype.open = function (method, url) {
            xhrInfo.set(this, { method: String(method || 'GET').toUpperCase(), url: absUrl(url) });
            return nativeOpen.apply(this, arguments);
        };

        XHR.prototype.send = function () {
            const xhr = this;
            const info = xhrInfo.get(xhr) || { method: 'GET', url: '' };
            const t0 = performance.now();
            let failed = null;
            const onFail = (ev) => { failed = ev.type; };
            xhr.addEventListener('error', onFail);
            xhr.addEventListener('timeout', onFail);
            xhr.addEventListener('loadend', guarded(() => {
                if (failed) {
                    report({
                        type: 'network',
                        title: failed === 'timeout' ? 'Timeout · XHR' : 'Network Error · XHR',
                        method: info.method, url: info.url,
                        message: failed === 'timeout'
                            ? `Превышен таймаут ${xhr.timeout} мс`
                            : 'Запрос не выполнен. Возможные причины: CORS, DNS, нет соединения, сертификат.',
                        sig: ['network', info.method, noQuery(info.url)].join('|'),
                    }, ['xhr']);
                    return;
                }
                let body = '';
                try {
                    if (xhr.status >= 400 && (xhr.responseType === '' || xhr.responseType === 'text')) body = xhr.responseText;
                } catch (_) { /* noop */ }
                handleHttp('xhr', info.method, info.url || xhr.responseURL, xhr.status, xhr.statusText,
                    performance.now() - t0, body);
            }));
            return nativeSend.apply(this, arguments);
        };
    }

    // -----------------------------------------------------------------
    // 8. WebSocket
    // -----------------------------------------------------------------
    const NativeWS = window.WebSocket;
    if (typeof NativeWS === 'function') {
        const PatchedWS = function WebSocket(url, protocols) {
            const ws = Reflect.construct(NativeWS, arguments, new.target || NativeWS);
            let errored = false;
            ws.addEventListener('error', guarded(() => {
                errored = true;
                report({ type: 'websocket', title: 'WebSocket · ошибка', url: ws.url, message: 'Ошибка соединения' }, ['websocket']);
            }));
            ws.addEventListener('close', guarded((e) => {
                if (errored || e.wasClean || e.code === 1000 || e.code === 1001) return;
                report({
                    type: 'websocket',
                    title: `WebSocket · закрыт (${e.code})`,
                    url: ws.url,
                    message: e.reason || 'Соединение закрыто некорректно',
                }, ['websocket']);
            }));
            return ws;
        };
        PatchedWS.prototype = NativeWS.prototype;
        ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach((k) => {
            Object.defineProperty(PatchedWS, k, { value: NativeWS[k], enumerable: true });
        });
        window.WebSocket = PatchedWS;
    }
})();
