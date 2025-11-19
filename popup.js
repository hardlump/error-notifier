// popup.js

document.addEventListener('DOMContentLoaded', () => {
    const enabledToggle = document.getElementById('enabledToggle');
    const warnToggle = document.getElementById('warnToggle');
    const clearButton = document.getElementById('clearButton');

    const DEFAULT_CONFIG = {
        isEnabled: true,
        catchConsoleWarn: true,
    };

    // 1. Загрузка текущих настроек
    chrome.storage.sync.get(DEFAULT_CONFIG, (items) => {
        enabledToggle.checked = items.isEnabled;
        warnToggle.checked = items.catchConsoleWarn;
    });

    // 2. Сохранение настроек при изменении
    const saveSettings = () => {
        chrome.storage.sync.set({
            isEnabled: enabledToggle.checked,
            catchConsoleWarn: warnToggle.checked,
        }, () => {
            // Чтобы изменения вступили в силу, страница должна быть перезагружена.
            console.log('Notifier settings saved. Reload page to apply.');
        });
    };

    enabledToggle.addEventListener('change', saveSettings);
    warnToggle.addEventListener('change', saveSettings);

    // 3. Обработчик кнопки очистки тостов
    clearButton.addEventListener('click', () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs.length > 0) {
                // Отправляем сообщение в error-notifier.js (content script)
                chrome.tabs.sendMessage(tabs[0].id, { action: 'clearToasts' }, (response) => {
                    if (chrome.runtime.lastError) {
                        alert('Не удалось отправить команду. Убедитесь, что расширение активно на этой странице.');
                    } else if (response && response.success) {
                        window.close(); // Закрываем Popup
                    }
                });
            }
        });
    });
});