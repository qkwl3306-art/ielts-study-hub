(() => {
  'use strict';

  const TIFO = 'tifo.v1';
  const MASTERY = 'reading-piaget-v2';
  const CUSTOM = 'reading-piaget-custom-v1';
  const TITLE_ID = '__meta__:title';
  const KEYS = [TIFO, MASTERY, CUSTOM];
  const CONFIG = 'ieltsHub.syncConfig';
  const BASELINE = 'ieltsHub.serverBaseline';
  const OVERRIDE = 'ieltsHub.serverOverride';
  const GIST_NAME = 'ielts-study-hub-sync.json';
  const FORMAT = 'ielts-study-hub-sync';
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const parse = (raw, fallback) => {
    try { return raw === null ? fallback : JSON.parse(raw); }
    catch { return fallback; }
  };
  function same(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((value, index) => same(value, b[index]));
    }
    return record(a) && record(b) && Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((key) => own(b, key) && same(a[key], b[key]));
  }
  const pairs = (value) => Object.entries(value || {});
  const fields = (a, b, c) => new Set([...Object.keys(a || {}), ...Object.keys(b || {}), ...Object.keys(c || {})]);
  const safeKeys = (keys) => Array.from(keys).filter((key) => !['__proto__', 'constructor', 'prototype'].includes(key));
  const get = (value, key) => value && own(value, key) ? value[key] : undefined;
  const at = (value) => {
    if (typeof value === 'number') return value;
    return Date.parse(value) || 0;
  };
  const updated = (value) => at(value?.updatedAt ?? value?.recordedAt);
  const count = (value) => Number.isSafeInteger(value) && value >= 0;
  const wordId = (word) => word.trim().toLowerCase().replace(/\s+/g, ' ');
  const isCustomWord = ({ id }) => typeof id === 'string' && id !== TITLE_ID && !id.startsWith('builtin:');
  const isLegacyWord = (entry) => isCustomWord(entry) && !entry.id.startsWith('custom:');
  const $ = (selector, parent = document) => parent.querySelector(selector);
  const base = new URL(($('meta[name="hub-base"]')?.content || '.') + '/', document.baseURI);

  function privateHost(host) {
    if (host === 'localhost' || host === '127.0.0.1') return true;
    const octets = host.split('.');
    if (octets.length !== 4 || octets.some((item) => !/^\d{1,3}$/.test(item) || Number(item) > 255)) return false;
    const [a, b] = octets.map(Number);
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }

  const localServer = privateHost(location.hostname) && Boolean($('meta[name="hub-local-server"]'));
  let serverTimer, serverBusy, gistTimer, gistBusy, serverSynced = false;
  let gistQueue = Promise.resolve();

  function read(key, fallback) {
    return parse(localStorage.getItem(key), fallback);
  }

  function customEntries(value) {
    const entries = Array.isArray(value) ? value.map((entry) => [undefined, entry]) : pairs(value);
    return entries.map(([key, entry]) => {
      const item = record(entry) ? entry : key && typeof entry === 'string' ? { m: entry } : null;
      if (!item) return null;
      const id = item.id ?? key;
      if (id === TITLE_ID) {
        return typeof item.title === 'string' ? { ...item, id, w: TITLE_ID } : null;
      }
      const w = typeof item.w === 'string' ? item.w.trim() : key;
      if (!w) return null;
      return { ...item, w, id: String(id ?? ('custom:' + wordId(w))) };
    }).filter(Boolean);
  }

  function mergeCustom(local, cloud) {
    const byId = new Map();
    for (const item of [...customEntries(cloud), ...customEntries(local)]) {
      const previous = byId.get(item.id);
      if (!previous || updated(item) >= updated(previous)) byId.set(item.id, item);
    }
    const items = [...byId.values()];
    if (!items.some(isLegacyWord)) return items;

    // Older imports could assign a different ID to the same spelling.
    const entries = [];
    for (const item of items) {
      const index = isCustomWord(item) ? entries.findIndex((entry) =>
        isCustomWord(entry) && (isLegacyWord(entry) || isLegacyWord(item)) && wordId(entry.w) === wordId(item.w)
      ) : -1;
      if (index === -1) entries.push(item);
      else if (updated(item) >= updated(entries[index])) entries[index] = item;
    }
    return entries;
  }

  function activeReadingWords(builtIn, custom) {
    const defaults = builtIn.flatMap((entry) => {
      const override = custom.get('builtin:' + entry.id);
      return override?.deleted === true ? [] : [{ ...entry, ...override, id: entry.id }];
    });
    const additions = [...custom.values()].filter((entry) => isCustomWord(entry) && entry.deleted !== true);
    return [...defaults, ...additions];
  }

  function mergeMastery(local, cloud) {
    return Object.fromEntries(safeKeys(fields(local, cloud)).map((key) => [
      key, Boolean(get(local, key) || get(cloud, key)),
    ]));
  }

  function mergeRecords(local, cloud, prefer = 'local') {
    if (local === undefined || cloud === undefined) return local ?? cloud;
    const localTime = updated(local), cloudTime = updated(cloud);
    if (localTime !== cloudTime) prefer = localTime > cloudTime ? 'local' : 'cloud';
    if (!record(local) || !record(cloud)) return prefer === 'local' ? local : cloud;
    return Object.fromEntries(safeKeys(fields(local, cloud)).map((key) => [
      key, mergeRecords(get(local, key), get(cloud, key), prefer),
    ]));
  }

  function mergeCounters(local, cloud) {
    return Object.fromEntries(safeKeys(fields(local, cloud)).map((key) => {
      const a = get(local, key), b = get(cloud, key);
      if (record(a) || record(b)) return [key, mergeCounters(a, b)];
      return [key, typeof a === 'number' && typeof b === 'number' ? Math.max(a, b) : a ?? b];
    }));
  }

  function scoreMastery(value) {
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return Number(value);
    return Number(value?.mastery ?? value?.level ?? value?.correct ?? value?.attempts ?? 0);
  }

  function mergeDone(local, cloud) {
    return Object.fromEntries(safeKeys(fields(local, cloud)).map((key) => {
      const a = get(local, key), b = get(cloud, key);
      if (a === undefined || b === undefined) return [key, a ?? b];
      const best = scoreMastery(b) > scoreMastery(a) || (scoreMastery(b) === scoreMastery(a) &&
        Number(b?.attempts || 0) > Number(a?.attempts || 0)) ? b : a;
      if (!record(a) || !record(b)) return [key, best];
      return [key, { ...a, ...b, ...best, ...mergeCounters(
        Object.fromEntries(pairs(a).filter(([, value]) => typeof value === 'number')),
        Object.fromEntries(pairs(b).filter(([, value]) => typeof value === 'number')),
      ) }];
    }));
  }

  function mergeTifo(local, cloud) {
    const result = mergeRecords(local, cloud);
    const a = local.progress, b = cloud.progress;
    result.progress = Object.fromEntries(safeKeys(fields(a, b)).map((id) => {
      const left = get(a, id), right = get(b, id);
      if (!left || !right) return [id, left || right];
      const group = mergeRecords(left, right, updated(local) >= updated(cloud) ? 'local' : 'cloud');
      group.done = mergeDone(left.done, right.done);
      group.wrong = mergeRecords(left.wrong || {}, right.wrong || {});
      return [id, group];
    }));
    result.stats = mergeCounters(local.stats, cloud.stats);
    return result;
  }

  function canonical(key, value) {
    if (key === CUSTOM && (Array.isArray(value) || record(value))) return value;
    if (!record(value)) throw new Error('存档中的学习数据格式不正确。');
    if (key === MASTERY && Object.values(value).some((item) => typeof item !== 'boolean')) {
      throw new Error('阅读掌握进度必须为勾选状态。');
    }
    if (key === TIFO) {
      const { progress = {}, stats = {}, mode = 'sentence' } = value;
      if (!record(progress) || !record(stats) || !['word', 'sentence'].includes(mode) ||
          !count(stats.attempts ?? 0) || !count(stats.correct ?? 0) ||
          !record(stats.days ?? {}) || pairs(stats.days).some(([day, value]) => !/^\d{4}-\d\d-\d\d$/.test(day) || !count(value)) ||
          Object.values(progress).some((group) => !record(group) || !count(group.pos ?? 0) ||
            !record(group.done ?? {}) || !record(group.wrong ?? {}) ||
            Object.values(group.wrong || {}).some((item) => !record(item) || typeof item.en !== 'string' ||
              ['word', 'sentence'].some((kind) => own(item, kind) && !record(item[kind]))))) {
        throw new Error('Tifo 进度格式不正确。');
      }
    }
    return value;
  }

  function select(values, strict = false) {
    const result = {};
    for (const key of KEYS) {
      if (!values || !own(values, key) || values[key] == null) continue;
      try {
        const value = typeof values[key] === 'string' ? JSON.parse(values[key]) : values[key];
        result[key] = canonical(key, value);
      } catch (error) {
        if (strict) throw error;
      }
    }
    return result;
  }

  function current() {
    return select(Object.fromEntries(KEYS.map((key) => [key, localStorage.getItem(key)])));
  }

  function mergeKey(key, local, remote) {
    if (local === undefined || remote === undefined) return local ?? remote;
    if (key === TIFO) return mergeTifo(local, remote);
    if (key === MASTERY) return mergeMastery(local, remote);
    return mergeCustom(local, remote);
  }

  function merge(local, remote) {
    return Object.fromEntries(KEYS.filter((key) => own(local, key) || own(remote, key))
      .map((key) => [key, mergeKey(key, local[key], remote[key])]));
  }

  function snapshot(state = current()) {
    return {
      format: FORMAT, version: 1, exportedAt: new Date().toISOString(),
      localStorage: Object.fromEntries(KEYS.filter((key) => own(state, key))
        .map((key) => [key, JSON.stringify(state[key])])),
    };
  }

  function decodeSnapshot(payload) {
    if (!record(payload) || (payload.format && (payload.format !== FORMAT || payload.version !== 1))) {
      throw new Error('无法识别学习中心存档。');
    }
    const values = payload.localStorage ?? payload;
    if (!record(values) || (!payload.format && !KEYS.some((key) => own(values, key)))) {
      throw new Error('文件中没有学习中心数据。');
    }
    return select(values, true);
  }

  function broadcast(keys, source) {
    if (keys.length) window.dispatchEvent(new CustomEvent('ielts-hub:updated', { detail: { keys, source } }));
  }

  function apply(state, source, { overwrite = false, only = KEYS } = {}) {
    const changed = [];
    const previous = current();
    const overrides = localServer && overwrite ? read(OVERRIDE, {}) || {} : null;
    for (const key of only) {
      const after = state[key];
      if (overrides) overrides[key] = after === undefined ? null : JSON.stringify(after);
      if (same(previous[key], after)) continue;
      if (after === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(after));
      changed.push(key);
    }
    if (overrides) localStorage.setItem(OVERRIDE, JSON.stringify(overrides));
    broadcast(changed, source);
    if (source !== 'server' && (changed.length || overwrite)) scheduleServer();
    if (source !== 'gist' && changed.length) scheduleGist();
    return changed;
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      return await fetch(url, { ...options, cache: 'no-store', signal: controller.signal }).then(async (response) => ({
        status: response.status, ok: response.ok, body: await response.text(),
      }));
    } finally {
      clearTimeout(timeout);
    }
  }

  function isCounter(path) {
    return path[0] === 'stats' && path.length >= 2 &&
      (['attempts', 'correct'].includes(path[1]) || (path[1] === 'days' && path.length === 3));
  }

  function threeWay(before, local, remote, path = []) {
    if (same(local, before)) return remote;
    if (same(remote, before)) return local;
    if (isCounter(path) && [local, remote, before ?? 0].every(Number.isSafeInteger) &&
        local >= (before ?? 0) && remote >= (before ?? 0)) return local + remote - (before ?? 0);
    if (same(local, remote)) return local;
    if (record(local) && record(remote) && (record(before) || before === undefined)) {
      return Object.fromEntries(safeKeys(fields(before, local, remote)).flatMap((key) => {
        const value = threeWay(get(before, key), get(local, key), get(remote, key), [...path, key]);
        return value === undefined ? [] : [[key, value]];
      }));
    }
    if (local === undefined) return remote;
    if (remote === undefined) return local;
    if (typeof local === 'boolean' && typeof remote === 'boolean') return local || remote;
    return updated(remote) > updated(local) ? remote : local;
  }

  function resolveServerState(local, remote, baseline, overrides) {
    const state = {};
    for (const key of KEYS) {
      const raw = own(local, key) ? JSON.stringify(local[key]) : null;
      if (own(overrides, key) && raw === overrides[key]) {
        if (own(local, key)) state[key] = local[key];
        continue;
      }
      let value;
      if (baseline === null) value = mergeKey(key, local[key], remote[key]);
      else if (key === CUSTOM && !same(baseline[key], local[key]) && !same(baseline[key], remote[key]) &&
          own(local, key) && own(remote, key)) value = mergeCustom(local[key], remote[key]);
      else value = threeWay(baseline[key], local[key], remote[key]);
      if (value !== undefined) state[key] = value;
    }
    return state;
  }

  async function syncServer() {
    const url = new URL('/api/state', location.origin);
    let view = await request(url);
    for (let tries = 0; tries < 4; tries++) {
      if (!view.ok && view.status !== 409) throw new Error('本机进度服务暂时无法连接。');
      const { localStorage: values, revision } = JSON.parse(view.body);
      const remote = select(values);
      const baseline = read(BASELINE, null);
      const overrides = read(OVERRIDE, {}) || {};
      const local = current();
      const state = resolveServerState(local, remote, baseline, overrides);
      const changes = Object.fromEntries(KEYS.filter((key) => !same(state[key], remote[key])).map((key) => [
        key, own(state, key) ? JSON.stringify(state[key]) : null,
      ]));
      if (Object.keys(changes).length) {
        view = await request(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hubChanges: changes, revision }),
        });
        if (view.status === 409) continue;
        if (!view.ok) throw new Error('本机未能保存进度。');
      }
      // Rebase edits made while the request was in flight onto the confirmed server state.
      const latest = current();
      const pending = read(OVERRIDE, {}) || {};
      for (const key of KEYS) {
        if (own(overrides, key) && pending[key] === overrides[key]) delete pending[key];
      }
      const rebased = resolveServerState(latest, state, local, pending);
      localStorage.setItem(BASELINE, JSON.stringify(state));
      if (Object.keys(pending).length) localStorage.setItem(OVERRIDE, JSON.stringify(pending));
      else localStorage.removeItem(OVERRIDE);
      apply(rebased, 'server');
      serverSynced = true;
      showStatus();
      if (!same(rebased, state) || Object.keys(pending).length) scheduleServer();
      return;
    }
    throw new Error('本机正在同步其他设备，稍后会重试。');
  }

  function scheduleServer(delay = 350) {
    if (!localServer) return;
    clearTimeout(serverTimer);
    serverTimer = setTimeout(async () => {
      if (serverBusy) return scheduleServer();
      serverBusy = true;
      try {
        if (navigator.locks) await navigator.locks.request('ielts-hub-local-sync', syncServer);
        else await syncServer();
      } catch {
        serverSynced = false;
        showStatus();
        scheduleServer(8000);
      } finally {
        serverBusy = false;
      }
    }, delay);
  }

  function config() {
    return { token: '', gistId: '', autoSync: false, ...read(CONFIG, {}) };
  }

  async function gistRequest(settings, method = 'GET', body) {
    const endpoint = 'https://api.github.com/gists';
    const { ok, status, body: raw } = await request(settings.gistId && method !== 'POST'
      ? endpoint + '/' + encodeURIComponent(settings.gistId) : endpoint, {
      method, credentials: 'omit', redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + settings.token,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!ok) throw new Error('GitHub 返回 HTTP ' + status + '。请检查 Token 权限和 Gist ID。');
    const gist = JSON.parse(raw);
    if (gist.public !== false) throw new Error('请选择秘密 Gist，以免公开学习进度。');
    return gist;
  }

  async function gistState(gist) {
    const file = gist.files?.[GIST_NAME];
    if (!file) throw new Error('找不到学习中心存档文件。');
    let contents = file.content;
    if (file.truncated) {
      const raw = new URL(file.raw_url);
      if (raw.origin !== 'https://gist.githubusercontent.com') throw new Error('无效的 Gist 文件地址。');
      const response = await request(raw, { credentials: 'omit', redirect: 'error' });
      if (!response.ok) throw new Error('无法下载完整的 Gist 存档。');
      contents = response.body;
    }
    return decodeSnapshot(JSON.parse(contents));
  }

  async function writeGist(settings, state) {
    const files = { [GIST_NAME]: { content: JSON.stringify(snapshot(state), null, 2) } };
    const body = settings.gistId ? { files } : { public: false, description: 'IELTS Study Hub Sync Backup', files };
    return gistRequest(settings, settings.gistId ? 'PATCH' : 'POST', body);
  }

  async function syncGist(action, settings) {
    if (!settings.token) throw new Error('请先输入 GitHub Token。');
    if (!settings.gistId && action !== 'upload') throw new Error('请先输入 Gist ID 或创建秘密 Gist。');

    const gist = settings.gistId ? await gistRequest(settings) : null;
    const local = current();
    let result;
    if (action === 'replace-cloud' || !gist ||
        (action === 'upload' && !gist.files?.[GIST_NAME])) {
      result = await writeGist(settings, local);
    } else {
      const remote = await gistState(gist);
      if (action === 'replace-local') apply(remote, 'gist', { overwrite: true });
      else {
        const merged = merge(current(), remote);
        apply(merged, 'gist');
        if (['auto', 'upload'].includes(action) && (action === 'upload' ||
            KEYS.some((key) => !same(merged[key], remote[key])))) result = await writeGist(settings, merged);
      }
    }
    if (!settings.gistId && result?.id) {
      const saved = config();
      if (saved.token === settings.token && !saved.gistId) {
        localStorage.setItem(CONFIG, JSON.stringify({ ...saved, gistId: result.id }));
        $('#ielts-gist-id').value = result.id;
      }
    }
    showStatus();
  }

  function runGist(action, settings = config()) {
    const job = gistQueue.then(() => syncGist(action, settings));
    gistQueue = job.catch(() => {});
    return job;
  }

  function scheduleGist(delay = 1600) {
    clearTimeout(gistTimer);
    const settings = config();
    if (!settings.autoSync || !settings.token || !settings.gistId || document.hidden) return;
    gistTimer = setTimeout(async () => {
      if (gistBusy) return scheduleGist();
      gistBusy = true;
      try { await runGist('auto'); }
      catch { setMessage('Gist 自动同步暂时失败，将稍后重试。'); }
      finally { gistBusy = false; }
    }, delay);
  }

  function notifyChange() {
    broadcast(KEYS, 'local-edit');
    scheduleServer();
    scheduleGist();
  }

  function encodeCode() {
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot()));
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }

  function decodeCode(code) {
    const bytes = Uint8Array.from(atob(code.replace(/\s+/g, '')), (char) => char.charCodeAt(0));
    return decodeSnapshot(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  }

  function download(payload, filename) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json; charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function showStatus() {
    const pill = $('#ielts-hub-status');
    if (!pill) return;
    const settings = config();
    pill.textContent = settings.token && settings.gistId ? 'Gist 已连' : serverSynced ? '本机已同步' : '仅本地';
  }

  function setMessage(message) {
    const status = $('#ielts-sync-message');
    if (status) status.textContent = message;
  }

  function showDialog(dialog) {
    if (dialog.open) return;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else {
      dialog.setAttribute('open', '');
      dialog.querySelector('button')?.focus();
    }
  }

  function closeDialog(dialog) {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  function open() {
    const settings = config();
    $('#ielts-sync-token').value = settings.token;
    $('#ielts-gist-id').value = settings.gistId;
    $('#ielts-sync-auto').checked = Boolean(settings.autoSync);
    showDialog($('#ielts-sync-dialog'));
  }

  function saveConfig() {
    const settings = {
      token: $('#ielts-sync-token').value.trim(),
      gistId: $('#ielts-gist-id').value.trim(),
      autoSync: $('#ielts-sync-auto').checked,
    };
    if (settings.token && !/^[A-Za-z0-9_]+$/.test(settings.token)) throw new Error('请检查 GitHub Token 的格式。');
    if (settings.gistId && !/^[a-f\d]{1,64}$/i.test(settings.gistId)) throw new Error('请输入 Gist ID。');
    localStorage.setItem(CONFIG, JSON.stringify(settings));
    showStatus();
    return settings;
  }

  function mount() {
    const portal = localServer ? new URL('/hub/', location.origin) : base;
    const header = document.createElement('header');
    header.id = 'ielts-hub-bar';
    header.innerHTML = `
      <div class="ielts-hub-inner"><nav aria-label="IELTS 学习中心">
        <a data-page="portal" class="ielts-hub-brand">🏠 学习中心</a>
        <a data-page="reading">📖 阅读记词</a>
        <a data-page="tifo">🎧 Tifo 听写</a>
      </nav><div class="ielts-hub-actions">
        <span id="ielts-hub-status" aria-live="polite"></span>
        <button type="button" data-hub-sync>☁️ 云同步</button>
      </div></div>`;
    const links = { portal, reading: new URL('reading-vocab/', base), tifo: new URL('tifo/', base) };
    for (const link of header.querySelectorAll('a')) {
      const page = link.dataset.page;
      link.href = links[page].href;
      if (document.body.dataset.hubPage === page) link.setAttribute('aria-current', 'page');
    }
    document.body.prepend(header);
    const setHeight = () => document.documentElement.style.setProperty('--ielts-hub-bar-height', header.offsetHeight + 'px');
    setHeight();
    if (typeof ResizeObserver === 'function') new ResizeObserver(setHeight).observe(header);
    else window.addEventListener('resize', setHeight);

    const dialog = document.createElement('dialog');
    dialog.id = 'ielts-sync-dialog';
    dialog.className = 'ielts-dialog';
    dialog.setAttribute('aria-labelledby', 'ielts-sync-heading');
    dialog.innerHTML = `
      <div class="ielts-dialog-head"><h2 id="ielts-sync-heading">云端备份与同步</h2>
        <button type="button" data-close aria-label="关闭">✕</button></div>
      <section class="ielts-sync-section" aria-labelledby="ielts-gist-heading">
        <h3 id="ielts-gist-heading">GitHub 秘密 Gist</h3>
        <p>使用仅有 <code>gist</code> 权限的 GitHub Token。Token 只保存在此浏览器。</p>
        <div class="ielts-field-grid">
          <label>GitHub Token<input id="ielts-sync-token" type="password" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
          <label>Gist ID（新建时留空）<input id="ielts-gist-id" autocapitalize="none" spellcheck="false"></label>
        </div>
        <div class="ielts-sync-controls">
          <label class="ielts-check"><input id="ielts-sync-auto" type="checkbox"> 自动合并并同步</label>
          <button type="button" data-action="save">保存配置</button>
        </div>
        <div class="ielts-sync-controls">
          <button type="button" data-action="upload" class="ielts-primary">上传并创建或更新秘密 Gist</button>
          <button type="button" data-action="pull">从云端拉取并智能合并</button>
        </div>
        <div class="ielts-sync-controls">
          <button type="button" data-action="replace-local">云端覆盖本地</button>
          <button type="button" data-action="replace-cloud">本地覆盖云端</button>
        </div>
      </section>
      <section class="ielts-sync-section" aria-labelledby="ielts-transfer-heading">
        <h3 id="ielts-transfer-heading">免 Token 换机</h3>
        <label>换机码<textarea id="ielts-transfer-code" rows="3" placeholder="生成换机码，或粘贴另一台设备的换机码"></textarea></label>
        <div class="ielts-sync-controls">
          <button type="button" data-action="copy">复制完整换机码</button>
          <button type="button" data-action="paste">粘贴换机码并合并</button>
          <button type="button" data-action="export">导出 JSON 备份</button>
          <button type="button" data-action="import">导入 JSON 备份</button>
          <input id="ielts-sync-file" type="file" accept=".json,application/json" hidden>
        </div>
      </section><p id="ielts-sync-message" role="status" aria-live="polite"></p>`;
    document.body.append(dialog);
    $('[data-close]', dialog).addEventListener('click', () => closeDialog(dialog));
    document.addEventListener('click', (event) => {
      if (event.target.closest('[data-hub-sync]')) open();
    });
    const code = $('#ielts-transfer-code');
    const fileInput = $('#ielts-sync-file');
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      if (!file) return;
      try {
        apply(merge(current(), decodeSnapshot(JSON.parse(await file.text()))), 'import');
        setMessage('JSON 备份已合并。');
      } catch {
        setMessage('无法读取此 JSON 备份。');
      } finally {
        fileInput.value = '';
      }
    });
    dialog.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      try {
        if (action === 'copy') {
          code.value = encodeCode();
          code.focus();
          code.select();
          try {
            await navigator.clipboard.writeText(code.value);
            setMessage('换机码已复制。');
          } catch {
            setMessage('换机码已生成并选中，请手动复制。');
          }
        } else if (action === 'paste') {
          if (!code.value.trim()) throw new Error('请先把换机码粘贴到文本框。');
          try { apply(merge(current(), decodeCode(code.value)), 'import'); }
          catch { throw new Error('换机码无效，请复制完整的换机码。'); }
          setMessage('换机码已合并。');
        } else if (action === 'export') download(snapshot(), GIST_NAME);
        else if (action === 'import') fileInput.click();
        else if (action === 'save') {
          saveConfig();
          setMessage('配置已保存在此浏览器。');
          scheduleGist();
        } else {
          if (action.startsWith('replace') && !window.confirm(action === 'replace-local'
            ? '将用云端备份替换本地学习进度。继续吗？'
            : '将用本地进度替换云端的学习备份。继续吗？')) return;
          button.disabled = true;
          const settings = saveConfig();
          setMessage('正在与 GitHub 通信…');
          await runGist(action, settings);
          setMessage(action === 'pull' ? '云端进度已合并。' :
            action === 'replace-local' ? '本地进度已恢复。' : '秘密 Gist 已保存。');
        }
      } catch (error) {
        setMessage(error.message || '操作失败，请重试。');
      } finally {
        button.disabled = false;
      }
    });
    showStatus();
  }

  window.IeltsStudySync = {
    open, notifyChange, snapshot, merge, download, showDialog, closeDialog, customEntries,
    activeReadingWords, isCustomWord,
    mergeReading(progress, custom) {
      const local = current();
      const incoming = select({ [MASTERY]: progress, [CUSTOM]: custom }, true);
      apply(merge(local, incoming), 'import', { only: [MASTERY, CUSTOM] });
    },
  };

  mount();
  if (localServer) {
    scheduleServer(0);
    setInterval(() => { if (!document.hidden) scheduleServer(0); }, 10000);
  }
  scheduleGist(0);
  setInterval(() => scheduleGist(0), 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      scheduleServer(0);
      scheduleGist(0);
    }
  });
  window.addEventListener('storage', (event) => {
    if (event.key === CONFIG) showStatus();
    if (KEYS.includes(event.key)) {
      broadcast([event.key], 'other-tab');
      scheduleServer();
    }
  });
})();
