#!/usr/bin/env node
'use strict';

/*
 * GenOffice ⇄ OneDrive manual-sync helper.
 *
 * Runs as a per-user systemd service, listens on loopback WebSocket for the
 * button injected into GenOffice's preload scripts, answers "is this file in
 * sync?" and, on request, performs one immediate `onedrive --sync`.
 *
 * The app's CSP already allows ws://localhost:* (connect-src), so the
 * renderer can talk to this service without any CDP/debug port.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { WebSocketServer } = require('ws');

const DATA_DIR =
  process.env.GENOFFICE_ONEDRIVE_DATA ||
  path.join(os.homedir(), '.local', 'share', 'genoffice-onedrive');
const PORT = Number(process.env.GENOFFICE_ONEDRIVE_PORT || 47823);
const ONEDRIVE_CONFIG_DIR =
  process.env.ONEDRIVE_CONFIG_DIR || path.join(os.homedir(), '.config', 'onedrive');
const GENOFFICE_CONFIG_DIR =
  process.env.GENOFFICE_CONFIG_DIR || path.join(os.homedir(), '.config', 'GenOffice');
const ONEDRIVE_BIN = process.env.ONEDRIVE_BIN || '/usr/bin/onedrive';
const SYNC_TIMEOUT_MS = Number(process.env.GENOFFICE_ONEDRIVE_SYNC_TIMEOUT || 180000);
const QUOTA_CACHE_MS = 10 * 60 * 1000;
const UPLOAD_ONLY = /^(1|true|yes|on)$/i.test(
  String(process.env.GENOFFICE_ONEDRIVE_UPLOAD_ONLY || '').trim()
);
const TOKEN_FILE = path.join(DATA_DIR, 'token');
const LOG_FILE = path.join(DATA_DIR, 'helper.log');

const SUPPORTED_EXT = /\.(docx|docm|dotx|dotm|xlsx|xlsm|xlsb|csv|tsv|pptx|pptm|potx|pdf|md|markdown|mdown|mkd|html?|htm|txt|odt|ods|odp)$/i;

function log(...args) {
  const line = `${new Date().toISOString()} ${args.join(' ')}\n`;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line);
  } catch {
    /* logging must never break a request */
  }
  process.stdout.write(line);
}

function ensureToken() {
  try {
    const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* create below */
  }
  const token = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(TOKEN_FILE, token + '\n', { mode: 0o600 });
  return token;
}

function expandHome(value) {
  if (!value) return value;
  let out = value.replace(/\$\{HOME\}/g, os.homedir()).replace(/^\$HOME/, os.homedir());
  if (out === '~') out = os.homedir();
  else if (out.startsWith('~/')) out = path.join(os.homedir(), out.slice(2));
  return out;
}

function readOnedriveConfig() {
  const result = {
    configDir: ONEDRIVE_CONFIG_DIR,
    syncDir: path.join(os.homedir(), 'OneDrive'),
    monitorIntervalSeconds: 600,
    raw: {},
  };
  let text = '';
  try {
    text = fs.readFileSync(path.join(ONEDRIVE_CONFIG_DIR, 'config'), 'utf8');
  } catch {
    return result;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result.raw[key] = value;
    if (key === 'sync_dir') result.syncDir = path.resolve(expandHome(value));
    if (key === 'monitor_interval') {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) result.monitorIntervalSeconds = n;
    }
  }
  return result;
}

function readSyncList() {
  try {
    return fs
      .readFileSync(path.join(ONEDRIVE_CONFIG_DIR, 'sync_list'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && !line.startsWith(';'));
  } catch {
    return [];
  }
}

function globToRegExp(pattern) {
  let out = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*';
        i += 1;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(out + '$');
}

function isInSyncList(relativePath, patterns) {
  if (!patterns.length) return true;
  let included = false;
  for (const raw of patterns) {
    const negated = raw.startsWith('!');
    const pattern = (negated ? raw.slice(1) : raw)
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');
    if (!pattern) continue;
    const hit =
      relativePath === pattern ||
      relativePath.startsWith(pattern + '/') ||
      globToRegExp(pattern).test(relativePath);
    if (hit) included = !negated;
  }
  return included;
}

function readItemsSnapshot() {
  const source = path.join(ONEDRIVE_CONFIG_DIR, 'items.sqlite3');
  if (!fs.existsSync(source)) return null;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'genoffice-onedrive-'));
    try {
      for (const suffix of ['', '-wal', '-shm']) {
        const from = source + suffix;
        if (fs.existsSync(from)) fs.copyFileSync(from, path.join(tmp, 'items.sqlite3' + suffix));
      }
      const db = new DatabaseSync(path.join(tmp, 'items.sqlite3'), { readOnly: true });
      try {
        const rows = db
          .prepare(
            'SELECT driveId, id, name, parentId, type, size, mtime, syncStatus FROM item'
          )
          .all();
        return rows;
      } finally {
        db.close();
      }
    } catch (err) {
      lastError = err;
      const until = Date.now() + 80;
      while (Date.now() < until) {
        /* tiny synchronous backoff; the DB is rewritten by the monitor */
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  log('readItemsSnapshot failed:', String(lastError && lastError.message));
  return null;
}

function buildRemotePathMap(rows) {
  const byKey = new Map();
  for (const row of rows) byKey.set(`${row.driveId}\u0000${row.id}`, row);
  const cache = new Map();
  const visiting = new Set();

  function resolve(row) {
    const key = `${row.driveId}\u0000${row.id}`;
    if (cache.has(key)) return cache.get(key);
    if (visiting.has(key)) return '';
    if (row.type === 'root' || row.name === 'root') {
      cache.set(key, '');
      return '';
    }
    visiting.add(key);
    let parentPath = '';
    if (row.parentId) {
      const parent = byKey.get(`${row.driveId}\u0000${row.parentId}`);
      if (parent && parent !== row) parentPath = resolve(parent);
    }
    visiting.delete(key);
    const name = row.name;
    const full = parentPath ? `${parentPath}/${name}` : name;
    cache.set(key, full);
    return full;
  }

  const map = new Map();
  for (const row of rows) {
    if (row.type !== 'file') continue;
    map.set(resolve(row), row);
  }
  return map;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readMonitorStatus() {
  const status = readJson(path.join(ONEDRIVE_CONFIG_DIR, 'monitor-status.json'));
  if (!status) return null;
  const conditions = status.conditions || {};
  return {
    pid: status.pid || null,
    reachable: conditions.onedrive_reachability === 'reachable',
    reachability: conditions.onedrive_reachability || 'unknown',
    systemTime: conditions.system_time || 'unknown',
    state: (status.process && status.process.state) || 'unknown',
    monitor: Boolean(status.mode && status.mode.monitor),
    lastCycleAt: (status.sync && status.sync.last_cycle && status.sync.last_cycle.completed_at) || null,
    lastSuccessAt: (status.sync && status.sync.last_successful_sync_at) || null,
    lastResult:
      (status.sync && status.sync.last_cycle && status.sync.last_cycle.result) || null,
    uploadFailures:
      (status.sync && status.sync.last_cycle && status.sync.last_cycle.upload_failures) || 0,
    downloadFailures:
      (status.sync && status.sync.last_cycle && status.sync.last_cycle.download_failures) || 0,
  };
}

// Layered "can OneDrive actually work?" probe.
//
// A TCP connect to graph.microsoft.com:443 proves very little: captive portals,
// transparent proxies, DNS hijacking and TLS interception all complete the
// handshake and then serve a login page or an error. So probe the real Graph
// API over TLS and require a genuine Microsoft response (a 401 for the
// unauthenticated /me/drive call carries a `request-id` header). Only a probe
// that fails before the connection is classified as "offline"; anything that
// connects but does not answer like Microsoft Graph is "blocked".
//
// Cached: successes for 15s, failures for 3s so a restored network shows up fast.
const PROBE_URL =
  process.env.GENOFFICE_ONEDRIVE_PROBE_URL ||
  'https://graph.microsoft.com/v1.0/me/drive/root?$select=id';
const PROBE_TIMEOUT_MS = 4000;

let networkCache = {
  at: 0,
  result: { state: 'online', reason: 'unknown', statusCode: null, latencyMs: null },
};
let networkPending = null;

// Microsoft Graph always returns a request-id (and usually the AGS diagnostic
// header), even on 401/403. A captive portal or intercepting proxy will not.
function looksLikeGraphResponse(res, body) {
  const headers = res.headers || {};
  if (headers['request-id'] || headers['x-ms-ags-diagnostic']) return true;
  const type = String(headers['content-type'] || '');
  if (!/application\/json/i.test(type)) return false;
  return /"(error|@odata\.[a-z]+)"\s*:/.test(body);
}

function classifyProbeError(err) {
  const code = (err && err.code) || '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NODATA') {
    return { state: 'offline', reason: 'dns' };
  }
  if (
    code === 'ECONNREFUSED' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'ENETDOWN' ||
    code === 'ETIMEDOUT'
  ) {
    return { state: 'offline', reason: code === 'ETIMEDOUT' ? 'timeout' : 'connect' };
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || /CERT|SSL|TLS/i.test(code)) {
    return { state: 'blocked', reason: /CERT|SSL|TLS/i.test(code) ? 'tls' : 'reset' };
  }
  return { state: 'blocked', reason: 'network' };
}

function probeNetwork() {
  const now = Date.now();
  const ttl = networkCache.result.state === 'online' ? 15000 : 3000;
  if (now - networkCache.at < ttl) return Promise.resolve(networkCache.result);
  if (networkPending) return networkPending;

  networkPending = new Promise((resolve) => {
    let settled = false;
    let req;
    let deadline;
    const startedAt = Date.now();
    const finish = (state, reason, extra) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      const result = {
        state,
        reason,
        statusCode: (extra && extra.statusCode) || null,
        latencyMs: Date.now() - startedAt,
        at: Date.now(),
      };
      networkCache = { at: result.at, result };
      networkPending = null;
      try {
        if (req) req.destroy();
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    try {
      req = https.request(
        PROBE_URL,
        {
          method: 'GET',
          agent: false,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Gonux-Network-Probe/1.0',
          },
        },
        (res) => {
          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            if (size >= 8192) return;
            chunks.push(chunk);
            size += chunk.length;
          });
          res.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            if (!looksLikeGraphResponse(res, body)) {
              // Connected and got HTTP back, but not Microsoft Graph: captive
              // portal, proxy interstitial, DNS hijack or TLS interception.
              finish('blocked', 'unexpected-response', { statusCode: res.statusCode });
              return;
            }
            if (res.statusCode >= 500) {
              finish('blocked', 'service-error', { statusCode: res.statusCode });
              return;
            }
            finish('online', 'ok', { statusCode: res.statusCode });
          });
          res.on('error', () => finish('blocked', 'response'));
        }
      );
    } catch (err) {
      const { state, reason } = classifyProbeError(err);
      finish(state, reason);
      return;
    }

    req.setTimeout(PROBE_TIMEOUT_MS, () => {
      const err = new Error('probe timeout');
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    });
    deadline = setTimeout(() => {
      const err = new Error('probe deadline');
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    }, PROBE_TIMEOUT_MS + 2000);
    if (deadline.unref) deadline.unref();
    req.on('error', (err) => {
      const { state, reason } = classifyProbeError(err);
      finish(state, reason);
    });
    req.end();
  });
  return networkPending;
}

function publicNetwork(result) {
  return {
    state: result.state,
    online: result.state !== 'offline',
    oneDrive: result.state === 'online',
    blocked: result.state === 'blocked',
    reason: result.reason,
    statusCode: result.statusCode,
    latencyMs: result.latencyMs,
    checkedAt: result.at ? new Date(result.at).toISOString() : null,
  };
}

let syncState = {
  running: false,
  mode: null,
  code: null,
  params: null,
  stage: 'idle',
  startedAt: null,
  finishedAt: null,
  ok: null,
  message: null,
  outputTail: null,
};

function defaultSyncMode() {
  return UPLOAD_ONLY ? 'upload-only' : 'full';
}

function normalizeSyncMode(value) {
  return value === 'upload-only' || value === 'full' ? value : defaultSyncMode();
}

function syncArgs(mode) {
  const args = ['--sync', '--verbose'];
  if (mode === 'upload-only') {
    // Fast path: push local changes only. --no-remote-delete keeps a quick
    // upload from mirroring local deletions into the cloud.
    args.push('--upload-only', '--no-remote-delete');
  }
  return args;
}

function publicSyncState() {
  return {
    running: syncState.running,
    mode: syncState.mode,
    code: syncState.code,
    params: syncState.params,
    stage: syncState.stage,
    startedAt: syncState.startedAt,
    finishedAt: syncState.finishedAt,
    ok: syncState.ok,
    message: syncState.message,
    outputTail: syncState.outputTail,
  };
}

function localEpochSeconds(stat) {
  return Math.floor(stat.mtimeMs / 1000);
}

function remoteEpochSeconds(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n < 1024 * 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  return `${(n / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`;
}

/* ---------- OneDrive drive quota ---------- */

let quotaCache = null;
let quotaFetchedAt = 0;
let quotaAttemptAt = 0;
let quotaPending = null;

// `onedrive --display-quota` prints lines such as:
//   Remaining: 123.45 GB (132560613376 bytes)
//   State:     normal | nearing | critical | exceeded
function parseQuotaOutput(text) {
  if (!text || /quota information is being restricted/i.test(text)) return null;
  const bytesOf = (name) => {
    const m = text.match(
      new RegExp(`^${name}:\\s*([\\d.]+)\\s*GB\\s*\\((\\d+)\\s*bytes\\)`, 'im')
    );
    return m ? Number(m[2]) : null;
  };
  const stateMatch = text.match(/^State:\s*([A-Za-z_-]+)/im);
  const remaining = bytesOf('Remaining');
  if (!stateMatch && remaining === null) return null;
  return {
    state: stateMatch ? stateMatch[1].toLowerCase() : 'unknown',
    remaining,
    total: bytesOf('Total'),
    used: bytesOf('Used'),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchQuota() {
  if (quotaPending) return quotaPending;
  if (syncState.running) return null;
  quotaAttemptAt = Date.now();
  quotaPending = (async () => {
    const r = await runCommand(ONEDRIVE_BIN, ['--display-quota'], 20000);
    const text = `${r.stdout}\n${r.stderr}`;
    if (r.code !== 0 && !/quota information/i.test(text)) {
      log(
        'quota query failed:',
        r.timedOut ? 'timeout' : `exit ${r.code}`,
        tail(text, 300)
      );
      return null;
    }
    const quota = parseQuotaOutput(text);
    if (quota) {
      quotaCache = quota;
      quotaFetchedAt = Date.now();
      broadcast({ type: 'quota', quota: publicQuota() });
    }
    return quota;
  })()
    .catch((err) => {
      log('quota query error:', String(err));
      return null;
    })
    .finally(() => {
      quotaPending = null;
    });
  return quotaPending;
}

function refreshQuotaIfStale() {
  if (syncState.running || quotaPending) return;
  const now = Date.now();
  if (quotaCache && now - quotaFetchedAt < QUOTA_CACHE_MS) return;
  if (now - quotaAttemptAt < 60000) return;
  quotaAttemptAt = now;
  void fetchQuota();
}

function publicQuota() {
  if (!quotaCache) return null;
  return {
    state: quotaCache.state,
    remaining: quotaCache.remaining,
    remainingLabel: quotaCache.remaining === null ? '' : formatBytes(quotaCache.remaining),
    total: quotaCache.total,
    totalLabel: quotaCache.total === null ? '' : formatBytes(quotaCache.total),
    used: quotaCache.used,
    usedLabel: quotaCache.used === null ? '' : formatBytes(quotaCache.used),
    updatedAt: quotaCache.updatedAt,
  };
}

function resolveByDocumentName(name) {
  if (!name || typeof name !== 'string') return null;
  const base = path.basename(name.trim());
  if (!SUPPORTED_EXT.test(base)) return null;
  const candidates = [];
  const openDocs = readJson(path.join(GENOFFICE_CONFIG_DIR, 'open-documents.json'));
  if (openDocs && Array.isArray(openDocs.paths)) candidates.push(...openDocs.paths);
  const recent = readJson(path.join(GENOFFICE_CONFIG_DIR, 'recent.json'));
  if (Array.isArray(recent)) candidates.push(...recent);
  const matches = Array.from(
    new Set(candidates.filter((p) => typeof p === 'string' && path.basename(p) === base))
  );
  if (matches.length === 1) return matches[0];
  return null;
}

function computeStatus(input) {
  const requestPath =
    input && typeof input.path === 'string' && input.path.trim() ? input.path.trim() : null;
  let filePath = requestPath;
  let resolvedFrom = null;
  if (!filePath && input && input.name) {
    filePath = resolveByDocumentName(input.name);
    if (filePath) resolvedFrom = 'document-name';
  }

  const cfg = readOnedriveConfig();
  const monitor = readMonitorStatus();
  const base = {
    generatedAt: new Date().toISOString(),
    path: filePath || null,
    requestedPath: requestPath,
    resolvedFrom,
    syncDir: cfg.syncDir,
    monitor,
    syncMode: defaultSyncMode(),
    quota: publicQuota(),
    sync: publicSyncState(),
  };

  if (!filePath) {
    return {
      ...base,
      state: 'no-file',
      titleKey: 'untitled',
      detailKey: 'noSavedFile',
      title: '未识别文件',
      detail: '当前窗口还没有保存过的文件',
      offline: monitor ? !monitor.reachable : false,
    };
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return {
      ...base,
      state: 'no-file',
      titleKey: 'fileMissing',
      detailKey: 'fileMovedDeleted',
      title: '文件不存在',
      detail: '文件可能已被移动或删除',
      offline: monitor ? !monitor.reachable : false,
    };
  }
  if (!stat.isFile()) {
    return {
      ...base,
      state: 'not-synced',
      titleKey: 'notRegularFile',
      title: '不是普通文件',
      detail: filePath,
      offline: monitor ? !monitor.reachable : false,
    };
  }

  let effectivePath = filePath;
  try {
    effectivePath = fs.realpathSync(filePath);
  } catch {
    /* keep the literal path */
  }
  let effectiveSyncDir = cfg.syncDir;
  try {
    effectiveSyncDir = fs.realpathSync(cfg.syncDir);
  } catch {
    /* keep the configured path */
  }

  const relative = path.relative(effectiveSyncDir, effectivePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return {
      ...base,
      state: 'out-of-scope',
      detailKey: 'outsideSyncDir',
      detailParams: { syncDir: cfg.syncDir },
      title: '不在 OneDrive 目录',
      detail: `同步目录是 ${cfg.syncDir}`,
      relativePath: null,
      local: { size: stat.size, mtime: new Date(stat.mtimeMs).toISOString() },
      offline: monitor ? !monitor.reachable : false,
    };
  }

  const relativePath = relative.split(path.sep).join('/');
  const patterns = readSyncList();
  if (!isInSyncList(relativePath, patterns)) {
    return {
      ...base,
      state: 'out-of-scope',
      detailKey: 'syncListOnly',
      detailParams: { patterns: patterns.join(', ') },
      title: '不在同步范围',
      detail: `sync_list 只同步：${patterns.join('、') || '（未设置）'}`,
      relativePath,
      local: { size: stat.size, mtime: new Date(stat.mtimeMs).toISOString() },
      offline: monitor ? !monitor.reachable : false,
    };
  }

  if (quotaCache) {
    const remaining = quotaCache.remaining;
    const hasUsage =
      Number.isFinite(quotaCache.used) && Number.isFinite(quotaCache.total);
    const exhausted =
      quotaCache.state === 'exceeded' || (Number.isFinite(remaining) && remaining <= 0);
    const tooLarge =
      Number.isFinite(remaining) && remaining > 0 && remaining < stat.size;
    if (exhausted || tooLarge) {
      const detail = exhausted
        ? `OneDrive 可用空间已用尽${
            hasUsage
              ? `（已用 ${formatBytes(quotaCache.used)} / 共 ${formatBytes(quotaCache.total)}）`
              : ''
          }`
        : `可用空间不足：剩余 ${formatBytes(remaining)}，当前文件 ${formatBytes(stat.size)}`;
      return {
        ...base,
        state: 'quota-full',
        titleKey: 'storageFull',
        detailKey: exhausted
          ? hasUsage
            ? 'quotaExhausted'
            : 'quotaExhaustedNoUsage'
          : 'quotaTooLarge',
        detailParams: exhausted
          ? hasUsage
            ? { used: formatBytes(quotaCache.used), total: formatBytes(quotaCache.total) }
            : {}
          : { remaining: formatBytes(remaining), size: formatBytes(stat.size) },
        title: '空间已满',
        detail,
        relativePath,
        local: {
          size: stat.size,
          sizeLabel: formatBytes(stat.size),
          mtime: new Date(stat.mtimeMs).toISOString(),
        },
        offline: monitor ? !monitor.reachable : false,
      };
    }
  }

  const rows = readItemsSnapshot();
  if (!rows) {
    return {
      ...base,
      state: 'unknown',
      detailKey: 'dbUnreadableDetail',
      title: '无法读取同步数据库',
      detail: 'OneDrive 客户端的 items.sqlite3 暂时不可读',
      relativePath,
      local: { size: stat.size, mtime: new Date(stat.mtimeMs).toISOString() },
      offline: monitor ? !monitor.reachable : false,
    };
  }

  const remoteMap = buildRemotePathMap(rows);
  const remote = remoteMap.get(relativePath) || null;
  const localMtime = localEpochSeconds(stat);
  const remoteMtime = remote ? remoteEpochSeconds(remote.mtime) : null;
  const sizeMatches = remote ? Number(remote.size) === stat.size : false;
  const mtimeMatches = remote && remoteMtime !== null ? remoteMtime === localMtime : false;

  if (!remote) {
    return {
      ...base,
      state: 'pending',
      detailKey: 'notInDb',
      title: '尚未上传',
      detail: '本地文件还不在 OneDrive 的同步数据库里',
      relativePath,
      local: {
        size: stat.size,
        sizeLabel: formatBytes(stat.size),
        mtime: new Date(stat.mtimeMs).toISOString(),
      },
      remote: null,
      offline: monitor ? !monitor.reachable : false,
    };
  }

  const synced = remote.syncStatus === 'Y' && sizeMatches && mtimeMatches;
  if (synced) {
    const lastSyncAt = monitor && monitor.lastSuccessAt;
    return {
      ...base,
      state: 'synced',
      detailKey: lastSyncAt ? 'lastSyncAt' : 'syncedDetail',
      detailParams: lastSyncAt ? { at: lastSyncAt } : {},
      title: '已同步',
      detail: lastSyncAt
        ? `OneDrive 最近一次同步：${lastSyncAt}`
        : '本地与 OneDrive 一致',
      relativePath,
      local: {
        size: stat.size,
        sizeLabel: formatBytes(stat.size),
        mtime: new Date(stat.mtimeMs).toISOString(),
      },
      remote: {
        size: Number(remote.size),
        sizeLabel: formatBytes(Number(remote.size)),
        mtime: remote.mtime,
        syncStatus: remote.syncStatus,
      },
      offline: monitor ? !monitor.reachable : false,
    };
  }

  const reasons = [];
  const detailReasons = [];
  if (remote.syncStatus !== 'Y') {
    reasons.push(`同步状态 ${remote.syncStatus || '未知'}`);
    detailReasons.push({
      key: 'reasonSyncStatus',
      params: { status: remote.syncStatus || null },
    });
  }
  if (!sizeMatches) {
    reasons.push(
      `大小 ${formatBytes(stat.size)} → ${formatBytes(Number(remote.size))}`
    );
    detailReasons.push({
      key: 'reasonSize',
      params: {
        local: formatBytes(stat.size),
        remote: formatBytes(Number(remote.size)),
      },
    });
  }
  if (!mtimeMatches) {
    reasons.push('修改时间不一致');
    detailReasons.push({ key: 'reasonMtime' });
  }
  return {
    ...base,
    state: 'pending',
    detailKey: 'pendingReasons',
    detailParams: { reasons: detailReasons },
    title: '有本地改动待同步',
    detail: reasons.join('；'),
    relativePath,
    local: {
      size: stat.size,
      sizeLabel: formatBytes(stat.size),
      mtime: new Date(stat.mtimeMs).toISOString(),
    },
    remote: {
      size: Number(remote.size),
      sizeLabel: formatBytes(Number(remote.size)),
      mtime: remote.mtime,
      syncStatus: remote.syncStatus,
    },
    offline: monitor ? !monitor.reachable : false,
  };
}

function runCommand(command, args, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(command, args, {
        env: {
          ...process.env,
          HOME: os.homedir(),
          XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ code: -1, stdout, stderr: String(err), timedOut, durationMs: 0 });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 4000);
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d.toString();
      if (stdout.length > 200000) stdout = stdout.slice(-200000);
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 200000) stderr = stderr.slice(-200000);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(err), timedOut, durationMs: Date.now() - started });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code: code === null ? -1 : code,
        signal,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - started,
      });
    });
  });
}

function tail(text, max = 2500) {
  if (!text) return '';
  const trimmed = text.trim();
  return trimmed.length > max ? trimmed.slice(-max) : trimmed;
}

function broadcast(message) {
  const payload = JSON.stringify(message);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      try {
        client.send(payload);
      } catch {
        /* ignore */
      }
    }
  }
}

function setSyncStage(stage, extra) {
  syncState.stage = stage;
  if (extra && extra.code) syncState.code = extra.code;
  if (extra && extra.params) syncState.params = extra.params;
  broadcast({ type: 'sync-progress', sync: publicSyncState(), ...extra });
}

async function isUserServiceActive() {
  const r = await runCommand('systemctl', ['--user', 'is-active', 'onedrive.service'], 5000);
  return r.stdout.trim() === 'active';
}

let syncPromise = null;

async function performSync(requestedPath, requestedMode) {
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    const mode = normalizeSyncMode(requestedMode);
    const quick = mode === 'upload-only';
    const startedAt = new Date().toISOString();
    syncState = {
      running: true,
      mode,
      code: 'stoppingMonitor',
      params: null,
      stage: 'stopping',
      startedAt,
      finishedAt: null,
      ok: null,
      message: '正在停止 OneDrive 监控服务…',
      outputTail: null,
    };
    broadcast({ type: 'sync-progress', sync: publicSyncState() });

    let wasActive = false;
    let result = { ok: false, message: '' };
    try {
      wasActive = await isUserServiceActive();
      if (wasActive) {
        const stop = await runCommand(
          'systemctl',
          ['--user', 'stop', 'onedrive.service'],
          20000
        );
        if (stop.code !== 0) {
          log('systemctl stop failed:', stop.stderr.trim());
        }
      }
      await new Promise((r) => setTimeout(r, 900));

      setSyncStage('syncing', {
        code: quick ? 'uploadingDetail' : 'syncingDetail',
        message: quick ? '正在上传本地改动（快速模式）…' : '正在与 OneDrive 同步…',
      });
      const r = await runCommand(ONEDRIVE_BIN, syncArgs(mode), SYNC_TIMEOUT_MS);
      const output = `${r.stdout}\n${r.stderr}`;
      const errors = output
        .split(/\r?\n/)
        .filter((line) => /(^|\s)(ERROR|FATAL):/.test(line) || /Cannot connect/i.test(line));
      const quotaHit =
        /(quota|insufficient storage|out of space|storage limit|not enough space|\b507\b)/i.test(
          output
        );
      const ok = r.code === 0 && !r.timedOut && errors.length === 0;
      const resultCode = r.timedOut
        ? 'syncTimeout'
        : ok
          ? quick
            ? 'syncDoneQuick'
            : 'syncDone'
          : quotaHit
            ? 'quotaInsufficient'
            : r.code
              ? 'syncError'
              : 'syncErrorNoCode';
      result = {
        ok,
        mode,
        quotaFull: quotaHit,
        code: resultCode,
        params:
          resultCode === 'syncTimeout'
            ? { seconds: Math.round(SYNC_TIMEOUT_MS / 1000) }
            : resultCode === 'syncError'
              ? { code: r.code }
              : null,
        message: r.timedOut
          ? `同步超时（${Math.round(SYNC_TIMEOUT_MS / 1000)} 秒），已中止`
          : ok
            ? quick
              ? '同步完成（快速模式，仅上传）'
              : '同步完成'
            : quotaHit
              ? 'OneDrive 可用空间不足，同步失败'
              : `同步返回错误${r.code ? `（退出码 ${r.code}）` : ''}`,
        outputTail: tail([...errors, ...output.split(/\r?\n/).slice(-8)].join('\n')),
        durationMs: r.durationMs,
      };
    } catch (err) {
      result = {
        ok: false,
        mode,
        code: 'syncErrorNoCode',
        params: null,
        message: String(err),
        outputTail: String(err),
      };
    } finally {
      if (wasActive) {
        setSyncStage('restarting', {
          code: 'restoringMonitor',
          message: '正在恢复 OneDrive 监控服务…',
        });
        const start = await runCommand(
          'systemctl',
          ['--user', 'start', '--no-block', 'onedrive.service'],
          20000
        );
        if (start.code !== 0) log('systemctl start failed:', start.stderr.trim());
      }
    }

    syncState = {
      ...syncState,
      running: false,
      code: result.code || null,
      params: result.params || null,
      stage: 'idle',
      finishedAt: new Date().toISOString(),
      ok: result.ok,
      message: result.message,
      outputTail: result.outputTail || null,
    };
    broadcast({ type: 'sync-done', sync: publicSyncState(), result });
    syncPromise = null;
    quotaFetchedAt = 0;
    quotaAttemptAt = 0;
    refreshQuotaIfStale();
    return result;
  })();
  return syncPromise;
}

const token = ensureToken();

const requestHandler = (req, res) => {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('not found\n');
};

const servers = [
  http.createServer(requestHandler),
  http.createServer(requestHandler),
];
const wss = new WebSocketServer({ noServer: true });

function handleUpgrade(server, req, socket, head) {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    socket.destroy();
    return;
  }
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  const supplied = url.searchParams.get('token') || '';
  const a = Buffer.from(supplied);
  const b = Buffer.from(token);
  const okToken = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!okToken) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
}

for (const server of servers) {
  server.on('upgrade', (req, socket, head) => handleUpgrade(server, req, socket, head));
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  const send = (obj) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  };
  send({ type: 'hello', protocol: 1, port: PORT, sync: publicSyncState() });

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      send({ type: 'error', error: 'bad-json' });
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const requestId = msg.requestId || null;

    if (msg.type === 'status') {
      try {
        refreshQuotaIfStale();
        const network = await probeNetwork();
        const status = computeStatus({ path: msg.path, name: msg.name });
        status.network = publicNetwork(network);
        status.networkOnline = network.state !== 'offline';
        status.networkBlocked = network.state === 'blocked';
        send({ type: 'status', requestId, status });
      } catch (err) {
        send({ type: 'error', requestId, error: String(err) });
      }
      return;
    }

    if (msg.type === 'sync') {
      if (syncPromise) {
        send({ type: 'sync-busy', requestId, sync: publicSyncState() });
        return;
      }
      send({ type: 'sync-accepted', requestId, sync: publicSyncState() });
      void performSync(msg.path, msg.mode);
      return;
    }

    if (msg.type === 'ping') {
      send({ type: 'pong', requestId, time: Date.now() });
    }
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      /* ignore */
    }
  }
}, 30000).unref();

servers[0].listen(PORT, '127.0.0.1', () => {
  log(
    `listening on ws://127.0.0.1:${PORT}/ws (pid ${process.pid}, mode ${defaultSyncMode()})`
  );
});
servers[1].listen(PORT, '::1', () => {
  log(`listening on ws://[::1]:${PORT}/ws`);
});
servers[1].on('error', (err) => log('ipv6 listen skipped:', String(err && err.message)));

void fetchQuota();
setInterval(refreshQuotaIfStale, 60000).unref();

process.on('SIGTERM', () => {
  for (const server of servers) server.close();
  process.exit(0);
});
