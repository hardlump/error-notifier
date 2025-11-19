// error-notifier.js (Запускается в ИЗОЛИРОВАННОМ КОНТЕКСТЕ)

(function() {
    'use strict';

    const DEFAULT_CONFIG = {
        isEnabled: true,
        catchConsoleWarn: true,
        duration: 8000,
        maxToasts: 8
    };

    const injectScript = (config) => {
        // -----------------------------------------------------
        // Шаг 1: Передаем конфигурацию в глобальный контекст
        // -----------------------------------------------------
        const configScript = document.createElement('script');
        configScript.textContent = `window.__NOTIFIER_CONFIG__ = ${JSON.stringify(config)};`;
        (document.head || document.documentElement).prepend(configScript);

        // -----------------------------------------------------
        // Шаг 2: Создаем скрипт-тег с SRC и внедряем
        // -----------------------------------------------------
        const script = document.createElement('script');
        script.src = chrome.runtime.getURL('global-notifier.js');
        (document.head || document.documentElement).prepend(script);

        console.log('[Notifier Injector] Файл global-notifier.js внедрен через SRC с конфигурацией.');
    };

    // -----------------------------------------------------
    // Шаг 3: Получаем настройки и внедряем
    // -----------------------------------------------------
    chrome.storage.sync.get(DEFAULT_CONFIG, (items) => {
        const currentConfig = Object.assign(DEFAULT_CONFIG, items);

        if (currentConfig.isEnabled) {
            injectScript(currentConfig);
        } else {
            console.log('[Notifier Injector] Отключен в настройках.');
        }
    });

    // -----------------------------------------------------
    // Шаг 4: Прослушиваем сообщения от Popup (например, 'clear' или 'toggle')
    // -----------------------------------------------------
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.action === 'clearToasts') {
            // Отправляем команду в ГЛОБАЛЬНЫЙ КОНТЕКСТ через DOM-событие
            window.postMessage({ type: 'NOTIFIER_COMMAND', command: 'clear' }, '*');
            sendResponse({ success: true, message: 'Clear command sent.' });
            return true;
        }
    });

})();