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
    var hostEl = null;
    var btnEl = null;
    var iconEl = null;
    var labelEl = null;
    var pinEl = null;
    var toastEl = null;
    var toastTimer = null;
    var placementTimer = null;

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
          error = typeof result.error === 'string' ? result.error : '保存失败';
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
            finish({ ok: false, error: '保存超时（没有收到保存完成信号）' });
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
        if (!msg.result || !msg.result.ok) {
          showToast((msg.result && msg.result.message) || '同步失败');
        } else {
          showToast('同步完成');
        }
        return;
      }

      if (msg.type === 'sync-busy') {
        busy = true;
        if (busyStage !== 'saving') busyStage = 'syncing';
        if (msg.sync) status.sync = msg.sync;
        render();
        showToast('另一个窗口正在同步…');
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
        '#__genoffice_onedrive_sync .go-od-label{display:inline}' +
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
        '#__genoffice_onedrive_toast.show{opacity:1;transform:translateY(0)}';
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

    function getView() {
      var s = status || {};
      var state = s.state || 'no-file';
      var offline = Boolean(s.offline);
      var view = { kind: 'idle', label: 'OneDrive', color: '#8a8f98', detail: s.detail || '' };

      if (busyStage === 'saving') {
        return {
          kind: 'syncing',
          label: '保存中…',
          color: '#0b66c3',
          detail: '正在保存当前文档，随后立即同步',
        };
      }

      if (busyStage === 'syncing' || syncRunning()) {
        var runningMode =
          (s.sync && s.sync.mode) || s.syncMode || 'full';
        return {
          kind: 'syncing',
          label: runningMode === 'upload-only' ? '上传中…' : '同步中…',
          color: '#0b66c3',
          detail: (s.sync && s.sync.message) || '正在与 OneDrive 同步…',
        };
      }

      if (!networkOnline) {
        return {
          kind: 'off',
          label: '无网络',
          color: '#8a8f98',
          detail: localDirty
            ? '当前无法连接网络；文档有未保存修改，点击会先保存到本地'
            : '当前无法连接网络，恢复后会自动刷新',
        };
      }

      if (offline) {
        return {
          kind: 'pending',
          label: 'OneDrive 离线',
          color: '#b26a00',
          detail: '网络已连接，但暂时无法访问 OneDrive；点击仍会尝试同步',
        };
      }

      if (state === 'quota-full') {
        return {
          kind: 'full',
          label: '空间已满',
          color: '#c62828',
          detail: s.detail || 'OneDrive 可用空间不足，无法上传',
        };
      }

      if (localDirty) {
        return {
          kind: 'pending',
          label: '未同步',
          color: '#b26a00',
          detail: '文档有未保存的修改，点击按钮会先保存再同步',
        };
      }

      if (state === 'synced') {
        view = { kind: 'synced', label: '已同步', color: '#17803d', detail: s.detail || '本地与 OneDrive 一致' };
      } else if (state === 'pending') {
        view = { kind: 'pending', label: '待同步', color: '#b26a00', detail: s.detail || '有本地改动尚未上传' };
      } else if (state === 'out-of-scope') {
        view = { kind: 'out', label: '未同步', color: '#8a8f98', detail: s.detail || '该文件不在 OneDrive 同步范围' };
      } else if (state === 'no-file') {
        view = { kind: 'idle', label: '未保存', color: '#8a8f98', detail: s.detail || '当前文档还没有保存' };
      } else if (state === 'unknown') {
        view = { kind: 'out', label: '状态未知', color: '#8a8f98', detail: s.detail || '暂时无法读取同步状态' };
      }

      if (!wsOpen) {
        view.kind = 'out';
        view.label = '同步服务未运行';
        view.color = '#8a8f98';
        view.detail = '后台助手没有连接，请检查 genoffice-onedrive-sync.service';
      }
      return view;
    }

    function render() {
      if (!btnEl) return;
      var view = getView();
      iconEl.innerHTML = iconFor(view.kind, view.color);
      labelEl.textContent = view.label;
      labelEl.style.color = 'inherit';
      btnEl.setAttribute('aria-label', 'OneDrive：' + view.label);
      btnEl.title =
        view.label +
        (status && status.path ? '\n' + status.path : '') +
        (view.detail ? '\n' + view.detail : '') +
        (status && status.syncMode === 'upload-only'
          ? '\n快速模式：仅上传本地改动（不下载云端改动）'
          : '') +
        (status && status.sync && status.sync.finishedAt && status.sync.ok === false
          ? '\n上次同步：' + (status.sync.message || '失败')
          : '');
      btnEl.style.cursor = syncRunning() ? 'progress' : 'pointer';
      btnEl.style.opacity = syncRunning() ? '0.92' : '1';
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
    }

    function sendSync() {
      statusSeq += 1;
      send({ type: 'sync', requestId: statusSeq, path: currentPath });
    }

    function startSync() {
      if (syncRunning()) return;
      checkDirty();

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
              showToast('已保存到本地，网络恢复后再同步');
            } else {
              showToast(res.error || '保存失败');
            }
            setTimeout(checkDirty, 0);
          });
        } else {
          showToast('当前没有网络连接，无法同步');
        }
        return;
      }

      if (currentPath && status && status.state === 'out-of-scope') {
        showToast((status && status.detail) || '该文件不在 OneDrive 同步范围');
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
            showToast(res.error || '保存失败，已取消同步');
            setTimeout(checkDirty, 0);
            return;
          }
          localDirty = false;
          busyStage = 'syncing';
          render();
          if (!currentPath) {
            // 让服务端按窗口标题再解析一次路径，然后照常做一次全局同步。
            scheduleRefresh(0);
            setTimeout(sendSync, 350);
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
      btnEl.setAttribute('aria-label', 'OneDrive 手动同步');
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

      document.body.appendChild(hostEl);
      document.body.appendChild(toastEl);
      place();
      checkDirty();
      render();
      connect();

      window.addEventListener('resize', place, { passive: true });
      window.addEventListener('online', function () {
        networkOnline = true;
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
