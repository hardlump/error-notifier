// error-notifier.js — изолированный content script (document_start).
// Мост между страницей (global-notifier.js в MAIN world), настройками и background:
//  • передаёт настройки в страницу и обновляет их на лету (без перезагрузки);
//  • пересылает события в background для истории и счётчика на иконке;
//  • принимает команды popup и горячей клавиши.

(function () {
    'use strict';

    const { mergeConfig } = self.NotifierShared;
    const MSG = '__ERROR_NOTIFIER__';

    let config = null;
    let hidden = false;
    let queue = [];
    let flushTimer = null;
    let alive = true; // false после перезагрузки расширения (контекст инвалидирован)

    const toMain = (kind, data) => window.postMessage(Object.assign({ [MSG]: 'toMain', kind }, data), '*');

    function safeSend(msg) {
        if (!alive) return;
        try {
            chrome.runtime.sendMessage(msg).catch(() => { /* background спит/перезапускается */ });
        } catch (_) {
            alive = false;
        }
    }

    function loadConfig() {
        chrome.storage.sync.get(null, (items) => {
            config = mergeConfig(items);
            toMain('config', { config });
        });
    }

    loadConfig();
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'sync') loadConfig();
    });

    safeSend({ type: 'page-start' });

    // ----- события со страницы -----
    function enqueue(entry) {
        const i = queue.findIndex((e) => e.sig === entry.sig);
        if (i >= 0) queue[i] = entry; else queue.push(entry);
        if (!flushTimer) flushTimer = setTimeout(flush, 300);
    }

    function flush() {
        flushTimer = null;
        const batch = queue;
        queue = [];
        if (batch.length) safeSend({ type: 'events', entries: batch });
    }

    window.addEventListener('message', (ev) => {
        const d = ev.data;
        if (ev.source !== window || !d || d[MSG] !== 'toIso') return;
        if (d.kind === 'ready') {
            if (config) toMain('config', { config });
        } else if (d.kind === 'event' && d.entry && typeof d.entry.sig === 'string') {
            enqueue(d.entry);
        } else if (d.kind === 'visibility') {
            hidden = !!d.hidden;
        }
    });

    // ----- команды из popup / background -----
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        switch (message && message.action) {
            case 'clearToasts':
                toMain('clear');
                sendResponse({ ok: true });
                break;
            case 'toggleToasts':
                hidden = !hidden;
                toMain('setHidden', { hidden });
                sendResponse({ ok: true, hidden });
                break;
            case 'getState':
                sendResponse({ ok: true, hidden });
                break;
        }
    });
})();
