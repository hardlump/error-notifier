// background.js — service worker.
//  • регистрирует content scripts для сайтов из настроек;
//  • хранит историю событий по вкладкам (chrome.storage.session);
//  • показывает счётчик ошибок на иконке;
//  • обрабатывает горячую клавишу.

importScripts('defaults.js');

const { mergeConfig, sitesToMatches, SEVERE_TYPES } = self.NotifierShared;

const SCRIPT_IDS = ['en-main', 'en-isolated'];
const MAX_HISTORY = 300;
const historyKey = (tabId) => `h:${tabId}`;

// Все операции с хранилищем — строго по очереди, чтобы не терять события
let chain = Promise.resolve();
function serial(fn) {
    const p = chain.then(fn);
    chain = p.catch((e) => console.warn('[Notifier]', e));
    return p;
}

async function getConfig() {
    return mergeConfig(await chrome.storage.sync.get(null));
}

// ---------------------------------------------------------------
// Регистрация content scripts
// ---------------------------------------------------------------
function syncRegistration() {
    return serial(async () => {
        const { sites } = await getConfig();
        const matches = sitesToMatches(sites);
        const existing = await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPT_IDS });
        if (existing.length) {
            await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
        }
        if (!matches.length) return;
        await chrome.scripting.registerContentScripts([
            {
                id: 'en-main',
                matches,
                js: ['global-notifier.js'],
                runAt: 'document_start',
                world: 'MAIN',
                allFrames: false,
                persistAcrossSessions: true,
            },
            {
                id: 'en-isolated',
                matches,
                js: ['defaults.js', 'error-notifier.js'],
                runAt: 'document_start',
                allFrames: false,
                persistAcrossSessions: true,
            },
        ]);
    });
}

chrome.runtime.onInstalled.addListener(syncRegistration);
chrome.runtime.onStartup.addListener(syncRegistration);
chrome.permissions.onAdded.addListener(syncRegistration);
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.sites) syncRegistration();
});

// ---------------------------------------------------------------
// История и бейдж
// ---------------------------------------------------------------
function updateBadge(tabId, list) {
    const total = list.reduce((s, e) => s + (e.count || 1), 0);
    const severe = list.some((e) => SEVERE_TYPES.includes(e.type));
    const text = total ? (total > 999 ? '999+' : String(total)) : '';
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
    if (total) {
        chrome.action.setBadgeBackgroundColor({ tabId, color: severe ? '#dc2626' : '#d97706' }).catch(() => {});
        if (chrome.action.setBadgeTextColor) {
            chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' }).catch(() => {});
        }
    }
}

async function clearTab(tabId) {
    await chrome.storage.session.remove(historyKey(tabId));
    updateBadge(tabId, []);
}

async function mergeEvents(tabId, incoming) {
    const key = historyKey(tabId);
    const list = (await chrome.storage.session.get(key))[key] || [];
    for (const e of incoming) {
        const i = list.findIndex((x) => x.sig === e.sig);
        if (i >= 0) list[i] = Object.assign({}, e, { count: Math.max(e.count || 1, list[i].count || 1) });
        else list.push(e);
    }
    if (list.length > MAX_HISTORY) list.splice(0, list.length - MAX_HISTORY);
    await chrome.storage.session.set({ [key]: list });
    updateBadge(tabId, list);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'page-start' && sender.tab && sender.frameId === 0) {
        serial(() => clearTab(sender.tab.id));
    } else if (msg.type === 'events' && sender.tab && Array.isArray(msg.entries)) {
        serial(() => mergeEvents(sender.tab.id, msg.entries));
    } else if (msg.type === 'clear-history' && typeof msg.tabId === 'number') {
        serial(() => clearTab(msg.tabId)).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
        return true;
    }
});

// Переход на сайт, которого нет в списке: tab.url доступен только для «наших» сайтов
// (там историю сбрасывает page-start), значит без url — чистим бейдж сами.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'loading' && !tab.url) serial(() => clearTab(tabId));
});

chrome.tabs.onRemoved.addListener((tabId) => {
    chrome.storage.session.remove(historyKey(tabId)).catch(() => {});
});

// ---------------------------------------------------------------
// Горячая клавиша
// ---------------------------------------------------------------
chrome.commands.onCommand.addListener(async (command) => {
    if (command !== 'toggle-toasts') return;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) chrome.tabs.sendMessage(tab.id, { action: 'toggleToasts' }).catch(() => {});
});
