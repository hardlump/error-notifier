// defaults.js — общие настройки и утилиты.
// Подключается в popup, background (importScripts) и изолированный content script.
(function (root) {
    'use strict';

    const DEFAULTS = {
        isEnabled: true,
        duration: 8000,          // мс, сколько тост висит на экране
        maxToasts: 5,            // сколько тостов видно сразу, остальные — под кнопкой «Ещё N»
        position: 'bottom-left', // bottom-left | bottom-right | top-left | top-right
        slowRequestMs: 3000,     // порог «медленного» запроса
        ignorePatterns: ['googletagmanager', 'google-analytics.com', 'mc.yandex.ru'],
        ignoreStatuses: [],      // например [401, 403]
        catch: {
            jsErrors: true,
            promises: true,
            consoleError: true,
            consoleWarn: true,
            consoleAssert: true,
            fetch: true,
            xhr: true,
            resources: true,
            websocket: true,
            csp: true,
            slowRequests: false,
        },
        sites: [
            'iswe.loc',
            'iswesite.global.local',
            'iswesite-dev.global.local',
            'localhost:8443',
            'dns-shop.by',
            'dns-shop.kg',
        ],
    };

    // Типы событий: подпись и цвет (в global-notifier.js — та же таблица, держать в синхроне)
    const TYPE_META = {
        js:        { label: 'JS Error',          color: '#ef4444', group: 'js' },
        promise:   { label: 'Unhandled Promise', color: '#a855f7', group: 'js' },
        console:   { label: 'console.error',     color: '#ef4444', group: 'console' },
        warn:      { label: 'console.warn',      color: '#f59e0b', group: 'console' },
        assert:    { label: 'console.assert',    color: '#f97316', group: 'console' },
        http:      { label: 'HTTP',              color: '#f97316', group: 'net' },
        network:   { label: 'Network Error',     color: '#ef4444', group: 'net' },
        slow:      { label: 'Медленный запрос',  color: '#eab308', group: 'net' },
        websocket: { label: 'WebSocket',         color: '#06b6d4', group: 'net' },
        resource:  { label: 'Resource',          color: '#fb923c', group: 'resource' },
        csp:       { label: 'CSP',               color: '#ec4899', group: 'csp' },
    };

    const SEVERE_TYPES = ['js', 'promise', 'console', 'http', 'network', 'resource', 'csp', 'websocket'];

    const clone = (v) => JSON.parse(JSON.stringify(v));

    function mergeConfig(stored) {
        const s = stored || {};
        const cfg = Object.assign(clone(DEFAULTS), s);
        cfg.catch = Object.assign(clone(DEFAULTS.catch), s.catch || {});
        // Миграция со старой версии (1.x)
        if (typeof s.catchConsoleWarn === 'boolean' && !(s.catch && 'consoleWarn' in s.catch)) {
            cfg.catch.consoleWarn = s.catchConsoleWarn;
        }
        delete cfg.catchConsoleWarn;
        if (!Array.isArray(cfg.ignorePatterns)) cfg.ignorePatterns = clone(DEFAULTS.ignorePatterns);
        if (!Array.isArray(cfg.ignoreStatuses)) cfg.ignoreStatuses = [];
        if (!Array.isArray(cfg.sites)) cfg.sites = clone(DEFAULTS.sites);
        return cfg;
    }

    // «example.com», «localhost:3000», «*://*.example.com/*» → match patterns для Chrome
    // Chrome не принимает схему «*» вместе с портом («*://localhost:8443/*» — malformed),
    // поэтому для хоста с портом делаем два шаблона: http:// и https://
    const withSchemes = (scheme, host, path) => (scheme === '*' && /:\d+$/.test(host)
        ? [`http://${host}${path}`, `https://${host}${path}`]
        : [`${scheme}://${host}${path}`]);

    function siteToMatches(site) {
        const s = String(site || '').trim();
        if (!s) return [];
        if (s === '<all_urls>') return [s];

        if (s.includes('://')) {
            const m = s.match(/^(\*|https?):\/\/(\*|(?:\*\.)?[^/*]+)(\/.*)?$/i);
            return m ? withSchemes(m[1].toLowerCase(), m[2].toLowerCase(), m[3] || '/*') : [];
        }

        const m = s.match(/^([^/]+)(\/.*)?$/);
        if (!m) return [];
        const host = m[1].toLowerCase();
        if (!/^(\*\.)?[a-z0-9.-]+(:\d{1,5})?$/.test(host)) return [];
        let path = m[2] || '/*';
        if (!path.endsWith('*')) path += '*';

        const bare = host.replace(/:\d+$/, '');
        const canWildcard = !host.startsWith('*.') && bare.includes('.') && !/^\d+(\.\d+){3}$/.test(bare);
        // «*.example.com» в Chrome покрывает и сам example.com, и поддомены
        return withSchemes('*', (canWildcard ? '*.' : '') + host, path);
    }

    function sitesToMatches(sites) {
        return [...new Set((sites || []).flatMap(siteToMatches))];
    }

    function formatReport(e) {
        const meta = TYPE_META[e.type] || { label: e.type };
        const lines = [`[${e.title || meta.label}]`];
        if (e.url) lines.push(`${e.method ? e.method + ' ' : ''}${e.url}`);
        if (e.message) lines.push(e.message);
        if (e.count > 1) lines.push(`Повторов: ${e.count}`);
        lines.push(`Время: ${new Date(e.time).toLocaleString('ru-RU')}`);
        if (e.pageUrl) lines.push(`Страница: ${e.pageUrl}`);
        if (e.stack) lines.push('', 'Стек:', e.stack);
        if (e.userAgent) lines.push('', `User-Agent: ${e.userAgent}`);
        return lines.join('\n');
    }

    root.NotifierShared = {
        DEFAULTS, TYPE_META, SEVERE_TYPES,
        mergeConfig, siteToMatches, sitesToMatches, formatReport,
    };
})(typeof self !== 'undefined' ? self : this);
