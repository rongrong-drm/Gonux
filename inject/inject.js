/* ==== genoffice-onedrive-sync BEGIN v1 (managed block, do not edit by hand) ==== */
(function () {
  'use strict';
  try {
    var PORT = __PORT__;
    var TOKEN = '__TOKEN__';
    var WS_URL = 'ws://localhost:' + PORT + '/ws?token=' + encodeURIComponent(TOKEN);
    var EDITOR_HOSTS = { docs: 1, sheets: 1, slides: 1, pdf: 1, markdown: 1, html: 1 };
    var SUPPORTED_EXT = /\.(docx|docm|dotx|dotm|xlsx|xlsm|xlsb|csv|tsv|pptx|pptm|potx|pdf|md|markdown|mdown|mkd|html?|htm|txt|odt|ods|odp)$/i;

    var hostName = '';
    try {
      hostName = String(location.host || '');
    } catch (err) {
      hostName = '';
    }
    if (!EDITOR_HOSTS[hostName]) return;

    var electron = require('electron');
    var ipcRenderer = electron && electron.ipcRenderer;
    if (!ipcRenderer) return;

    var currentPath = null;
    var status = { state: 'no-file', title: '未保存', detail: '', sync: {} };
    var ws = null;
    var wsOpen = false;
    var outbox = [];
    var reconnectDelay = 800;
    var reconnectTimer = null;
    var refreshTimer = null;
    var statusSeq = 0;
    var appliedSeq = 0;
    var busy = false;
    var busyStage = null;
    var networkOnline = true;
    var networkBlocked = false;
    try {
      networkOnline = navigator.onLine !== false;
    } catch (err) {
      networkOnline = true;
    }
    var localDirty = false;
    var saveWaiters = [];
    var dirtyPollTimer = null;
    var dirtyObserver = null;
    var observedRibbon = null;
    var lastTitle = '';
    var lastIconKey = '';
    var lastLabelText = '';
    var lastAriaLabel = '';
    var lastButtonTitle = '';
    var lastCursor = '';
    var hostEl = null;
    var btnEl = null;
    var iconEl = null;
    var labelEl = null;
    var pinEl = null;
    var toastEl = null;
    var toastTimer = null;
    var placementTimer = null;
    var movePanelEl = null;
    var moveTitleEl = null;
    var moveDetailEl = null;
    var moveTargetEl = null;
    var moveErrorEl = null;
    var moveCancelEl = null;
    var moveActionEl = null;
    var movePanelOpen = false;
    var moveInFlight = false;
    var moveTargetLoading = false;
    var moveError = '';
    var moveTargetDir = '';
    var moveTargetReady = false;

    /* ---------- i18n ---------- */

    // Replaced at patch time with the contents of inject/i18n.js.
    var I18N = __I18N_OBJECT__;
    var I18N_LANGS = [
      'zh', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'th', 'id', 'ru', 'ar', 'pt',
      'it', 'pl', 'cs', 'nl', 'ms', 'he', 'hi', 'zh-TW', 'vi', 'tr', 'hu'
    ];
    var RTL_LANGS = { ar: true, he: true };
    var lang = 'en';
    var theme = 'light';
    var themeChoice = '';
    var systemThemeQuery = null;
    var dateFormatCache = {};
    var listFormatCache = {};

    function normalizeLang(raw) {
      var value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
      if (!value) return 'en';
      if (/^zh[-_](tw|hk|mo|hant)/.test(value)) return 'zh-TW';
      for (var i = 0; i < I18N_LANGS.length; i += 1) {
        var code = I18N_LANGS[i];
        if (code === 'en' || code === 'zh-TW') continue;
        if (value === code || value.indexOf(code + '-') === 0 || value.indexOf(code + '_') === 0) {
          return code;
        }
      }
      if (/^in\b/.test(value) || /^in[-_]/.test(value)) return 'id';
      if (/^iw\b/.test(value) || /^iw[-_]/.test(value)) return 'he';
      return 'en';
    }

    function isRtl() {
      return RTL_LANGS[lang] === true;
    }

    function t(key, params) {
      var dict = I18N[lang] || I18N.en;
      var text = dict && dict[key];
      if (text === undefined || text === null) {
        text = (I18N.en && I18N.en[key]) || key;
      }
      if (!params) return text;
      return String(text).replace(/\{(\w+)\}/g, function (match, name) {
        return Object.prototype.hasOwnProperty.call(params, name) && params[name] != null
          ? String(params[name])
          : match;
      });
    }

    function formatDate(value) {
      if (!value) return '';
      var date = new Date(value);
      if (isNaN(date.getTime())) return String(value);
      try {
        var formatter = dateFormatCache[lang];
        if (!formatter) {
          formatter = new Intl.DateTimeFormat(lang, {
            dateStyle: 'medium',
            timeStyle: 'short',
          });
          dateFormatCache[lang] = formatter;
        }
        return formatter.format(date);
      } catch (err) {
        return String(value);
      }
    }

    function joinList(items) {
      if (!items || !items.length) return '';
      try {
        var formatter = listFormatCache[lang];
        if (!formatter) {
          formatter = new Intl.ListFormat(lang, { style: 'short', type: 'unit' });
          listFormatCache[lang] = formatter;
        }
        return formatter.format(items);
      } catch (err) {
        return items.join(', ');
      }
    }

    function normalizePathForCompare(value) {
      var text = String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
      return text || '/';
    }

    function isInsidePath(child, parent) {
      var c = normalizePathForCompare(child);
      var p = normalizePathForCompare(parent);
      if (p === '/') return c.charAt(0) === '/';
      return c === p || c.indexOf(p + '/') === 0;
    }

    function dirnameOf(value) {
      var text = normalizePathForCompare(value);
      var idx = text.lastIndexOf('/');
      return idx <= 0 ? '/' : text.slice(0, idx);
    }

    function isOnlineNow() {
      try {
        return networkOnline && navigator.onLine !== false;
      } catch (err) {
        return networkOnline;
      }
    }

    function applyDirection() {
      var dir = isRtl() ? 'rtl' : 'ltr';
      if (hostEl) {
        hostEl.lang = lang;
        hostEl.dir = dir;
      }
      if (toastEl) {
        toastEl.lang = lang;
        toastEl.dir = dir;
      }
      if (movePanelEl) {
        movePanelEl.lang = lang;
        movePanelEl.dir = dir;
      }
    }

    function setLanguage(next) {
      var normalized = normalizeLang(next);
      if (normalized === lang) return;
      lang = normalized;
      applyDirection();
      render();
      place();
      if (movePanelOpen) renderMovePanel();
    }

    function initLanguage() {
      try {
        var navLang = '';
        try {
          navLang = navigator.language || '';
        } catch (err) {
          navLang = '';
        }
        lang = normalizeLang(navLang);
        var pending = ipcRenderer.invoke('app:get-language');
        if (pending && typeof pending.then === 'function') {
          pending.then(
            function (value) {
              setLanguage(value);
            },
            function () {}
          );
        }
        ipcRenderer.on('app:language-changed', function (_event, value) {
          setLanguage(value);
        });
      } catch (err) {
        /* keep the navigator-derived language */
      }
    }

    function prefersDark() {
      try {
        return Boolean(
          systemThemeQuery ? systemThemeQuery.matches : window.matchMedia('(prefers-color-scheme: dark)').matches
        );
      } catch (err) {
        return false;
      }
    }

    function resolveTheme(value) {
      var choice = typeof value === 'string' ? value.trim().toLowerCase() : '';
      if (!choice) choice = themeChoice || 'system';
      themeChoice = choice;
      if (choice === 'dark') return 'dark';
      if (choice === 'light') return 'light';
      return prefersDark() ? 'dark' : 'light';
    }

    function applyTheme(value) {
      theme = resolveTheme(value);
      if (movePanelEl) movePanelEl.dataset.theme = theme;
    }

    function initTheme() {
      try {
        try {
          systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
        } catch (err) {
          systemThemeQuery = null;
        }
        var pending = ipcRenderer.invoke('app:get-theme');
        if (pending && typeof pending.then === 'function') {
          pending.then(
            function (value) {
              applyTheme(value);
            },
            function () {
              applyTheme('system');
            }
          );
        } else {
          applyTheme('system');
        }
        ipcRenderer.on('app:theme-changed', function (_event, value) {
          applyTheme(value);
        });
        if (systemThemeQuery) {
          var onSystemTheme = function () {
            if (!themeChoice || themeChoice === 'system' || themeChoice === 'follow') {
              theme = systemThemeQuery.matches ? 'dark' : 'light';
              if (movePanelEl) movePanelEl.dataset.theme = theme;
            }
          };
          if (systemThemeQuery.addEventListener) {
            systemThemeQuery.addEventListener('change', onSystemTheme);
          } else if (systemThemeQuery.addListener) {
            systemThemeQuery.addListener(onSystemTheme);
          }
        }
      } catch (err) {
        /* CSS variables still carry the theme */
      }
    }

    /* ---------- file-path tracking ---------- */

    function isFilePath(value) {
      return (
        typeof value === 'string' &&
        value.length > 2 &&
        value.length < 4096 &&
        (value.charAt(0) === '/' || /^[A-Za-z]:[\\/]/.test(value)) &&
        SUPPORTED_EXT.test(value)
      );
    }

    function collectPaths(value, out, depth) {
      if (depth > 4 || value === null || value === undefined) return out;
      if (isFilePath(value)) {
        out.push(value);
        return out;
      }
      if (Array.isArray(value)) {
        for (var i = 0; i < value.length; i += 1) collectPaths(value[i], out, depth + 1);
        return out;
      }
      if (typeof value === 'object') {
        var keys = [
          'path',
          'filePath',
          'newPath',
          'savedPath',
          'targetPath',
          'outputPath',
          'sourcePath',
          'file',
          'result',
          'doc',
        ];
        for (var k = 0; k < keys.length; k += 1) {
          if (Object.prototype.hasOwnProperty.call(value, keys[k])) {
            collectPaths(value[keys[k]], out, depth + 1);
          }
        }
      }
      return out;
    }

    function setCurrentPath(nextPath, source) {
      if (!nextPath || nextPath === currentPath) return;
      currentPath = nextPath;
      scheduleRefresh(60);
    }

    var TRACK_CHANNEL = /^(docs|slides|pdf|markdown|html|workbook):.*(open|save|consume|rename|select|reopen|create)/i;
    var SAVE_CHANNEL = /^(docs|slides|workbook|pdf|markdown|html):(save|save-as|save-new|save-to)$/i;

    function getSaveButton() {
      var btn = document.querySelector('.ribbon-tabs .qa-btn');
      if (!btn) btn = document.querySelector('.qa-btn');
      if (btn && btn.tagName !== 'BUTTON') return null;
      return btn || null;
    }

    function buttonDirty() {
      var btn = getSaveButton();
      if (!btn) return null;
      return btn.disabled === false;
    }

    function notifySaveResult(channel, result) {
      var ok = true;
      var error = '';
      if (result && typeof result === 'object') {
        if (result.ok === false || result.error) {
          ok = false;
          error = typeof result.error === 'string' ? result.error : t('saveFailed');
        }
        if (ok) {
          var found = [];
          collectPaths(result, found, 0);
          if (found.length) setCurrentPath(found[found.length - 1], channel);
        }
      }
      if (ok) {
        localDirty = false;
        scheduleRefresh(150);
        setTimeout(checkDirty, 180);
      }
      var waiters = saveWaiters;
      saveWaiters = [];
      for (var i = 0; i < waiters.length; i += 1) {
        try {
          waiters[i]({ ok: ok, error: error, result: result });
        } catch (err) {
          /* ignore */
        }
      }
    }

    function checkDirty() {
      if (busyStage === 'saving') return;
      var dirty = buttonDirty();
      if (dirty === null || dirty === localDirty) {
        attachDirtyObserver();
        return;
      }
      localDirty = dirty;
      render();
      if (!dirty) scheduleRefresh(120);
      attachDirtyObserver();
    }

    function attachDirtyObserver() {
      var ribbon = document.querySelector('.ribbon-tabs');
      if (!ribbon || ribbon === observedRibbon) return;
      if (dirtyObserver) {
        try {
          dirtyObserver.disconnect();
        } catch (err) {
          /* ignore */
        }
      }
      observedRibbon = ribbon;
      try {
        dirtyObserver = new MutationObserver(function () {
          checkDirty();
        });
        dirtyObserver.observe(ribbon, {
          subtree: true,
          attributes: true,
          attributeFilter: ['disabled'],
          childList: true,
        });
      } catch (err) {
        dirtyObserver = null;
      }
    }

    function saveBeforeSync() {
      return new Promise(function (resolve) {
        var btn = getSaveButton();
        if (!btn || btn.disabled) {
          resolve({ ok: true, skipped: true });
          return;
        }
        var settled = false;
        var timeout = null;
        function finish(res) {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          var idx = saveWaiters.indexOf(finish);
          if (idx >= 0) saveWaiters.splice(idx, 1);
          resolve(res);
        }
        saveWaiters.push(finish);
        try {
          btn.click();
        } catch (err) {
          finish({ ok: false, error: String(err) });
          return;
        }
        timeout = setTimeout(function () {
          var current = getSaveButton();
          if (current && current.disabled) {
            finish({ ok: true, fallback: true });
          } else {
            finish({ ok: false, error: t('saveTimeout') });
          }
        }, 12000);
      });
    }

    function observeInvoke(channel, args, result) {
      if (typeof channel !== 'string') return;
      if (SAVE_CHANNEL.test(channel)) {
        try {
          notifySaveResult(channel, result);
        } catch (err) {
          /* ignore */
        }
      }
      if (!TRACK_CHANNEL.test(channel)) return;
      var fromResult = [];
      collectPaths(result, fromResult, 0);
      if (fromResult.length) {
        setCurrentPath(fromResult[fromResult.length - 1], channel);
        return;
      }
      var fromArgs = [];
      if (args) {
        for (var i = args.length - 1; i >= 0; i -= 1) collectPaths(args[i], fromArgs, 0);
      }
      if (fromArgs.length) setCurrentPath(fromArgs[fromArgs.length - 1], channel);
    }

    try {
      var originalInvoke = ipcRenderer.invoke;
      if (typeof originalInvoke === 'function' && !originalInvoke.__genofficeOnedriveWrapped) {
        var wrappedInvoke = function (channel) {
          var args = Array.prototype.slice.call(arguments, 1);
          var promise = originalInvoke.apply(ipcRenderer, arguments);
          try {
            if (promise && typeof promise.then === 'function') {
              promise.then(
                function (result) {
                  try {
                    observeInvoke(channel, args, result);
                  } catch (err) {
                    /* ignore tracking errors */
                  }
                },
                function () {}
              );
            } else {
              observeInvoke(channel, args, promise);
            }
          } catch (err) {
            /* ignore tracking errors */
          }
          return promise;
        };
        wrappedInvoke.__genofficeOnedriveWrapped = true;
        ipcRenderer.invoke = wrappedInvoke;
      }
    } catch (err) {
      /* fall back to document.title resolution on the helper side */
    }

    var EVENTS = [
      'docs:opened',
      'docs:renamed',
      'slides:opened',
      'slides:renamed',
      'pdf:file-renamed',
      'markdown:file-renamed',
      'html:file-renamed',
      'workbook:renamed',
    ];
    for (var ev = 0; ev < EVENTS.length; ev += 1) {
      try {
        ipcRenderer.on(EVENTS[ev], function (_event, payload) {
          var found = [];
          collectPaths(payload, found, 0);
          if (found.length) setCurrentPath(found[found.length - 1], 'event');
        });
      } catch (err) {
        /* ignore */
      }
    }

    /* ---------- websocket ---------- */

    function connect() {
      if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
      try {
        ws = new WebSocket(WS_URL);
      } catch (err) {
        scheduleReconnect();
        return;
      }
      ws.onopen = function () {
        wsOpen = true;
        reconnectDelay = 800;
        while (outbox.length) {
          try {
            ws.send(outbox.shift());
          } catch (err) {
            break;
          }
        }
        scheduleRefresh(0);
      };
      ws.onmessage = function (event) {
        handleMessage(event);
      };
      ws.onclose = function () {
        wsOpen = false;
        ws = null;
        render();
        scheduleReconnect();
      };
      ws.onerror = function () {
        try {
          ws.close();
        } catch (err) {
          /* ignore */
        }
      };
    }

    function scheduleReconnect() {
      if (reconnectTimer) return;
      reconnectTimer = setTimeout(function () {
        reconnectTimer = null;
        connect();
      }, reconnectDelay);
      reconnectDelay = Math.min(15000, Math.round(reconnectDelay * 1.6));
    }

    function send(obj) {
      var data;
      try {
        data = JSON.stringify(obj);
      } catch (err) {
        return;
      }
      if (wsOpen && ws) {
        try {
          ws.send(data);
        } catch (err) {
          outbox.push(data);
        }
      } else {
        outbox.push(data);
        if (outbox.length > 20) outbox.shift();
        connect();
      }
    }

    function scheduleRefresh(delay) {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refreshStatus, typeof delay === 'number' ? delay : 150);
    }

    function refreshStatus() {
      var title = '';
      try {
        title = document.title || '';
      } catch (err) {
        title = '';
      }
      statusSeq += 1;
      send({
        type: 'status',
        requestId: statusSeq,
        path: currentPath || null,
        name: currentPath ? null : title,
      });
    }

    function handleMessage(event) {
      var msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'status' && msg.status) {
        if (typeof msg.requestId === 'number' && msg.requestId < appliedSeq) return;
        if (typeof msg.requestId === 'number') appliedSeq = msg.requestId;
        status = msg.status;
        if (typeof status.networkOnline === 'boolean') {
          var navOnline = true;
          try {
            navOnline = navigator.onLine !== false;
          } catch (err) {
            navOnline = true;
          }
          networkOnline = navOnline && status.networkOnline;
        }
        if (typeof status.networkBlocked === 'boolean') {
          networkBlocked = status.networkBlocked;
        } else if (status.network && typeof status.network.blocked === 'boolean') {
          networkBlocked = status.network.blocked;
        }
        if (status.path && !currentPath && status.state !== 'no-file') currentPath = status.path;
        busy = Boolean(status.sync && status.sync.running);
        render();
        return;
      }

      if (msg.type === 'hello') {
        if (msg.sync && msg.sync.running) {
          busy = true;
          render();
        }
        scheduleRefresh(0);
        return;
      }

      if (msg.type === 'quota') {
        if (msg.quota) status.quota = msg.quota;
        scheduleRefresh(0);
        return;
      }

      if (msg.type === 'sync-progress') {
        busy = true;
        if (busyStage !== 'saving') busyStage = 'syncing';
        if (msg.sync) status.sync = msg.sync;
        if (msg.message) status.sync.message = msg.message;
        render();
        return;
      }

      if (msg.type === 'sync-done') {
        busy = false;
        busyStage = null;
        if (msg.sync) status.sync = msg.sync;
        scheduleRefresh(250);
        setTimeout(checkDirty, 250);
        var toastText = '';
        if (msg.result && msg.result.code) {
          toastText = t(msg.result.code, msg.result.params || {});
        } else if (msg.result && msg.result.message) {
          toastText = msg.result.message;
        } else {
          toastText = msg.result && msg.result.ok ? t('syncDone') : t('failed');
        }
        showToast(toastText);
        return;
      }

      if (msg.type === 'sync-busy') {
        busy = true;
        if (busyStage !== 'saving') busyStage = 'syncing';
        if (msg.sync) status.sync = msg.sync;
        render();
        showToast(t('busyOtherWindow'));
        return;
      }
    }

    /* ---------- UI ---------- */

    function ensureStyle() {
      if (document.getElementById('__genoffice_onedrive_style')) return;
      var style = document.createElement('style');
      style.id = '__genoffice_onedrive_style';
      style.textContent =
        '#__genoffice_onedrive_sync{position:fixed;z-index:2147483647;display:flex;align-items:center;gap:0;' +
        'pointer-events:auto;-webkit-app-region:no-drag;app-region:no-drag}' +
        '#__genoffice_onedrive_sync button{display:flex;align-items:center;gap:4px;padding:2px 8px;' +
        'margin:0;border-radius:6px;border:1px solid var(--border,#d0d4da);' +
        'background:var(--surface,#fff);color:var(--text,#1f2328);font-family:inherit;font-size:12px;' +
        'font-weight:normal;line-height:18px;min-height:23.33px;box-sizing:border-box;cursor:pointer;user-select:none;white-space:nowrap;' +
        'box-shadow:none;transition:background .12s ease,border-color .12s ease;' +
        'pointer-events:auto;-webkit-app-region:no-drag;app-region:no-drag}' +
        '#__genoffice_onedrive_sync button:hover{background:var(--hover,rgba(127,127,127,.10))}' +
        '#__genoffice_onedrive_sync button:active{background:var(--active-bg,rgba(127,127,127,.16))}' +
        '#__genoffice_onedrive_sync .go-od-icon{display:inline-flex;width:14px;height:14px;align-items:center;justify-content:center;flex:none}' +
        '#__genoffice_onedrive_sync .go-od-label{display:inline-block;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}' +
        '#__genoffice_onedrive_sync.compact button{padding:2px 6px;gap:0}' +
        '#__genoffice_onedrive_sync.compact .go-od-label{display:none}' +
        '#__genoffice_onedrive_sync .go-od-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:currentColor}' +
        '#__genoffice_onedrive_sync .go-od-spin{display:inline-block;width:11px;height:11px;border-radius:50%;' +
        'border:2px solid currentColor;border-right-color:transparent;animation:go-od-spin .9s linear infinite}' +
        '@keyframes go-od-spin{to{transform:rotate(360deg)}}' +
        '#__genoffice_onedrive_toast{position:fixed;z-index:2147483647;max-width:min(340px,calc(100vw - 32px));padding:7px 10px;border-radius:8px;' +
        'background:rgba(24,24,27,.92);color:#fff;font-family:inherit;font-size:12px;line-height:1.45;' +
        'box-shadow:0 4px 18px rgba(0,0,0,.28);opacity:0;transform:translateY(4px);transition:opacity .16s,transform .16s;' +
        'pointer-events:none}' +
        '#__genoffice_onedrive_toast.show{opacity:1;transform:translateY(0)}' +
        '#__genoffice_onedrive_move_panel{position:fixed;z-index:2147483647;width:min(360px,calc(100vw - 24px));box-sizing:border-box;' +
        'padding:14px;border-radius:14px;background:var(--surface,#fff);color:var(--text,#1f2328);' +
        'border:1px solid var(--border-strong,var(--border,#d9d9d9));box-shadow:var(--shadow-menu,0 8px 24px rgba(0,0,0,.18));' +
        'font-family:inherit;font-size:12px;line-height:1.45;opacity:0;transform:translateY(-4px);' +
        'transition:opacity .16s ease,transform .16s ease;pointer-events:none;-webkit-app-region:no-drag;app-region:no-drag;' +
        'contain:layout style}' +
        '#__genoffice_onedrive_move_panel.show{opacity:1;transform:translateY(0);pointer-events:auto}' +
        '#__genoffice_onedrive_move_panel[data-theme="dark"]{background:var(--surface,#1e1e1e);color:var(--text,#e4e4e4);' +
        'border-color:var(--border-strong,#555);box-shadow:var(--shadow-menu,0 8px 24px rgba(0,0,0,.55))}' +
        '#__genoffice_onedrive_move_panel .go-od-move-title{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;line-height:1.3}' +
        '#__genoffice_onedrive_move_panel .go-od-move-icon{display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center;' +
        'flex:none;color:var(--color-brand-secondary,var(--accent,#0b66c3))}' +
        '#__genoffice_onedrive_move_panel .go-od-move-detail{margin-top:6px;color:var(--text-secondary,#606366)}' +
        '#__genoffice_onedrive_move_panel[data-theme="dark"] .go-od-move-detail{color:var(--text-secondary,#a0a0a0)}' +
        '#__genoffice_onedrive_move_panel .go-od-move-target{margin-top:8px;padding:7px 9px;border-radius:8px;' +
        'background:var(--color-bg-subtle,var(--hover,#f5f5f5));color:var(--text-secondary,#606366);' +
        'border:1px solid var(--border-subtle,var(--border,#efefef));font-size:11px;word-break:break-all}' +
        '#__genoffice_onedrive_move_panel[data-theme="dark"] .go-od-move-target{background:var(--color-bg-subtle,#2a2a2a);' +
        'color:var(--text-secondary,#a0a0a0);border-color:var(--border-subtle,#3a3a3a)}' +
        '#__genoffice_onedrive_move_panel .go-od-move-error{margin-top:6px;color:var(--color-error,#c62828)}' +
        '#__genoffice_onedrive_move_panel[data-theme="dark"] .go-od-move-error{color:var(--color-error,#ff8a80)}' +
        '#__genoffice_onedrive_move_panel .go-od-move-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}' +
        '#__genoffice_onedrive_move_panel .go-od-move-actions button{display:inline-flex;align-items:center;justify-content:center;' +
        'height:30px;padding:0 12px;border:1px solid var(--color-border-default,var(--border,#e3e6ea));border-radius:10px;' +
        'background:var(--color-bg-page,var(--surface,#fff));color:var(--color-text-primary,var(--text,#1f2328));' +
        'font-family:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap;' +
        'transition:background .15s ease,border-color .15s ease,filter .15s ease;' +
        'pointer-events:auto;-webkit-app-region:no-drag;app-region:no-drag}' +
        '#__genoffice_onedrive_move_panel .go-od-move-actions button:hover:not(:disabled){' +
        'background:var(--color-bg-subtle,var(--hover,#f5f5f5))}' +
        '#__genoffice_onedrive_move_panel .go-od-move-actions button:active:not(:disabled){filter:brightness(.92)}' +
        '#__genoffice_onedrive_move_panel .go-od-move-actions button:disabled{opacity:.5;cursor:default}' +
        '#__genoffice_onedrive_move_panel .go-od-move-primary{background:var(--color-btn-primary,#e4e4e4);' +
        'border-color:var(--color-btn-primary,#e4e4e4);color:var(--color-btn-primary-text,#1e1e1e)}' +
        '#__genoffice_onedrive_move_panel .go-od-move-primary:hover:not(:disabled){' +
        'background:var(--color-btn-primary-hover,#d0d0d0);border-color:var(--color-btn-primary-hover,#d0d0d0)}' +
        '#__genoffice_onedrive_move_panel[data-theme="dark"] .go-od-move-primary{' +
        'background:var(--color-btn-primary,#232425);border-color:var(--color-btn-primary,#232425);' +
        'color:var(--color-btn-primary-text,#fff)}' +
        '#__genoffice_onedrive_move_panel[data-theme="dark"] .go-od-move-primary:hover:not(:disabled){' +
        'background:var(--color-btn-primary-hover,#393a3b);border-color:var(--color-btn-primary-hover,#393a3b)}' +
        '#__genoffice_onedrive_move_panel .go-od-move-secondary{background:transparent;color:var(--color-text-primary,var(--text,#1f2328))}' +
        '#__genoffice_onedrive_move_panel .go-od-move-secondary:hover:not(:disabled){' +
        'background:var(--color-bg-subtle,var(--hover,#f5f5f5))}';
      (document.head || document.documentElement).appendChild(style);
    }

    function cloudSvg(extra) {
      return (
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
        'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M7 18h9.5a3.8 3.8 0 0 0 .55-7.56A5.8 5.8 0 0 0 6.1 10.4 3.9 3.9 0 0 0 7 18Z"/>' +
        (extra || '') +
        '</svg>'
      );
    }

    function iconFor(kind, color) {
      if (kind === 'syncing') return '<span class="go-od-spin"></span>';
      if (kind === 'synced') {
        return cloudSvg('<path d="m9.3 13.6 1.9 1.9 3.7-3.9"/>').replace(
          '<svg ',
          '<svg style="color:' + color + '" '
        );
      }
      if (kind === 'pending') {
        return cloudSvg('<circle cx="15.6" cy="8.1" r="1.5" fill="currentColor" stroke="none"/>').replace(
          '<svg ',
          '<svg style="color:' + color + '" '
        );
      }
      if (kind === 'out') {
        return cloudSvg('<path d="M5 5l14 14" stroke-width="1.8"/>').replace(
          '<svg ',
          '<svg style="color:' + color + '" '
        );
      }
      if (kind === 'full') {
        return cloudSvg(
          '<path d="M12 8.7v4.1"/><circle cx="12" cy="15.8" r="1.05" fill="currentColor" stroke="none"/>'
        ).replace('<svg ', '<svg style="color:' + color + '" ');
      }
      if (kind === 'off') {
        return cloudSvg('<path d="M5 5l14 14" stroke-width="1.8"/>').replace(
          '<svg ',
          '<svg style="color:' + color + '" '
        );
      }
      return cloudSvg('').replace('<svg ', '<svg style="color:' + color + '" ');
    }

    function syncRunning() {
      return Boolean(busyStage) || busy || Boolean(status && status.sync && status.sync.running);
    }

    function detailFor(s) {
      if (!s) return '';
      if (s.detailKey === 'pendingReasons') {
        var reasons = (s.detailParams && s.detailParams.reasons) || [];
        var parts = [];
        for (var i = 0; i < reasons.length; i += 1) {
          var reason = reasons[i];
          if (!reason || !reason.key) continue;
          var reasonParams = reason.params || {};
          if (reason.key === 'reasonSyncStatus' && !reasonParams.status) {
            reasonParams = { status: t('reasonUnknownStatus') };
          }
          parts.push(t(reason.key, reasonParams));
        }
        return joinList(parts);
      }
      if (s.detailKey === 'syncListOnly') {
        var patterns = (s.detailParams && s.detailParams.patterns) || '';
        return t('syncListOnly', { patterns: patterns || t('notSet') });
      }
      if (s.detailKey === 'lastSyncAt') {
        var at = s.detailParams && s.detailParams.at;
        return t('lastSyncAt', { at: formatDate(at) });
      }
      if (s.detailKey) return t(s.detailKey, s.detailParams || {});
      return s.detail || '';
    }

    function syncMessage(sync) {
      if (!sync) return '';
      if (sync.code) return t(sync.code, sync.params || {});
      return sync.message || '';
    }

    function getView() {
      var s = status || {};
      var state = s.state || 'no-file';
      var offline = Boolean(s.offline);
      var view = {
        kind: 'idle',
        label: t('oneDrive'),
        color: '#8a8f98',
        detail: detailFor(s),
      };

      if (busyStage === 'saving') {
        return {
          kind: 'syncing',
          label: t('saving'),
          color: '#0b66c3',
          detail: t('savingDetail'),
        };
      }

      if (busyStage === 'syncing' || syncRunning()) {
        var runningMode = (s.sync && s.sync.mode) || s.syncMode || 'full';
        var quick = runningMode === 'upload-only';
        return {
          kind: 'syncing',
          label: quick ? t('uploading') : t('syncing'),
          color: '#0b66c3',
          detail: syncMessage(s.sync) || t(quick ? 'uploadingDetail' : 'syncingDetail'),
        };
      }

      if (!networkOnline) {
        return {
          kind: 'off',
          label: t('noNetwork'),
          color: '#8a8f98',
          detail: localDirty ? t('noNetworkDirty') : t('noNetworkIdle'),
        };
      }

      if (offline || networkBlocked) {
        return {
          kind: 'pending',
          label: t('offline'),
          color: '#b26a00',
          detail: t('offlineDetail'),
        };
      }

      if (state === 'quota-full') {
        return {
          kind: 'full',
          label: t('storageFull'),
          color: '#c62828',
          detail: detailFor(s) || t('storageFullDetail'),
        };
      }

      if (localDirty) {
        return {
          kind: 'pending',
          label: t('notSynced'),
          color: '#b26a00',
          detail: t('dirtyDetail'),
        };
      }

      if (state === 'synced') {
        view = {
          kind: 'synced',
          label: t('synced'),
          color: '#17803d',
          detail: detailFor(s) || t('syncedDetail'),
        };
      } else if (state === 'pending') {
        view = {
          kind: 'pending',
          label: t('pending'),
          color: '#b26a00',
          detail: detailFor(s) || t('pendingDetail'),
        };
      } else if (state === 'out-of-scope') {
        view = {
          kind: 'out',
          label: t('notSynced'),
          color: '#8a8f98',
          detail: detailFor(s) || t('outOfScopeDetail'),
        };
      } else if (state === 'no-file') {
        view = {
          kind: 'idle',
          label: t(s.titleKey || 'unsaved'),
          color: '#8a8f98',
          detail: detailFor(s) || t('unsavedDetail'),
        };
      } else if (state === 'unknown') {
        view = {
          kind: 'out',
          label: t('unknown'),
          color: '#8a8f98',
          detail: detailFor(s) || t('unknownDetail'),
        };
      } else if (state === 'not-synced') {
        view = {
          kind: 'out',
          label: t(s.titleKey || 'notSynced'),
          color: '#8a8f98',
          detail: detailFor(s) || '',
        };
      }

      if (!wsOpen) {
        view.kind = 'out';
        view.label = t('serviceDown');
        view.color = '#8a8f98';
        view.detail = t('serviceDownDetail');
      }
      return view;
    }

    function render() {
      if (!btnEl) return;
      var view = getView();
      var iconKey = view.kind + '|' + view.color;
      if (iconKey !== lastIconKey) {
        iconEl.innerHTML = iconFor(view.kind, view.color);
        lastIconKey = iconKey;
      }
      if (view.label !== lastLabelText) {
        labelEl.textContent = view.label;
        lastLabelText = view.label;
      }
      labelEl.style.color = 'inherit';
      var ariaLabel = t('ariaLabel', { status: view.label });
      if (ariaLabel !== lastAriaLabel) {
        btnEl.setAttribute('aria-label', ariaLabel);
        lastAriaLabel = ariaLabel;
      }
      var buttonTitle =
        view.label +
        (status && status.path ? '\n' + status.path : '') +
        (view.detail ? '\n' + view.detail : '') +
        (status && status.syncMode === 'upload-only'
          ? '\n' + t('quickModeNote')
          : '') +
        (status && status.sync && status.sync.finishedAt && status.sync.ok === false
          ? '\n' +
            t('lastSyncLabel', {
              message: syncMessage(status.sync) || t('failed'),
            })
          : '');
      if (buttonTitle !== lastButtonTitle) {
        btnEl.title = buttonTitle;
        lastButtonTitle = buttonTitle;
      }
      var running = syncRunning();
      var cursor = running ? 'progress' : 'pointer';
      if (cursor !== lastCursor) {
        btnEl.style.cursor = cursor;
        btnEl.style.opacity = running ? '0.92' : '1';
        lastCursor = cursor;
      }
    }

    function showToast(text) {
      if (!text) return;
      if (!toastEl) return;
      toastEl.textContent = text;
      toastEl.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () {
        toastEl.classList.remove('show');
      }, 3200);
    }

    /* ---------- move-to-OneDrive island ---------- */

    function getDefaultSaveDir() {
      return new Promise(function (resolve) {
        var pending;
        try {
          pending = ipcRenderer.invoke('home:get-default-save-dir');
        } catch (err) {
          resolve('');
          return;
        }
        if (!pending || typeof pending.then !== 'function') {
          resolve('');
          return;
        }
        pending.then(
          function (value) {
            resolve(typeof value === 'string' ? value : '');
          },
          function () {
            resolve('');
          }
        );
      });
    }

    function renderMovePanel() {
      if (!movePanelEl) return;
      moveTitleEl.textContent = t('moveTitle');
      moveDetailEl.textContent = detailFor(status) || t('outOfScopeDetail');
      moveTargetEl.textContent = moveTargetDir || '';
      moveTargetEl.style.display = moveTargetDir ? '' : 'none';
      var errorText =
        moveError ||
        (!moveTargetReady && !moveInFlight && !moveTargetLoading ? t('moveUnavailable') : '');
      moveErrorEl.textContent = errorText;
      moveErrorEl.style.display = errorText ? '' : 'none';
      moveActionEl.textContent = moveInFlight ? t('movingFile') : t('moveAction');
      moveCancelEl.textContent = t('cancel');
      moveActionEl.disabled = moveInFlight || !moveTargetReady;
      moveCancelEl.disabled = moveInFlight;
      applyDirection();
    }

    function showMovePanel() {
      if (!movePanelEl) return;
      movePanelEl.classList.add('show');
      placeMovePanel();
      var raf =
        (window && window.requestAnimationFrame) ||
        function (fn) {
          setTimeout(fn, 0);
        };
      raf(function () {
        placeMovePanel();
      });
    }

    function closeMovePanel() {
      movePanelOpen = false;
      moveInFlight = false;
      moveTargetLoading = false;
      moveError = '';
      if (movePanelEl) movePanelEl.classList.remove('show');
    }

    function placeMovePanel() {
      if (!movePanelEl || !movePanelOpen || !hostEl) return;
      var rect = hostEl.getBoundingClientRect();
      var width = movePanelEl.offsetWidth || 340;
      var height = movePanelEl.offsetHeight || 140;
      var viewportHeight = window.innerHeight || 800;
      var margin = 8;
      var right = Math.max(
        8,
        Math.min(window.innerWidth - rect.right, window.innerWidth - width - 8)
      );
      var top = rect.bottom + margin;
      if (top + height > viewportHeight - 8) {
        var above = rect.top - height - margin;
        top = above >= 8 ? above : Math.max(8, viewportHeight - height - 8);
      }
      movePanelEl.style.right = right + 'px';
      movePanelEl.style.left = 'auto';
      movePanelEl.style.top = Math.max(8, top) + 'px';
      movePanelEl.style.bottom = 'auto';
    }

    function onMovePanelPointerDown(event) {
      if (!movePanelOpen || moveInFlight) return;
      var target = event && event.target;
      if (movePanelEl && movePanelEl.contains(target)) return;
      if (hostEl && hostEl.contains(target)) return;
      closeMovePanel();
    }

    function onMovePanelKeyDown(event) {
      if (!movePanelOpen || moveInFlight || !event) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMovePanel();
      }
    }

    function place() {
      if (!hostEl) return;
      var compact = window.innerWidth < 500;
      if (hostEl.classList.contains('compact') !== compact) {
        hostEl.classList.toggle('compact', compact);
      }
      var h = hostEl.offsetHeight || 26;
      var tabs = document.querySelector('.ribbon-tabs');
      if (tabs) {
        var rect = tabs.getBoundingClientRect();
        if (rect.height > 12 && rect.top > -4 && rect.top < 140 && rect.width > 200) {
          var cluster = document.querySelector('.ribbon-mode-cluster');
          var right = 12;
          var top = rect.top + (rect.height - h) / 2;
          if (cluster) {
            var c = cluster.getBoundingClientRect();
            if (c.width > 0) {
              right = window.innerWidth - c.left + 4;
              top = c.top + (c.height - h) / 2;
            }
          }
          right = Math.max(8, Math.min(right, window.innerWidth - (compact ? 48 : 130)));
          hostEl.style.right = right + 'px';
          hostEl.style.top = Math.max(0, top) + 'px';
          hostEl.style.bottom = 'auto';
          hostEl.dataset.placement = 'ribbon';
          if (toastEl) {
            toastEl.style.right = right + 'px';
            toastEl.style.top = Math.max(30, rect.top + rect.height + 8) + 'px';
            toastEl.style.bottom = 'auto';
          }
          if (movePanelOpen) placeMovePanel();
          return;
        }
      }
      hostEl.style.right = '16px';
      hostEl.style.top = 'auto';
      hostEl.style.bottom = '18px';
      hostEl.dataset.placement = 'float';
      if (toastEl) {
        toastEl.style.right = '16px';
        toastEl.style.top = 'auto';
        toastEl.style.bottom = '56px';
      }
      if (movePanelOpen) placeMovePanel();
    }

    function sendSync() {
      statusSeq += 1;
      send({ type: 'sync', requestId: statusSeq, path: currentPath });
    }

    function beginSync() {
      if (syncRunning()) return;
      busyStage = 'syncing';
      busy = true;
      render();
      scheduleRefresh(0);
      setTimeout(sendSync, 80);
    }

    function openMovePanel() {
      if (!currentPath || moveInFlight || !movePanelEl) return;
      moveError = '';
      movePanelOpen = true;
      moveTargetLoading = true;
      moveTargetDir = (status && status.syncDir) || '';
      moveTargetReady = false;
      renderMovePanel();
      if (toastEl) toastEl.classList.remove('show');
      showMovePanel();
      getDefaultSaveDir().then(function (defaultDir) {
        if (!movePanelOpen) return;
        moveTargetLoading = false;
        var syncDir = (status && status.syncDir) || '';
        var target = syncDir;
        if (defaultDir && syncDir && isInsidePath(defaultDir, syncDir)) {
          target = defaultDir;
        }
        moveTargetDir = target;
        var sameDir =
          Boolean(target) &&
          dirnameOf(currentPath) === normalizePathForCompare(target);
        if (!target || (sameDir && status && status.detailKey !== 'outsideSyncDir')) {
          moveTargetReady = false;
          moveError = t('moveUnavailable');
        } else {
          moveTargetReady = true;
        }
        renderMovePanel();
        placeMovePanel();
      });
    }

    function moveCurrentFile() {
      if (moveInFlight || !moveTargetReady || !currentPath) return;
      moveInFlight = true;
      moveError = '';
      renderMovePanel();
      var source = currentPath;
      var target = moveTargetDir;
      var proceed;
      if (localDirty) {
        busyStage = 'saving';
        busy = true;
        render();
        proceed = saveBeforeSync().then(function (res) {
          busyStage = null;
          busy = false;
          render();
          if (!res.ok) {
            moveInFlight = false;
            moveError = res.error || t('saveFailed');
            renderMovePanel();
            return false;
          }
          localDirty = false;
          return true;
        });
      } else {
        proceed = Promise.resolve(true);
      }

      proceed
        .then(function (ok) {
          if (!ok) return null;
          return ipcRenderer.invoke('home:move-paths', [source], target, 'keepBoth');
        })
        .then(function (result) {
          if (!result) {
            moveInFlight = false;
            moveError = t('moveUnavailable');
            renderMovePanel();
            return;
          }
          if (result.moved && result.moved.length) {
            setCurrentPath(result.moved[0].to, 'move');
            closeMovePanel();
            if (!isOnlineNow()) {
              showToast(t('movedOffline'));
              return;
            }
            beginSync();
            return;
          }
          if (
            normalizePathForCompare(dirnameOf(source)) === normalizePathForCompare(target)
          ) {
            closeMovePanel();
            if (!isOnlineNow()) {
              showToast(t('movedOffline'));
              return;
            }
            beginSync();
            return;
          }
          if (result.failed && result.failed.length) {
            moveError = result.failed[0].error || t('moveFailed');
          } else if (result.conflicts && result.conflicts.length) {
            moveError = t('moveFailed');
          } else {
            moveError = t('moveUnavailable');
          }
          moveInFlight = false;
          renderMovePanel();
        })
        .catch(function (err) {
          moveInFlight = false;
          moveError = String(err || '') || t('moveUnavailable');
          renderMovePanel();
        });
    }

    function startSync() {
      if (syncRunning()) return;
      checkDirty();

      if (currentPath && status && status.state === 'out-of-scope') {
        openMovePanel();
        return;
      }

      if (movePanelOpen) closeMovePanel();

      if (!networkOnline) {
        if (localDirty) {
          busyStage = 'saving';
          busy = true;
          render();
          saveBeforeSync().then(function (res) {
            busy = false;
            busyStage = null;
            render();
            if (res.ok) {
              showToast(t('savedOffline'));
            } else {
              showToast(res.error || t('saveFailed'));
            }
            setTimeout(checkDirty, 0);
          });
        } else {
          showToast(t('noNetworkCannotSync'));
        }
        return;
      }

      // 没有识别到路径时也先尝试保存：保存 IPC 会带回真实路径；
      // 对已经保存过的文档，保存按钮会直接原地保存，不会弹另存为。
      if (localDirty || !currentPath) {
        busyStage = 'saving';
        busy = true;
        render();
        saveBeforeSync().then(function (res) {
          if (!res.ok) {
            busy = false;
            busyStage = null;
            render();
            showToast(res.error || t('saveCancelled'));
            setTimeout(checkDirty, 0);
            return;
          }
          localDirty = false;
          busyStage = 'syncing';
          render();
          if (!currentPath) {
            // 让服务端按窗口标题再解析一次路径，然后照常做一次全局同步。
            scheduleRefresh(0);
            setTimeout(function () {
              if (status && status.state === 'out-of-scope') {
                openMovePanel();
              } else {
                sendSync();
              }
            }, 400);
          } else {
            setTimeout(sendSync, 80);
          }
        });
        return;
      }

      busyStage = 'syncing';
      busy = true;
      render();
      sendSync();
    }

    function initUI() {
      if (hostEl || !document.body) return;
      ensureStyle();

      hostEl = document.createElement('div');
      hostEl.id = '__genoffice_onedrive_sync';
      hostEl.dataset.placement = 'ribbon';

      btnEl = document.createElement('button');
      btnEl.type = 'button';
      btnEl.setAttribute('aria-label', t('manualSync'));
      iconEl = document.createElement('span');
      iconEl.className = 'go-od-icon';
      labelEl = document.createElement('span');
      labelEl.className = 'go-od-label';
      btnEl.appendChild(iconEl);
      btnEl.appendChild(labelEl);
      hostEl.appendChild(btnEl);

      btnEl.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        startSync();
      });

      toastEl = document.createElement('div');
      toastEl.id = '__genoffice_onedrive_toast';

      movePanelEl = document.createElement('div');
      movePanelEl.id = '__genoffice_onedrive_move_panel';
      movePanelEl.setAttribute('role', 'dialog');

      var moveTitleRow = document.createElement('div');
      moveTitleRow.className = 'go-od-move-title';
      var moveIcon = document.createElement('span');
      moveIcon.className = 'go-od-move-icon';
      moveIcon.innerHTML = cloudSvg('');
      moveTitleEl = document.createElement('span');
      moveTitleRow.appendChild(moveIcon);
      moveTitleRow.appendChild(moveTitleEl);

      moveDetailEl = document.createElement('div');
      moveDetailEl.className = 'go-od-move-detail';
      moveTargetEl = document.createElement('div');
      moveTargetEl.className = 'go-od-move-target';
      moveErrorEl = document.createElement('div');
      moveErrorEl.className = 'go-od-move-error';

      var moveActions = document.createElement('div');
      moveActions.className = 'go-od-move-actions';
      moveCancelEl = document.createElement('button');
      moveCancelEl.type = 'button';
      moveCancelEl.className = 'go-od-move-secondary';
      moveActionEl = document.createElement('button');
      moveActionEl.type = 'button';
      moveActionEl.className = 'go-od-move-primary';
      moveActions.appendChild(moveCancelEl);
      moveActions.appendChild(moveActionEl);

      movePanelEl.appendChild(moveTitleRow);
      movePanelEl.appendChild(moveDetailEl);
      movePanelEl.appendChild(moveTargetEl);
      movePanelEl.appendChild(moveErrorEl);
      movePanelEl.appendChild(moveActions);
      movePanelEl.dataset.theme = theme;

      moveCancelEl.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        closeMovePanel();
      });
      moveActionEl.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        moveCurrentFile();
      });

      document.body.appendChild(hostEl);
      document.body.appendChild(toastEl);
      document.body.appendChild(movePanelEl);
      applyDirection();
      place();
      checkDirty();
      render();
      connect();

      document.addEventListener('pointerdown', onMovePanelPointerDown, true);
      document.addEventListener('keydown', onMovePanelKeyDown, true);

      window.addEventListener('resize', place, { passive: true });
      window.addEventListener('online', function () {
        networkOnline = true;
        networkBlocked = false;
        render();
        connect();
        scheduleRefresh(0);
      });
      window.addEventListener('offline', function () {
        networkOnline = false;
        render();
      });
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
          connect();
          scheduleRefresh(100);
          place();
          checkDirty();
        }
      });

      var IMMEDIATE_EVENTS = ['beforeinput', 'input', 'paste', 'cut', 'drop', 'keyup', 'pointerup', 'mouseup'];
      for (var ie = 0; ie < IMMEDIATE_EVENTS.length; ie += 1) {
        document.addEventListener(
          IMMEDIATE_EVENTS[ie],
          function () {
            setTimeout(checkDirty, 0);
            setTimeout(checkDirty, 80);
          },
          true
        );
      }
      setInterval(checkDirty, 250);
      if (window.ResizeObserver) {
        try {
          var ro = new ResizeObserver(function () {
            place();
          });
          var tabs = document.querySelector('.ribbon-tabs');
          if (tabs) ro.observe(tabs);
        } catch (err) {
          /* ignore */
        }
      }
      clearInterval(placementTimer);
      placementTimer = setInterval(place, 1500);
      setInterval(function () {
        var title = '';
        try {
          title = document.title || '';
        } catch (err) {
          title = '';
        }
        if (title !== lastTitle) {
          lastTitle = title;
          scheduleRefresh(250);
        }
      }, 1000);
      setInterval(function () {
        if (document.visibilityState !== 'visible') return;
        if (!currentPath) return;
        refreshStatus();
      }, 15000);
    }

    initLanguage();
    initTheme();

    if (document.body) {
      initUI();
    } else {
      document.addEventListener('DOMContentLoaded', initUI, { once: true });
    }
  } catch (err) {
    try {
      console.error('[genoffice-onedrive-sync]', err);
    } catch (ignored) {
      /* ignore */
    }
  }
})();
/* ==== genoffice-onedrive-sync END ==== */
