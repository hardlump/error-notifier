// global-notifier.js (Запускается в ГЛОБАЛЬНОМ КОНТЕКСТЕ СТРАНИЦЫ)

(function() {
    'use strict';

    // Получение конфигурации, переданной через error-notifier.js
    const config = window.__NOTIFIER_CONFIG__ || {};
    const DURATION = config.duration || 8000;
    const MAX_TOASTS = config.maxToasts || 8;
    const CATCH_WARN = config.catchConsoleWarn === false ? false : true;

    const IGNORE_URL_PATTERNS = config.ignoreUrlPatterns || ['googletagmanager'];

    // Функция для проверки, нужно ли игнорировать данный URL
    const shouldIgnoreUrl = (url) => {
        if (!url || IGNORE_URL_PATTERNS.length === 0) return false;

        const lowerUrl = url.toLowerCase();

        return IGNORE_URL_PATTERNS.some(pattern => lowerUrl.includes(pattern.toLowerCase()));
    };

    // Хранилище для дедупликации ошибок
    const errorLog = new Map(); // Key: errorSignature, Value: { count, toastElement }
    const DEDUPE_INTERVAL_MS = 1500; // Интервал для дедупликации

    // -----------------------------------------------------
    // 1. Инициализация DOM и наблюдатель (Observer)
    // -----------------------------------------------------
    const targetDocument = (window.top && window.top.document) ? window.top.document : document;
    const container = targetDocument.createElement('div');
    let isContainerAppended = false;

    // Внедряем базовые стили
    const style = targetDocument.createElement('style');
    style.textContent = `
        .notifier-container {
            position: fixed;
            bottom: 20px;
            left: 20px;
            z-index: 99999999;
            display: flex;
            flex-direction: column-reverse;
            gap: 8px;
            font-family: monospace;
        }
        .notifier-toast {
            color: #fff;
            padding: 10px 14px;
            border-radius: 8px;
            box-shadow: 0 2px 10px rgba(0,0,0,0.3);
            opacity: 0;
            transform: translateY(20px);
            transition: all 0.3s ease;
            max-width: 400px;
            white-space: pre-wrap;
            word-break: break-word;
            cursor: pointer;
            min-width: 250px;
        }
        .notifier-toast-count {
            float: right;
            font-size: 0.8em;
            margin-left: 10px;
            opacity: 0.7;
        }
    `;
    (targetDocument.head || targetDocument.documentElement).appendChild(style);

    container.className = 'notifier-container';

    const appendContainer = (doc) => {
        if (isContainerAppended) return;
        // ... (логика appendContainer остается прежней)
        if (doc.body) {
            doc.body.appendChild(container);
            isContainerAppended = true;
            console.log('%c[Notifier] АКТИВИРОВАН. Контейнер добавлен в BODY (Global Context).', 'color: #27ae60; font-weight: bold;');
        } else if (doc.documentElement) {
            doc.documentElement.appendChild(container);
            isContainerAppended = true;
            console.log('%c[Notifier] АКТИВИРОВАН. Контейнер добавлен в HTML (Global Context).', 'color: #27ae60; font-weight: bold;');
        }
    };

    // ... (MutationObserver остается прежним)
    const observer = new MutationObserver(() => {
        if (targetDocument.body || targetDocument.documentElement) {
            appendContainer(targetDocument);
            if (isContainerAppended) {
                observer.disconnect();
            }
        }
    });

    observer.observe(targetDocument, { childList: true, subtree: true });
    appendContainer(targetDocument);


    // -----------------------------------------------------
    // 2. Функция для отображения тоста (с дедупликацией и лимитом)
    // -----------------------------------------------------
    const showToast = (msg, color = '#e74c3c', duration = DURATION, signature = null) => {
        if (!isContainerAppended) {
            appendContainer(targetDocument);
            if (!isContainerAppended) return;
        }

        const cleanedMsg = String(msg).replace(/\u001b\[\d+m/g, '');

        // --- Дедупликация ---
        if (signature && errorLog.has(signature)) {
            const entry = errorLog.get(signature);
            clearTimeout(entry.hideTimeout); // Отменяем старый таймер
            entry.count++;
            entry.timestamp = Date.now();

            const countSpan = entry.toastElement.querySelector('.notifier-toast-count');
            countSpan.textContent = `(x${entry.count})`;

            // Сбрасываем таймер сокрытия
            entry.hideTimeout = createHideTimeout(entry.toastElement, duration);
            return;
        }

        // --- Лимит ---
        if (container.children.length >= MAX_TOASTS) {
            // Удаляем самый старый тост (который находится внизу, т.к. flex-direction: column-reverse)
            container.firstChild.remove();
        }

        const t = targetDocument.createElement('div');
        t.className = 'notifier-toast';
        t.style.background = color;
        t.textContent = cleanedMsg;

        const countSpan = targetDocument.createElement('span');
        countSpan.className = 'notifier-toast-count';
        countSpan.textContent = signature ? '(x1)' : '';
        t.prepend(countSpan); // Префикс счетчика

        container.appendChild(t);

        requestAnimationFrame(() => {
            t.style.opacity = '1';
            t.style.transform = 'translateY(0)';
        });

        const hideTimeout = createHideTimeout(t, duration, signature);

        if (signature) {
            errorLog.set(signature, { count: 1, toastElement: t, timestamp: Date.now(), hideTimeout });
        }

        t.onclick = () => {
            clearTimeout(hideTimeout);
            t.style.opacity = '0';
            t.style.transform = 'translateY(20px)';
            setTimeout(() => {
                t.remove();
                if (signature) errorLog.delete(signature);
            }, 500);
        };
    };

    const createHideTimeout = (t, duration, signature) => {
        return setTimeout(() => {
            t.style.opacity = '0';
            t.style.transform = 'translateY(20px)';
            setTimeout(() => {
                t.remove();
                if (signature) errorLog.delete(signature);
            }, 500);
        }, duration);
    };

    // -----------------------------------------------------
    // 3. Расширенный перехват методов console
    // -----------------------------------------------------
    const formatArgs = (args) => {
        return args.map(a => {
            if (typeof a === 'object' && a !== null) {
                try {
                    // Используем JSON.stringify с защитой от циклических ссылок
                    const cache = new Set();
                    const str = JSON.stringify(a, (key, value) => {
                        if (typeof value === 'object' && value !== null) {
                            if (cache.has(value)) {
                                return '[Circular]';
                            }
                            cache.add(value);
                        }
                        if (key === 'stack' || key === 'target') return undefined;
                        return value;
                    }, 2);
                    return str.substring(0, 500); // Ограничение длины
                } catch (e) {
                    return String(a);
                }
            }
            return String(a);
        }).join(' ');
    };

    const consoleMethods = [
        { name: 'error', prefix: '❌ Console Error:', color: '#e74c3c' },
        // Перехватываем warn только если разрешено в конфигурации
        ...(CATCH_WARN ? [{ name: 'warn', prefix: '⚠️ Console Warning:', color: '#f39c12', duration: 5000 }] : []),
    ];

    consoleMethods.forEach(({ name, prefix, color, duration }) => {
        const originalMethod = console[name];
        if (originalMethod) {
            console[name] = (...args) => {
                originalMethod.apply(console, args);

                const msg = formatArgs(args);
                const signature = `${name}:${msg.substring(0, 100)}`; // Сигнатура для дедупликации
                showToast(`${prefix}\n${msg}`, color, duration, signature);
            };
        }
    });

    // -----------------------------------------------------
    // 4. ГАРАНТИРОВАННЫЙ Перехват непойманных JS ошибок (Uncaught Errors)
    // -----------------------------------------------------
    // ... (Логика Object.defineProperty(window, 'onerror', ...) остается прежней для максимальной надежности)
    let originalOnError = null;

    Object.defineProperty(window, 'onerror', {
        configurable: true,
        enumerable: true,
        get() { return originalOnError; },
        set(newHandler) { originalOnError = newHandler || null; }
    });

    window.addEventListener('error', (event) => {
        const { message, filename: source, lineno, error } = event;

        if (event.target && event.target.localName && event.target.localName !== 'window') {
            return; // Обрабатывается в разделе 6 (Resource Load)
        }

        if (originalOnError) {
            originalOnError(message, source, lineno, event.colno, error);
        }

        const stack = error && error.stack ? `\nStack: ${error.stack.split('\n')[1]}` : '';
        const msg = `💥 JS Error:\n${message}\nSource: ${source || 'N/A'}:${lineno || 'N/A'}${stack}`;
        const signature = `error:${message}:${source}:${lineno}`;
        showToast(msg, '#e74c3c', DURATION, signature);
    }, true);

    // -----------------------------------------------------
    // 5. Перехват необработанных промисов (Unhandled Rejections)
    // -----------------------------------------------------
    window.addEventListener('unhandledrejection', e => {
        const reason = e.reason && e.reason.stack ? e.reason.stack : String(e.reason);
        const shortReason = reason.split('\n')[0];
        const signature = `promise:${shortReason.substring(0, 100)}`;
        showToast(`❌ Promise error:\n${reason}`, '#8e44ad', DURATION, signature);
    });

    // -----------------------------------------------------
    // 6. Перехват ошибок загрузки ресурсов
    // -----------------------------------------------------
    window.addEventListener('error', (e) => {
        if (e.target && e.target.localName && (e.target.localName !== 'window') && e.target.src) {
            if (shouldIgnoreUrl(e.target.src)) {
                console.log(`[Notifier] Ignored resource load error for URL: ${e.target.src}`);
                return;
            }
            const tag = e.target.localName.toUpperCase();
            const src = e.target.src.substring(0, 100);
            const msg = `🖼️ Resource Load Failed (${tag}):\n${src}`;
            const signature = `resource:${tag}:${src}`;
            showToast(msg, '#d35400', DURATION, signature);
        }
    }, true);

    // 7. Перехват сетевых ошибок (XHR)

    const originalXhrOpen = XMLHttpRequest.prototype.open;
    const originalXhrSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function(method, url) {
        this._method = method;
        this._url = url;
        return originalXhrOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function() {
        this.addEventListener('loadend', () => {
            // Проверяем статус. Ошибкой считаем 4xx и 5xx, кроме 401/403 (авторизация/права)
            if (this.status >= 400 && this.status < 600) {
                const url = this._url || 'N/A';
                if (shouldIgnoreUrl(url)) {
                    console.log(`[Notifier] Ignored XHR error for URL: ${url}`);
                    return;
                }
                const status = this.status;
                const statusText = this.statusText || 'Error';
                const method = this._method || 'GET';

                const msg = `⚠️ API Error (${method}):\n${url.substring(0, 100)}\nStatus: ${status} ${statusText}`;
                const signature = `xhr:${method}:${url.substring(0, 50)}:${status}`;

                // Предполагая, что showToast доступна в этой области видимости
                showToast(msg, '#e67e22', DURATION, signature);
            }
        });
        return originalXhrSend.apply(this, arguments);
    };

    // (Продолжение Секции 7: Добавление патча для fetch)

    const originalFetch = window.fetch;

    window.fetch = async function(...args) {
        const urlToCheck = args[0] ? args[0].toString() : '';
        try {
            const response = await originalFetch.apply(this, args);

            // Проверяем статус только после успешного получения ответа
            if (!response.ok) { // response.ok == false для 4xx и 5xx
                if (shouldIgnoreUrl(urlToCheck)) {
                    console.log(`[Notifier] Ignored Fetch status error for URL: ${urlToCheck}`);
                    return response;
                }
                const url = response.url.substring(0, 100);
                const status = response.status;
                const statusText = response.statusText;
                const method = (args[1] && args[1].method) || 'GET';

                const msg = `⚠️ Fetch Error (${method}):\n${url}\nStatus: ${status} ${statusText}`;
                const signature = `fetch:${method}:${url.substring(0, 50)}:${status}`;

                showToast(msg, '#e67e22', DURATION, signature);
            }
            return response;
        } catch (error) {
            if (shouldIgnoreUrl(urlToCheck)) {
                console.log(`[Notifier] Ignored Fetch network error for URL: ${urlToCheck}`);
                throw error; // Важно перебросить ошибку
            }
            // Перехват сетевых ошибок (DNS, нет сети и т.п.)
            const url = args[0].toString().substring(0, 100);
            const msg = `❌ Network Error (Fetch):\n${url}\nReason: ${error.message}`;
            const signature = `fetch:network:${url.substring(0, 50)}`;

            showToast(msg, '#e74c3c', DURATION, signature);
            throw error; // Важно перебросить ошибку, чтобы вызывающий код мог ее обработать
        }
    };

    // -----------------------------------------------------
    // 8. Прослушивание команд от Content Script (через postMessage)
    // -----------------------------------------------------

    // -----------------------------------------------------
    // 7. Прослушивание команд от Content Script (через postMessage)
    // -----------------------------------------------------
    window.addEventListener('message', (event) => {
        if (event.data.type === 'NOTIFIER_COMMAND' && event.data.command === 'clear') {
            // Удаляем все тосты и очищаем лог
            Array.from(container.children).forEach(t => t.remove());
            errorLog.clear();
            console.log('%c[Notifier] Все тосты очищены по команде из Popup.', 'color: #3498db;');
        }
    });

})();