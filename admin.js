/* ============================================================
   Пары — админ-панель (без своего сервера)
   Подключается к общей комнате устройств через ParyNet,
   собирает снимки устройств и показывает пользователей, группы,
   расписания, действия и настройку геозоны.
   ============================================================ */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const DAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const TAB_NAMES = { schedule: 'Расписание', debts: 'Долги', teachers: 'Преподаватели' };

  function config() {
    const c = window.PARY_NET_CONFIG;
    return c && typeof c === 'object' ? c : {};
  }
  function netLib() {
    return window.ParyNet || null;
  }

  // ---------------- Форматирование ----------------
  function plural(n, forms) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return forms[2];
    if (b > 1 && b < 5) return forms[1];
    if (b === 1) return forms[0];
    return forms[2];
  }
  function fmtAgo(ts, now) {
    if (!ts) return 'нет данных';
    const sec = Math.max(0, Math.round(((now || Date.now()) - ts) / 1000));
    if (sec < 60) return 'только что';
    const min = Math.round(sec / 60);
    if (min < 60) return `${min} ${plural(min, ['минуту', 'минуты', 'минут'])} назад`;
    const hrs = Math.round(min / 60);
    if (hrs < 24) return `${hrs} ${plural(hrs, ['час', 'часа', 'часов'])} назад`;
    const days = Math.round(hrs / 24);
    if (days < 30) return `${days} ${plural(days, ['день', 'дня', 'дней'])} назад`;
    return fmtDateTime(ts);
  }
  function fmtDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function fmtDistance(d) {
    if (d == null || !Number.isFinite(Number(d))) return '';
    const m = Number(d);
    return m >= 1000 ? (m / 1000).toFixed(1).replace('.', ',') + ' км' : m + ' м';
  }
  function deviceLabel(p) {
    const name = String(p.name || '').trim();
    const group = String(p.group || '').trim();
    if (name && group) return `${name} · ${group}`;
    if (name) return name;
    if (group) return group;
    return 'Без имени (' + String(p.deviceId || '').slice(0, 6) + ')';
  }
  function platformLabel(platform) {
    return platform === 'android' ? 'Android-приложение' : 'Браузер / PWA';
  }

  // ---------------- Данные ----------------
  const peers = new Map(); // deviceId -> snapshot
  let mesh = null;
  let connected = false;
  let renderTimer = null;
  let lastSummary = null;
  const openDetails = new Set();
  let geo = { enabled: true, lat: null, lon: null, radius: 300, updatedAt: 0 };
  const ADMIN_NEWS_KEY = 'pary.admin.news.v1';
  const ADMIN_UPDATE_KEY = 'pary.admin.update.v1';
  // APK раздаётся самим сайтом (без GitHub и без аккаунта); релиз GitHub —
  // резервная ссылка для старых установленных версий APK.
  const DEFAULT_APK_URL = 'https://wizzer-ai.github.io/pary/apk/pary.apk';
  const APK_URL_RE = /^https:\/\/(?:wizzer-ai\.github\.io\/pary\/|github\.com\/Wizzer-ai\/pary\/releases\/)[^\s]+\.apk$/;
  // Карта Алмалыка (Ташкентская область): центр города и допустимый возраст точки.
  const ALMALYK_CENTER = { lat: 40.8447, lon: 69.5983, zoom: 13 };
  const MAP_STALE_MS = 30 * 60 * 1000;
  let news = [];
  let updateInfo = null;
  let updateInfoCheckedAt = 0;
  let updateInfoLoading = false;
  let lastUpdateRequest = null;
  let leafletMap = null;
  let mapOverlayLayer = null;
  let mapDevicesLayer = null;
  let mapMarkersById = new Map();
  let mapRenderKey = '';
  let mapTileLoaded = false;
  let mapTileFailed = false;

  function loadGeo() {
    const lib = netLib();
    let g = Object.assign({}, config().geo || {});
    try {
      const saved = JSON.parse(localStorage.getItem('pary.admin.geo.v1') || 'null');
      if (saved && typeof saved === 'object') {
        const s = lib ? lib.normalizeGeo(saved) : saved;
        if (s.lat !== null && s.lat !== undefined && (Number(s.updatedAt) || 0) >= (Number(g.updatedAt) || 0)) g = s;
      }
    } catch (e) {}
    geo = lib ? lib.normalizeGeo(g) : Object.assign({ enabled: true, lat: null, lon: null, radius: 300, updatedAt: 0 }, g);
  }
  function saveGeo(g) {
    const lib = netLib();
    geo = lib ? lib.normalizeGeo(g) : Object.assign({ enabled: true, lat: null, lon: null, radius: 300, updatedAt: 0 }, g);
    try { localStorage.setItem('pary.admin.geo.v1', JSON.stringify(geo)); } catch (e) {}
  }

  // ---------------- Рассылки, новости и сообщения ----------------
  function normalizeNewsList(items) {
    const lib = netLib();
    if (lib && typeof lib.normalizeNews === 'function') return lib.normalizeNews(items);
    return Array.isArray(items)
      ? items.filter((x) => x && typeof x === 'object' && String(x.text || '').trim()).slice(0, 30)
      : [];
  }
  function loadAdminNews() {
    try {
      const raw = JSON.parse(localStorage.getItem(ADMIN_NEWS_KEY) || '[]');
      news = normalizeNewsList(raw);
    } catch (e) { news = []; }
  }
  function saveAdminNews() {
    try { localStorage.setItem(ADMIN_NEWS_KEY, JSON.stringify(news)); } catch (e) {}
  }
  function newsKindLabel(kind) {
    return kind === 'important' ? '⚠️ Важно' : kind === 'message' ? '📢 Сообщение' : '📰 Новость';
  }
  function newsRecipientsCount(target, summary) {
    const devices = summary && Array.isArray(summary.devices) ? summary.devices : [];
    if (!target || target === 'all') return devices.length;
    return devices.filter((p) => String(p.group || '').trim() === target).length;
  }

  // ---------------- Обновление приложения у всех ----------------
  // Кнопка в админ-панели отправляет retained-команду в топик /update.
  // Устройства в сети сразу проверяют версию и показывают баннер «Обновить»
  // (Android) или перезагружают сайт (браузер). APK при этом скачивается и
  // ставится системным установщиком с подтверждением пользователя.
  function normalizeLatestUpdate(data) {
    if (!data || typeof data !== 'object') return null;
    const versionCode = Math.min(999999999, Math.max(0, Math.round(Number(data.versionCode) || 0)));
    if (!versionCode) return null;
    const urlRaw = String(data.url == null ? '' : data.url).trim();
    const url = APK_URL_RE.test(urlRaw) ? urlRaw : DEFAULT_APK_URL;
    return {
      versionCode,
      versionName: String(data.versionName == null ? '' : data.versionName).trim().slice(0, 32),
      url,
      publishedAt: String(data.publishedAt == null ? '' : data.publishedAt).trim().slice(0, 40)
    };
  }
  function versionLabel(info) {
    if (!info || !info.versionCode) return '';
    return info.versionName || ('1.0.' + info.versionCode);
  }
  function loadLatestUpdateInfo(force) {
    const now = Date.now();
    if (!force && updateInfoCheckedAt && now - updateInfoCheckedAt < 60 * 1000) {
      renderUpdateCard();
      return Promise.resolve(updateInfo);
    }
    if (updateInfoLoading) return Promise.resolve(updateInfo);
    if (typeof fetch !== 'function') { renderUpdateCard(); return Promise.resolve(updateInfo); }
    updateInfoLoading = true;
    updateInfoCheckedAt = now;
    return fetch('apk/version.json?ts=' + now, { cache: 'no-store' })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((data) => {
        const info = normalizeLatestUpdate(data);
        if (info) updateInfo = info;
        updateInfoLoading = false;
        renderUpdateCard();
        return updateInfo;
      })
      .catch(() => {
        updateInfoLoading = false;
        renderUpdateCard();
        return updateInfo;
      });
  }
  function loadLastUpdateRequest() {
    try {
      const o = JSON.parse(localStorage.getItem(ADMIN_UPDATE_KEY) || 'null');
      lastUpdateRequest = o && typeof o === 'object' && o.id ? {
        id: String(o.id),
        issuedAt: Number(o.issuedAt) || 0,
        versionCode: Number(o.versionCode) || 0,
        versionName: String(o.versionName || '')
      } : null;
    } catch (e) { lastUpdateRequest = null; }
  }
  function appVersionText(p) {
    if (!p || p.platform !== 'android') return 'сайт (обновляется сам)';
    const code = Number(p.appVersionCode) || 0;
    const name = String(p.appVersion || '').trim();
    if (!code) return name ? name + ' · старый APK' : 'не сообщает версию';
    return name || ('сборка ' + code);
  }
  function updateStats(summary) {
    const devices = summary && Array.isArray(summary.devices) ? summary.devices : [];
    const android = devices.filter((p) => p && p.platform === 'android');
    const latestCode = updateInfo && updateInfo.versionCode ? Number(updateInfo.versionCode) : 0;
    let latest = 0, outdated = 0, unknown = 0;
    android.forEach((p) => {
      const code = Number(p.appVersionCode) || 0;
      if (!code) unknown++;
      else if (latestCode && code >= latestCode) latest++;
      else if (latestCode) outdated++;
      else unknown++;
    });
    return {
      total: devices.length,
      android: android.length,
      web: devices.length - android.length,
      latest,
      outdated,
      unknown,
      needsUpdate: latestCode ? outdated + unknown : 0
    };
  }
  function renderUpdateCard() {
    const summary = lastSummary;
    const stats = updateStats(summary);
    const label = versionLabel(updateInfo);
    const latestCode = updateInfo && updateInfo.versionCode ? Number(updateInfo.versionCode) : 0;
    const badge = $('updateLatestBadge');
    if (badge) {
      badge.textContent = label ? 'На сайте: ' + label : (updateInfoLoading ? 'Проверяем версию…' : 'Версия сайта неизвестна');
      badge.className = 'admin-badge ' + (label ? 'green' : (updateInfoLoading ? '' : 'warn'));
    }
    const infoEl = $('updateVersionInfo');
    if (infoEl) {
      if (!summary || !stats.total) {
        infoEl.textContent = label
          ? 'Последняя версия на сайте: ' + label + ' (сборка ' + latestCode + ').'
          : 'Версия сайта не загружена.';
      } else {
        const parts = [label
          ? 'Последняя версия на сайте: ' + label + ' (сборка ' + latestCode + ').'
          : 'Версия сайта не загружена.'];
        parts.push('Android-устройств: ' + stats.android + ', на последней: ' + stats.latest + ', нужно обновить: ' + stats.needsUpdate
          + (stats.unknown ? ' (в т.ч. не сообщают версию: ' + stats.unknown + ')' : '') + '.');
        if (stats.web) parts.push('Браузерных устройств: ' + stats.web + '.');
        infoEl.textContent = parts.join(' ');
      }
    }
    const lastEl = $('updateLastRequest');
    if (lastEl) {
      if (lastUpdateRequest) {
        const lrLabel = lastUpdateRequest.versionName || (lastUpdateRequest.versionCode ? '1.0.' + lastUpdateRequest.versionCode : '');
        lastEl.hidden = false;
        lastEl.textContent = 'Последняя команда: ' + fmtDateTime(lastUpdateRequest.issuedAt)
          + (lrLabel ? ' → версия ' + lrLabel : ' → проверить обновление') + '.';
      } else {
        lastEl.hidden = true;
        lastEl.textContent = '';
      }
    }
    const list = $('updateDevicesList');
    const sum = $('updateDevicesSummary');
    const android = summary && Array.isArray(summary.devices)
      ? summary.devices.filter((p) => p && p.platform === 'android')
      : [];
    if (sum) sum.textContent = android.length ? '· ' + android.length + ' ' + plural(android.length, ['устройство', 'устройства', 'устройств']) : '· нет';
    if (!list) return;
    if (!android.length) {
      list.innerHTML = '<p class="admin-empty">Android-устройств пока нет.</p>';
      return;
    }
    list.innerHTML = android.map((p) => {
      const code = Number(p.appVersionCode) || 0;
      let versionBadge;
      if (!latestCode) versionBadge = '<span class="admin-badge">' + esc(appVersionText(p)) + '</span>';
      else if (code && code >= latestCode) versionBadge = '<span class="admin-badge green">' + esc(appVersionText(p)) + ' · последняя</span>';
      else versionBadge = '<span class="admin-badge warn">' + esc(appVersionText(p)) + ' · нужно обновить</span>';
      const seen = p.online
        ? '<span class="admin-badge green">онлайн</span>'
        : '<span class="admin-badge">' + esc(fmtAgo(p.updatedAt, Date.now())) + '</span>';
      return '<div class="admin-update-device"><strong>' + esc(deviceLabel(p)) + '</strong> ' + versionBadge + ' ' + seen + '</div>';
    }).join('');
  }
  async function sendUpdateAll() {
    const status = $('updateAllStatus');
    if (!config().room || !mesh) {
      if (status) status.textContent = 'Сеть не настроена.';
      return null;
    }
    if (status) status.textContent = 'Проверяем версию на сайте и отправляем команду…';
    let info = updateInfo;
    try {
      const fresh = await loadLatestUpdateInfo(true);
      if (fresh && fresh.versionCode) info = fresh;
    } catch (e) {}
    const issuedAt = Date.now();
    const cmd = {
      id: 'up' + issuedAt.toString(36) + Math.random().toString(36).slice(2, 6),
      versionCode: info && info.versionCode ? Number(info.versionCode) : 0,
      versionName: info && info.versionName ? String(info.versionName) : '',
      url: info && info.url ? String(info.url) : DEFAULT_APK_URL,
      publishedAt: info && info.publishedAt ? String(info.publishedAt) : '',
      issuedAt
    };
    let sent = false;
    if (typeof mesh.publishUpdate === 'function') {
      try { mesh.publishUpdate(cmd); sent = true; } catch (e) {}
    }
    if (!sent) {
      if (status) status.textContent = 'Не удалось отправить команду — обновите страницу.';
      return null;
    }
    lastUpdateRequest = cmd;
    try { localStorage.setItem(ADMIN_UPDATE_KEY, JSON.stringify(cmd)); } catch (e) {}
    const stats = updateStats(lastSummary);
    const label = versionLabel(info);
    if (status) {
      const base = 'Команда «Обновить у всех» отправлена' + (label ? ' (версия ' + label + ')' : '') + '.';
      if (!connected) {
        status.textContent = base + ' Связи с сетью сейчас нет — устройства получат её, как только появится соединение.';
      } else if (stats.needsUpdate) {
        status.textContent = base + ' Обновить нужно: ' + stats.needsUpdate + ' '
          + plural(stats.needsUpdate, ['Android-устройство', 'Android-устройства', 'Android-устройств'])
          + (stats.android ? ' из ' + stats.android : '') + ' — у них появится баннер «Обновить».';
      } else {
        status.textContent = base + ' Устройства проверят обновление.';
      }
    }
    renderUpdateCard();
    return cmd;
  }

  // ---------------- Вход по паролю и защита от перебора ----------------
  // В admin-config.js хранится только хеш пароля (секрет PARY_ADMIN_PIN_HASH).
  // Новый формат: pbkdf2$sha256$<итерации>$<соль base64>$<хеш hex>.
  // Старый формат (64 hex-символа SHA-256 без соли) поддерживается, пока не задан новый пароль.
  const ADMIN_GUARD_KEY = 'pary.admin.guard.v1';
  const ADMIN_MAX_FAILS = 5;                 // попыток до первой блокировки
  const ADMIN_LOCK_BASE_MS = 5 * 60 * 1000;  // 5 минут, дальше 10, 20, 40, максимум 60
  const ADMIN_LOCK_MAX_MS = 60 * 60 * 1000;
  const ADMIN_ATTEMPT_DELAY_MS = 350;
  let loginTimer = null;
  let loginBusy = false;

  function loadGuard() {
    try {
      const o = JSON.parse(localStorage.getItem(ADMIN_GUARD_KEY) || 'null');
      if (o && typeof o === 'object') {
        return { fails: Math.max(0, Number(o.fails) || 0), lockUntil: Math.max(0, Number(o.lockUntil) || 0) };
      }
    } catch (e) {}
    return { fails: 0, lockUntil: 0 };
  }
  function saveGuard(g) {
    try {
      const clean = { fails: Math.max(0, Number(g && g.fails) || 0), lockUntil: Math.max(0, Number(g && g.lockUntil) || 0) };
      localStorage.setItem(ADMIN_GUARD_KEY, JSON.stringify(clean));
    } catch (e) {}
  }
  function guardRemainingMs(g, now) {
    const until = Number(g && g.lockUntil) || 0;
    const t = Number(now) || Date.now();
    return until > t ? until - t : 0;
  }
  function lockMsForFails(fails) {
    const n = Math.max(0, Number(fails) || 0);
    if (n < ADMIN_MAX_FAILS) return 0;
    const extra = Math.min(4, n - ADMIN_MAX_FAILS);
    return Math.min(ADMIN_LOCK_MAX_MS, ADMIN_LOCK_BASE_MS * Math.pow(2, extra));
  }
  function fmtWait(ms) {
    const total = Math.max(1, Math.ceil((Number(ms) || 0) / 1000));
    const m = Math.floor(total / 60), s = total % 60;
    return m > 0 ? m + ' мин ' + (s < 10 ? '0' + s : s) + ' с' : total + ' с';
  }
  function setLoginLockedUi(ms) {
    const btn = $('adminLoginBtn');
    const input = $('adminPinInput');
    const locked = ms > 0;
    if (btn) btn.disabled = locked;
    if (input) input.disabled = locked;
    if (loginTimer) { clearTimeout(loginTimer); loginTimer = null; }
    if (!locked) { showLoginError(''); return; }
    showLoginError('Слишком много попыток. Повторите через ' + fmtWait(ms) + '.');
    loginTimer = setTimeout(() => {
      loginTimer = null;
      const left = guardRemainingMs(loadGuard(), Date.now());
      if (left > 0) { setLoginLockedUi(left); return; }
      const b = $('adminLoginBtn'), i = $('adminPinInput');
      if (b) b.disabled = false;
      if (i) i.disabled = false;
      showLoginError('');
    }, Math.min(1000, Math.max(250, ms)));
  }
  function fromBase64Bytes(str) {
    let b = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    const atobFn = (typeof atob === 'function') ? atob : (window.atob || null);
    const bin = atobFn(b);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function timingSafeEqualHex(a, b) {
    const x = String(a || ''), y = String(b || '');
    if (x.length !== y.length) return false;
    let diff = 0;
    for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
    return diff === 0;
  }
  async function pbkdf2Hex(password, saltBytes, iterations) {
    const c = (window.crypto && window.crypto.subtle) ? window.crypto : (typeof crypto !== 'undefined' && crypto.subtle ? crypto : null);
    if (!c) throw new Error('crypto is not available');
    const enc = typeof TextEncoder === 'function' ? new TextEncoder() : null;
    if (!enc) throw new Error('TextEncoder is not available');
    const key = await c.subtle.importKey('raw', enc.encode(String(password || '')), 'PBKDF2', false, ['deriveBits']);
    const bits = await c.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: iterations }, key, 256);
    return Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function verifyPassword(password) {
    const raw = String(config().pinHash || '').trim();
    if (!raw) return !config().room; // без сети (локально) вход открыт; в сети без пароля вход закрыт
    const pw = String(password || '');
    if (!pw || pw.length > 256) return false;
    if (raw.indexOf('pbkdf2$sha256$') === 0) {
      const parts = raw.split('$');
      if (parts.length !== 5) return false;
      const iterations = Number(parts[2]);
      if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 5000000) return false;
      try {
        const salt = fromBase64Bytes(parts[3]);
        const expected = String(parts[4] || '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(expected)) return false;
        const got = await pbkdf2Hex(pw, salt, iterations);
        return timingSafeEqualHex(got, expected);
      } catch (e) { return false; }
    }
    // Старый формат: SHA-256 без соли.
    const legacy = raw.toLowerCase();
    const lib = netLib();
    if (/^[0-9a-f]{64}$/.test(legacy) && lib && typeof lib.sha256Hex === 'function') {
      try {
        const got = await lib.sha256Hex(pw);
        return timingSafeEqualHex(String(got).toLowerCase(), legacy);
      } catch (e) { return false; }
    }
    return false;
  }
  function showLoginError(text) {
    const el = $('adminLoginError');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }
  async function tryLogin() {
    if (loginBusy) return;
    const now = Date.now();
    const g = loadGuard();
    const left = guardRemainingMs(g, now);
    if (left > 0) { setLoginLockedUi(left); return; }
    const input = $('adminPinInput');
    const password = input ? input.value : '';
    if (String(config().pinHash || '').trim() && !password) return showLoginError('Введите пароль');
    loginBusy = true;
    const btn = $('adminLoginBtn');
    if (btn) btn.disabled = true;
    try {
      // Пауза перед проверкой: перебор вручную и скриптом через интерфейс становится медленным.
      await new Promise((resolve) => setTimeout(resolve, ADMIN_ATTEMPT_DELAY_MS));
      const ok = await verifyPassword(password);
      if (!ok) {
        const fails = (Number(g.fails) || 0) + 1;
        const lockMs = lockMsForFails(fails);
        saveGuard({ fails: fails, lockUntil: lockMs ? Date.now() + lockMs : 0 });
        if (input) input.value = '';
        if (lockMs) { setLoginLockedUi(lockMs); return; }
        if (btn) btn.disabled = false;
        showLoginError('Неверный пароль. Осталось попыток: ' + Math.max(0, ADMIN_MAX_FAILS - fails) + '.');
        return;
      }
      saveGuard({ fails: 0, lockUntil: 0 });
      if (loginTimer) { clearTimeout(loginTimer); loginTimer = null; }
      showLoginError('');
      if (input) input.value = '';
      if (btn) btn.disabled = false;
      try { sessionStorage.setItem('pary.admin.ok', '1'); } catch (e) {}
      unlock();
    } finally {
      loginBusy = false;
    }
  }
  function unlock() {
    const login = $('adminLogin');
    const app = $('adminApp');
    if (login) login.hidden = true;
    if (app) app.hidden = false;
    if (!config().room) {
      setConn(false, 'Сеть не настроена');
      renderAll();
      return;
    }
    startMesh();
    renderAll();
  }
  function logout() {
    try { sessionStorage.removeItem('pary.admin.ok'); } catch (e) {}
    if (mesh) { try { mesh.stop(); } catch (e) {} mesh = null; }
    if ($('adminPinInput')) $('adminPinInput').value = '';
    showLoginError('');
    if ($('adminApp')) $('adminApp').hidden = true;
    if ($('adminLogin')) $('adminLogin').hidden = false;
  }

  // ---------------- Сеть ----------------
  function setConn(on, text) {
    const el = $('connBadge');
    if (!el) return;
    el.textContent = text || (on ? 'В сети' : 'Нет связи');
    el.className = 'admin-conn ' + (on ? 'is-on' : 'is-off');
  }
  function startMesh() {
    const lib = netLib();
    const c = config();
    if (!lib || !c.room) { setConn(false, 'Сеть не настроена'); return; }
    const adminId = 'admin' + Math.random().toString(36).slice(2, 10);
    mesh = lib.connect({
      room: c.room,
      brokers: Array.isArray(c.brokers) ? c.brokers : [],
      clientId: adminId,
      onPeer: (snap) => {
        const id = String(snap.deviceId || '');
        if (!id) return;
        const prev = peers.get(id);
        if (!prev || (Number(snap.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
          peers.set(id, snap);
          scheduleRender();
        }
      },
      onConfig: (cfg) => {
        if (!cfg || typeof cfg !== 'object') return;
        const g = lib.normalizeGeo(cfg.geo || cfg);
        g.updatedAt = Number(cfg.updatedAt) || g.updatedAt || 0;
        if (g.updatedAt && g.updatedAt < geo.updatedAt) return;
        saveGeo(g);
        updateGeoForm();
        scheduleRender();
      },
      onNews: (msg) => {
        if (!msg || typeof msg !== 'object') return;
        news = normalizeNewsList(msg.items);
        saveAdminNews();
        renderNewsAdmin();
      },
      onPing: () => scheduleRender(),
      onStatus: (st) => {
        const was = connected;
        connected = !!(st && st.connected);
        if (connected) {
          const n = (st.connectedBrokers || []).length;
          setConn(true, `В сети (${n}/${st.total || n})`);
          if (!was) { try { mesh.ping(); } catch (e) {} }
        } else {
          setConn(false, 'Нет связи с сетью…');
        }
      }
    });
    try { mesh.ping(); } catch (e) {}
    setInterval(() => { try { mesh && mesh.ping(); } catch (e) {} }, 30000);
    setInterval(() => { if ($('adminApp') && !$('adminApp').hidden) renderAll(); }, 15000);
  }
  function scheduleRender() {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(() => { renderTimer = null; renderAll(); }, 250);
  }

  // ---------------- Рендер: расписания ----------------
  function classLine(c) {
    const day = DAY_SHORT[Number(c.day)] || '—';
    const parity = c.parity === 'even' ? ' · чётная' : c.parity === 'odd' ? ' · нечётная' : '';
    const meta = [];
    if (c.room) meta.push('каб. ' + c.room);
    if (c.teacher) meta.push(c.teacher);
    return `<li><span class="c-day">${esc(day)} ${esc(c.start)}–${esc(c.end)}</span> · ${esc(c.subject)}${parity}${meta.length ? ` <span class="c-meta">· ${esc(meta.join(' · '))}</span>` : ''}</li>`;
  }
  function scheduleDetails(s, key) {
    const classes = Array.isArray(s.classes) ? s.classes.slice().sort((a, b) => (a.day - b.day) || String(a.start).localeCompare(String(b.start))) : [];
    const open = openDetails.has(key) ? ' open' : '';
    return `<details class="admin-schedule" data-key="${esc(key)}"${open}>
      <summary>${esc(s.name || 'Расписание')} <span>· ${classes.length} ${plural(classes.length, ['пара', 'пары', 'пар'])}</span></summary>
      ${classes.length ? `<ul class="admin-classes">${classes.map(classLine).join('')}</ul>` : '<p class="admin-empty">Пары не добавлены</p>'}
    </details>`;
  }
  function collectOpenDetails() {
    document.querySelectorAll('details.admin-schedule[open]').forEach((d) => {
      if (d.dataset && d.dataset.key) openDetails.add(d.dataset.key);
    });
  }

  function eventsHtml(events, withWho, limit) {
    const list = (events || []).slice(0, limit || 10);
    if (!list.length) return '<p class="admin-empty">Пока нет действий</p>';
    return `<ul class="admin-events">${list.map((e) => `<li>
      <time>${esc(fmtDateTime(e.t))}</time>
      ${withWho ? `<span class="ev-who">${esc(e.name || e.group || String(e.deviceId || '').slice(0, 6))}:</span>` : ''}
      <span>${esc(e.text || e.type || '')}</span>
    </li>`).join('')}</ul>`;
  }

  // ---------------- Рендер: пользователи ----------------
  function geoLine(p) {
    const g = p.geo && typeof p.geo === 'object' ? p.geo : {};
    if (!g.enabled) return 'Геозона выключена';
    if (g.lat === null || g.lat === undefined || g.lon === null || g.lon === undefined) return 'Координаты университета не заданы';
    if (g.inside === true) return `Рядом с университетом (${fmtDistance(g.distance)})`;
    if (g.inside === false) return `Далеко от университета (${fmtDistance(g.distance)})`;
    return 'Местоположение ещё не определено';
  }
  function userCard(p, now) {
    const name = String(p.name || '').trim();
    const group = String(p.group || '').trim();
    const schedules = Array.isArray(p.schedules) ? p.schedules : [];
    const classesCount = schedules.reduce((n, s) => n + (Array.isArray(s.classes) ? s.classes.length : 0), 0);
    const st = p.stats && typeof p.stats === 'object' ? p.stats : {};
    const n = p.notifications && typeof p.notifications === 'object' ? p.notifications : {};
    const g = p.geo && typeof p.geo === 'object' ? p.geo : {};
    const isInside = g.inside === true;
    const geoBadge = g.enabled && g.lat !== null && g.lat !== undefined
      ? (isInside ? '<span class="admin-badge green">📍 возле универа</span>' : (g.inside === false ? '<span class="admin-badge warn">📍 далеко</span>' : '<span class="admin-badge">📍 нет точки</span>'))
      : '';
    const scheduleHtml = schedules.length
      ? schedules.map((s, i) => scheduleDetails(s, p.deviceId + ':' + (s.id || i))).join('')
      : '<p class="admin-empty">Расписания нет</p>';
    const detailsKey = 'user:' + p.deviceId;
    return `<article class="admin-user ${p.online ? 'is-online' : ''}">
      <div class="admin-user-head">
        <div class="admin-user-name">${esc(name || 'Без имени')}</div>
        <div class="admin-badges">
          <span class="admin-badge ${p.online ? 'green' : ''}">${p.online ? '● онлайн' : '○ ' + esc(fmtAgo(p.updatedAt, now))}</span>
          ${group ? `<span class="admin-badge blue">${esc(group)}</span>` : '<span class="admin-badge">без группы</span>'}
          ${geoBadge}
        </div>
      </div>
      <div class="admin-meta">
        <span>Устройство: <b>${esc(platformLabel(p.platform))}</b></span>
        <span>Версия: <b>${esc(appVersionText(p))}</b></span>
        <span>Активность: <b>${esc(fmtAgo(p.updatedAt, now))}</b></span>
        <span>Раздел: <b>${esc(TAB_NAMES[p.activeTab] || p.activeTab || '—')}</b></span>
        <span>Пар: <b>${classesCount}</b> в ${schedules.length} ${plural(schedules.length, ['расписании', 'расписаниях', 'расписаниях'])}</span>
        <span>Долги: <b>${Number(st.debtsOpen) || 0}</b> открыто</span>
        <span>Преподавателей: <b>${Number(st.teachers) || 0}</b></span>
        <span>Напоминания: <b>${n.enabled === false ? 'выключены' : 'включены'}</b></span>
        <span>Геозона: <b>${esc(geoLine(p))}</b></span>
      </div>
      <div class="admin-schedules">${scheduleHtml}</div>
      <details class="admin-schedule" data-key="${esc(detailsKey)}"${openDetails.has(detailsKey) ? ' open' : ''}>
        <summary>Последние действия <span>· ${(p.events || []).length}</span></summary>
        ${eventsHtml(p.events, false, 12)}
      </details>
    </article>`;
  }
  function renderUsers(summary, now) {
    const box = $('usersList');
    if (!box) return;
    const q = String(($('userSearch') && $('userSearch').value) || '').trim().toLowerCase();
    const list = summary.devices.filter((p) => {
      if (!q) return true;
      return [p.name, p.group, p.deviceId, p.platform].some((x) => String(x || '').toLowerCase().includes(q));
    });
    box.innerHTML = list.length
      ? list.map((p) => userCard(p, now)).join('')
      : `<p class="admin-empty">${summary.devices.length ? 'Ничего не найдено.' : 'Пока нет данных с устройств.'}</p>`;
  }

  // ---------------- Рендер: группы ----------------
  function groupCard(g, now) {
    const online = g.devices.filter((d) => d.online).length;
    const schedulesHtml = g.schedules.length
      ? g.schedules.map((s, i) => {
          const who = s.devices.map((id) => {
            const p = g.devices.find((x) => x.deviceId === id);
            return p ? deviceLabel(p) : id;
          });
          return `<div class="admin-schedule">
            <div class="admin-group-title">
              <span><strong>${esc(s.name || 'Расписание')}</strong> <span class="muted small">· ${s.classes.length} ${plural(s.classes.length, ['пара', 'пары', 'пар'])}</span></span>
              <span class="admin-badge ${g.schedules.length > 1 ? 'warn' : 'green'}">${g.schedules.length > 1 ? 'вариант ' + (i + 1) : 'у всех одинаковое'}</span>
            </div>
            <p class="muted small" style="margin:6px 0 0">У кого: ${esc(who.join(', '))}</p>
            ${s.classes.length ? `<ul class="admin-classes">${s.classes.slice().sort((a, b) => (a.day - b.day) || String(a.start).localeCompare(String(b.start))).map(classLine).join('')}</ul>` : '<p class="admin-empty">Пары не добавлены</p>'}
          </div>`;
        }).join('')
      : '<p class="admin-empty">Расписаний нет</p>';
    const detailsKey = 'group:' + g.name;
    return `<article class="admin-user ${online ? 'is-online' : ''}">
      <div class="admin-user-head">
        <div class="admin-user-name">${esc(g.name)}</div>
        <div class="admin-badges">
          <span class="admin-badge blue">${g.devices.length} ${plural(g.devices.length, ['студент', 'студента', 'студентов'])}</span>
          <span class="admin-badge ${online ? 'green' : ''}">${online} онлайн</span>
          <span class="admin-badge ${g.schedules.length > 1 ? 'warn' : ''}">${g.schedules.length} ${plural(g.schedules.length, ['вариант', 'варианта', 'вариантов'])} расписания</span>
        </div>
      </div>
      <p class="muted small">Устройства: ${esc(g.devices.map(deviceLabel).join(', '))}</p>
      <details class="admin-schedule" data-key="${esc(detailsKey)}"${openDetails.has(detailsKey) ? ' open' : ''}>
        <summary>Показать расписания группы <span>· ${g.schedules.reduce((n, s) => n + s.classes.length, 0)} пар</span></summary>
        <div class="admin-schedules" style="margin-top:8px">${schedulesHtml}</div>
      </details>
    </article>`;
  }
  function renderGroups(summary, now) {
    const box = $('groupsList');
    if (!box) return;
    const ov = $('overviewGroups');
    const empty = '<p class="admin-empty">Пока нет групп.</p>';
    if (box) box.innerHTML = summary.groups.length ? summary.groups.map((g) => groupCard(g, now)).join('') : empty;
    if (ov) {
      ov.innerHTML = summary.groups.length
        ? summary.groups.map((g) => `<div class="admin-schedule">
            <div class="admin-group-title">
              <strong>${esc(g.name)}</strong>
              <span class="admin-badge ${g.schedules.length > 1 ? 'warn' : 'green'}">${g.devices.length} чел. · ${g.schedules.length} ${plural(g.schedules.length, ['вариант', 'варианта', 'вариантов'])}</span>
            </div>
            <ul class="admin-classes">${g.schedules.slice(0, 4).map((s, i) => `<li><span class="c-day">${esc(s.name || 'Расписание')}</span> — ${s.classes.length} ${plural(s.classes.length, ['пара', 'пары', 'пар'])}${g.schedules.length > 1 ? ' (вариант ' + (i + 1) + ')' : ''}</li>`).join('')}</ul>
          </div>`).join('')
        : empty;
    }
  }
  function renderActivity(summary) {
    const box = $('activityList');
    if (box) {
      box.innerHTML = summary.events.length
        ? `<div class="admin-card">${eventsHtml(summary.events, true, 150)}</div>`
        : '<p class="admin-empty">Пока нет действий.</p>';
    }
    const ov = $('overviewEvents');
    if (ov) ov.innerHTML = eventsHtml(summary.events, true, 8);
  }
  function renderGeoDevices(summary) {
    const box = $('geoDevices');
    if (!box) return;
    if (!summary.devices.length) { box.innerHTML = '<p class="admin-empty">Нет данных с устройств.</p>'; return; }
    box.innerHTML = summary.devices.map((p) => {
      const g = p.geo && typeof p.geo === 'object' ? p.geo : {};
      const badge = !geoShareOn(g)
        ? '<span class="admin-badge">геоданные выключены</span>'
        : (g.inside === true ? '<span class="admin-badge green">рядом</span>' : (g.inside === false ? '<span class="admin-badge warn">далеко</span>' : '<span class="admin-badge">нет точки</span>'));
      const pos = g.lastLat !== undefined && g.lastLat !== null
        ? `${Number(g.lastLat).toFixed(5)}, ${Number(g.lastLon).toFixed(5)} · ${esc(fmtDistance(g.distance))} · ${esc(fmtAgo(g.lastAt, Date.now()))}`
        : 'точка ещё не определена (' + esc(geoNoPointReason(g)) + ')';
      return `<div class="admin-schedule">
        <div class="admin-group-title"><strong>${esc(deviceLabel(p))}</strong> ${badge}</div>
        <p class="muted small" style="margin:6px 0 0">${pos}${p.platform === 'android' ? ' · Android' : ''}</p>
      </div>`;
    }).join('');
  }

  // ---------------- Карта Алмалыка: только в админ-панели ----------------
  // На карте показываются устройства, у которых включены геоданные и уже есть
  // последняя известная точка (geo.lastLat / geo.lastLon из снимка устройства).
  // В основном приложении этой карты нет — координаты видны только админу.
  // Геоданные для карты включены, если пользователь не выключил передачу точки
  // (share). В старых снимках без share ориентируемся на прежний признак enabled.
  function geoShareOn(g) {
    if (!g || typeof g !== 'object') return false;
    if (g.share !== undefined) return g.share !== false;
    return g.enabled !== false;
  }
  function geoNoPointReason(g) {
    if (!g || typeof g !== 'object') return 'нет данных о геолокации';
    if (g.perm === 'denied' || g.perm === 'prompt' || g.permGranted === false) return 'нет разрешения на геолокацию';
    if (g.lastError && g.lastError.text) return 'ошибка: ' + String(g.lastError.text).slice(0, 80);
    if (g.permGranted === true) return 'разрешение есть, точка ещё не получена';
    return 'точка ещё не определялась';
  }
  function readGeoPoint(g) {
    if (!g || typeof g !== 'object') return null;
    const rawLat = g.lastLat, rawLon = g.lastLon;
    if (rawLat === null || rawLat === undefined || rawLat === '' || rawLon === null || rawLon === undefined || rawLon === '') return null;
    const lat = Number(rawLat), lon = Number(rawLon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    if (Math.abs(lat) < 1e-9 && Math.abs(lon) < 1e-9) return null;
    return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
  }
  function geoMapDevices(summary, now) {
    const ts = Number(now) || Date.now();
    const devices = summary && Array.isArray(summary.devices) ? summary.devices : [];
    const lib = netLib();
    const hasGeoZone = geo.lat !== null && geo.lat !== undefined && geo.lon !== null && geo.lon !== undefined;
    const out = [];
    devices.forEach((p) => {
      if (!p || typeof p !== 'object') return;
      const g = p.geo && typeof p.geo === 'object' ? p.geo : null;
      // Показываем только тех, у кого включена передача геоданных (share).
      if (!geoShareOn(g)) return;
      const pt = readGeoPoint(g);
      const lastAt = Number(g.lastAt) || 0;
      let distance = null;
      if (pt) {
        if (hasGeoZone && lib && typeof lib.distanceMeters === 'function') {
          distance = lib.distanceMeters(pt.lat, pt.lon, geo.lat, geo.lon);
        }
        if (distance === null && g.distance !== null && g.distance !== undefined && Number.isFinite(Number(g.distance))) {
          distance = Math.round(Number(g.distance));
        }
      }
      let inside = null;
      if (pt) {
        if (distance !== null && hasGeoZone) inside = distance <= (Number(geo.radius) || 300);
        else if (typeof g.inside === 'boolean') inside = g.inside;
      }
      const stale = !p.online || !lastAt || ts - lastAt > MAP_STALE_MS;
      out.push({
        deviceId: String(p.deviceId || ''),
        name: String(p.name || '').trim(),
        group: String(p.group || '').trim(),
        platform: p.platform === 'android' ? 'android' : 'web',
        online: !!p.online,
        updatedAt: Number(p.updatedAt) || 0,
        label: deviceLabel(p),
        hasPoint: !!pt,
        reason: pt ? '' : geoNoPointReason(g),
        perm: g.perm ? String(g.perm) : '',
        permGranted: g.permGranted === true,
        lat: pt ? pt.lat : null,
        lon: pt ? pt.lon : null,
        lastAt,
        distance,
        inside,
        stale
      });
    });
    out.sort((a, b) => (Number(b.hasPoint) - Number(a.hasPoint))
      || (Number(b.online) - Number(a.online))
      || a.label.localeCompare(b.label, 'ru'));
    return out;
  }
  function geoMapStats(summary, now) {
    const devices = summary && Array.isArray(summary.devices) ? summary.devices : [];
    const enabled = geoMapDevices(summary, now);
    const onMap = enabled.filter((d) => d.hasPoint).length;
    const noPerm = enabled.filter((d) => !d.hasPoint && d.reason === 'нет разрешения на геолокацию').length;
    return {
      total: devices.length,
      enabled: enabled.length,
      onMap,
      noPoint: enabled.length - onMap,
      noPerm,
      disabled: devices.length - enabled.length
    };
  }
  function geoMapRenderKey(devices) {
    return JSON.stringify([
      !!geo.enabled, geo.lat, geo.lon, geo.radius,
      devices.filter((d) => d.hasPoint).map((d) => [d.deviceId, d.lat, d.lon, d.label, d.name, d.group, d.inside, d.stale])
    ]);
  }
  function mapPopupHtml(d, ts) {
    const rows = [];
    rows.push('<strong>' + esc(d.name || 'Без имени') + '</strong>');
    if (d.group) rows.push('<div>' + esc(d.group) + '</div>');
    rows.push('<div>' + (d.online ? '● онлайн' : '○ ' + esc(fmtAgo(d.updatedAt, ts))) + '</div>');
    let geoText;
    if (d.inside === true) geoText = 'Рядом с университетом';
    else if (d.inside === false) geoText = 'Далеко от университета';
    else geoText = 'Геозона не настроена';
    if (d.distance !== null) geoText += ' · ' + fmtDistance(d.distance);
    rows.push('<div>📍 ' + esc(geoText) + '</div>');
    rows.push('<div>Точка: ' + esc(d.lastAt ? fmtAgo(d.lastAt, ts) : 'время неизвестно') + '</div>');
    const lat = encodeURIComponent(d.lat), lon = encodeURIComponent(d.lon);
    rows.push('<div><a href="https://www.openstreetmap.org/?mlat=' + lat + '&amp;mlon=' + lon + '#map=17/' + lat + '/' + lon + '" target="_blank" rel="noopener">Открыть в OpenStreetMap</a></div>');
    return '<div class="admin-map-popup">' + rows.join('') + '</div>';
  }
  function mapPinIcon(d, L) {
    const cls = d.stale ? 'is-stale' : (d.inside === true ? 'is-inside' : 'is-outside');
    const initial = Array.from(d.name || d.group || '?')[0] || '?';
    return L.divIcon({
      className: 'admin-map-marker',
      html: '<span class="admin-map-pin ' + cls + '"><span>' + esc(initial.toUpperCase()) + '</span></span>',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14]
    });
  }
  function ensureGeoMap() {
    if (leafletMap) return true;
    const el = $('geoMap');
    const L = window.L;
    if (!el || !L || typeof L.map !== 'function' || typeof L.tileLayer !== 'function' || typeof L.marker !== 'function') return false;
    try {
      leafletMap = L.map(el, {
        zoomControl: true,
        attributionControl: true,
        minZoom: 8,
        maxZoom: 19,
        scrollWheelZoom: false
      });
      leafletMap.setView([ALMALYK_CENTER.lat, ALMALYK_CENTER.lon], ALMALYK_CENTER.zoom);
      const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        minZoom: 8,
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
      });
      // Если подложка OSM не загрузилась (нет интернета), карта остаётся
      // рабочей: метки, круг геозоны и список устройств видны на сетке.
      if (typeof tiles.on === 'function') {
        tiles.on('tileload', () => {
          const wasFailed = mapTileFailed;
          mapTileLoaded = true;
          mapTileFailed = false;
          if (wasFailed) renderGeoMap(lastSummary || { devices: [] }, Date.now());
        });
        tiles.on('tileerror', () => {
          if (mapTileLoaded || mapTileFailed) return;
          mapTileFailed = true;
          const st = $('mapStatus');
          if (st && !st.textContent.includes('Подложка OpenStreetMap не загрузилась')) {
            st.textContent = (st.textContent ? st.textContent + ' ' : '') + 'Подложка OpenStreetMap не загрузилась — проверьте интернет; метки и список работают.';
          }
        });
      }
      tiles.addTo(leafletMap);
      mapOverlayLayer = L.layerGroup().addTo(leafletMap);
      mapDevicesLayer = L.layerGroup().addTo(leafletMap);
      mapMarkersById = new Map();
      mapRenderKey = '';
      // Подпись города остаётся видна, даже если интернет-подложка не загрузилась.
      const city = L.marker([ALMALYK_CENTER.lat, ALMALYK_CENTER.lon], {
        icon: L.divIcon({ className: 'admin-map-city', iconSize: [8, 8], iconAnchor: [4, 4], html: '' }),
        interactive: false,
        zIndexOffset: -50
      });
      city.addTo(leafletMap);
      if (typeof city.bindTooltip === 'function') {
        city.bindTooltip('Алмалык', { permanent: true, direction: 'top', className: 'admin-map-city-tip', offset: [0, -6] });
      }
      return true;
    } catch (e) {
      leafletMap = null;
      mapOverlayLayer = null;
      mapDevicesLayer = null;
      mapMarkersById = new Map();
      mapRenderKey = '';
      return false;
    }
  }
  function drawGeoMap(devices, ts) {
    if (!leafletMap || !mapOverlayLayer || !mapDevicesLayer) return false;
    const L = window.L;
    if (!L || typeof L.marker !== 'function') return false;
    mapOverlayLayer.clearLayers();
    mapDevicesLayer.clearLayers();
    mapMarkersById = new Map();
    const hasGeoZone = geo.lat !== null && geo.lat !== undefined && geo.lon !== null && geo.lon !== undefined;
    if (hasGeoZone && geo.enabled !== false) {
      if (typeof L.circle === 'function') {
        L.circle([geo.lat, geo.lon], {
          radius: Number(geo.radius) || 300,
          color: '#4f46e5',
          weight: 2,
          fillColor: '#4f46e5',
          fillOpacity: 0.1,
          interactive: false
        }).addTo(mapOverlayLayer);
      }
      const uni = L.marker([geo.lat, geo.lon], {
        icon: L.divIcon({
          className: 'admin-map-uni',
          iconSize: [30, 30],
          iconAnchor: [15, 15],
          html: '<span class="admin-map-uni-pin">🎓</span>'
        }),
        zIndexOffset: 200
      });
      uni.addTo(mapOverlayLayer);
      if (typeof uni.bindTooltip === 'function') {
        uni.bindTooltip('Университет · радиус ' + (Number(geo.radius) || 300) + ' м', { direction: 'top', offset: [0, -12] });
      }
    }
    devices.filter((d) => d.hasPoint).forEach((d) => {
      const marker = L.marker([d.lat, d.lon], {
        icon: mapPinIcon(d, L),
        zIndexOffset: d.online ? 100 : 0
      });
      marker.addTo(mapDevicesLayer);
      if (typeof marker.bindPopup === 'function') marker.bindPopup(mapPopupHtml(d, ts), { maxWidth: 270 });
      if (typeof marker.bindTooltip === 'function') marker.bindTooltip(esc(d.label), { direction: 'top', offset: [0, -14] });
      mapMarkersById.set(d.deviceId, marker);
    });
    return true;
  }
  function renderGeoMap(summary, now) {
    const ts = Number(now) || Date.now();
    const devices = geoMapDevices(summary, ts);
    const stats = geoMapStats(summary, ts);
    const badge = $('mapEnabledBadge');
    if (badge) {
      badge.textContent = 'Геоданные включены: ' + stats.enabled;
      badge.className = 'admin-badge' + (stats.enabled ? ' green' : '');
    }
    const countEl = $('mapDevicesCount');
    if (countEl) countEl.textContent = devices.length ? '· ' + devices.length : '';

    const panel = document.querySelector ? document.querySelector('[data-apanel="map"]') : null;
    const visible = !panel || !panel.hidden;
    let mapReady = !!leafletMap;
    if (visible) {
      const ready = ensureGeoMap();
      const fb = $('mapFallback');
      const box = $('geoMap');
      if (fb) fb.hidden = ready;
      if (box) box.hidden = !ready;
      mapReady = ready;
    }
    if (leafletMap) {
      const key = geoMapRenderKey(devices);
      if (key !== mapRenderKey) {
        drawGeoMap(devices, ts);
        mapRenderKey = key;
      }
      mapReady = true;
    }

    let outside = 0;
    if (mapReady && leafletMap && typeof leafletMap.getBounds === 'function') {
      try {
        const bounds = leafletMap.getBounds();
        devices.forEach((d) => {
          if (d.hasPoint && bounds && typeof bounds.contains === 'function' && !bounds.contains([d.lat, d.lon])) outside++;
        });
      } catch (e) {}
    }
    const status = $('mapStatus');
    if (status) {
      const parts = [];
      if (!stats.total) {
        parts.push('Пока нет данных с устройств. Как только студенты откроют приложение с включённой геолокацией, они появятся на карте.');
      } else {
        parts.push('На карте: ' + stats.onMap + ' из ' + stats.enabled + ' устройств с включёнными геоданными.');
        if (stats.noPoint) parts.push('Точка ещё не определена: ' + stats.noPoint + '.');
        if (stats.noPerm) parts.push('Нет разрешения на геолокацию: ' + stats.noPerm + ' — откройте приложение на устройстве и нажмите «Разрешить геолокацию».');
        if (stats.disabled) parts.push('Без геоданных: ' + stats.disabled + '.');
      }
      if (visible && !mapReady) parts.push('Карта не загрузилась — координаты доступны в списке ниже.');
      if (visible && mapReady && mapTileFailed) parts.push('Подложка OpenStreetMap не загрузилась — проверьте интернет; метки и список работают.');
      if (outside) parts.push('Вне видимой области карты: ' + outside + ' — нажмите «Показать всех».');
      status.textContent = parts.join(' ');
    }

    const list = $('mapDevicesList');
    if (!list) return;
    if (!devices.length) {
      list.innerHTML = '<p class="admin-empty">' + (stats.total
        ? 'Среди устройств пока нет тех, у кого включены геоданные.'
        : 'Пока нет данных с устройств.') + '</p>';
      return;
    }
    list.innerHTML = devices.map((d) => {
      const badges = [];
      badges.push(d.online
        ? '<span class="admin-badge green">● онлайн</span>'
        : '<span class="admin-badge">○ ' + esc(fmtAgo(d.updatedAt, ts)) + '</span>');
      if (!d.hasPoint) {
        badges.push('<span class="admin-badge">' + (d.reason === 'нет разрешения на геолокацию' ? 'нет разрешения' : 'точка не определена') + '</span>');
      } else {
        if (d.stale) badges.push('<span class="admin-badge">точка устарела</span>');
        if (d.inside === true) badges.push('<span class="admin-badge green">📍 рядом</span>');
        else if (d.inside === false) badges.push('<span class="admin-badge warn">📍 далеко</span>');
        else badges.push('<span class="admin-badge">📍 геоданные вкл.</span>');
      }
      const pos = d.hasPoint
        ? '📍 ' + esc(d.lat.toFixed(5) + ', ' + d.lon.toFixed(5))
          + (d.distance !== null ? ' · ' + esc(fmtDistance(d.distance)) + ' до университета' : '')
          + ' · точка ' + esc(d.lastAt ? fmtAgo(d.lastAt, ts) : 'без времени')
        : (d.reason === 'нет разрешения на геолокацию'
          ? 'Геоданные включены, но на устройстве нет разрешения на геолокацию. Откройте приложение и нажмите «Разрешить геолокацию».'
          : 'Геоданные включены, но координаты ещё не определены (' + esc(d.reason || 'точка ещё не определялась') + '). Откройте приложение на устройстве и разрешите геолокацию.');
      return '<div class="admin-map-device">'
        + '<div class="admin-group-title"><strong>' + esc(d.label) + '</strong><span class="admin-badges">' + badges.join('') + '</span></div>'
        + '<p class="muted small" style="margin:0">' + pos + '</p>'
        + (d.hasPoint
          ? '<div class="admin-map-device-actions"><button type="button" class="btn btn-outline btn-sm" data-map-focus="' + esc(d.deviceId) + '">Показать на карте</button></div>'
          : '')
        + '</div>';
    }).join('');
  }
  function fitMapToDevices(animate) {
    if (!leafletMap && !ensureGeoMap()) return false;
    const pts = [];
    if (geo.lat !== null && geo.lat !== undefined && geo.lon !== null && geo.lon !== undefined) pts.push([geo.lat, geo.lon]);
    geoMapDevices(lastSummary, Date.now()).forEach((d) => { if (d.hasPoint) pts.push([d.lat, d.lon]); });
    if (!pts.length) {
      leafletMap.setView([ALMALYK_CENTER.lat, ALMALYK_CENTER.lon], ALMALYK_CENTER.zoom, { animate: !!animate });
      return false;
    }
    if (pts.length === 1) {
      leafletMap.setView(pts[0], 16, { animate: !!animate });
      return true;
    }
    const L = window.L;
    if (!L || typeof L.latLngBounds !== 'function') return false;
    const bounds = L.latLngBounds(pts).pad(0.25);
    leafletMap.fitBounds(bounds, { maxZoom: 16, animate: !!animate });
    return true;
  }
  function centerMapOnAlmalyk(animate) {
    if (!leafletMap && !ensureGeoMap()) return false;
    leafletMap.setView([ALMALYK_CENTER.lat, ALMALYK_CENTER.lon], ALMALYK_CENTER.zoom, { animate: !!animate });
    return true;
  }
  function focusMapDevice(deviceId) {
    const id = String(deviceId || '');
    const d = geoMapDevices(lastSummary, Date.now()).find((x) => x.deviceId === id && x.hasPoint);
    if (!d) return false;
    const panel = document.querySelector ? document.querySelector('[data-apanel="map"]') : null;
    if ((panel && panel.hidden) || !leafletMap) {
      if (panel && panel.hidden) switchPanel('map');
      else renderGeoMap(lastSummary, Date.now());
    }
    if (!leafletMap) {
      const status = $('mapStatus');
      if (status) status.textContent = 'Карта не загрузилась — координаты устройства: ' + d.lat.toFixed(5) + ', ' + d.lon.toFixed(5) + '.';
      return false;
    }
    try { leafletMap.setView([d.lat, d.lon], 16, { animate: true }); } catch (e) {}
    const marker = mapMarkersById.get(d.deviceId);
    if (marker && typeof marker.openPopup === 'function') {
      try { marker.openPopup(); } catch (e) {}
    }
    return true;
  }

  // ---------------- Рендер: рассылки ----------------
  function populateNewsTargets(summary) {
    const sel = $('newsTargetSelect');
    if (!sel) return;
    const cur = sel.value || 'all';
    const groups = (summary && Array.isArray(summary.groups) ? summary.groups : [])
      .map((g) => String(g.name || '').trim())
      .filter((name) => name && name !== 'Без группы');
    const html = ['<option value="all">👥 Всем пользователям</option>']
      .concat(groups.map((name) => '<option value="' + esc(name) + '">Группа: ' + esc(name) + '</option>'))
      .join('');
    if (sel.innerHTML !== html) sel.innerHTML = html;
    sel.value = groups.includes(cur) ? cur : 'all';
    updateNewsRecipients(summary);
  }
  function updateNewsRecipients(summary) {
    const el = $('newsRecipients');
    if (!el) return;
    const target = $('newsTargetSelect') && $('newsTargetSelect').value ? $('newsTargetSelect').value : 'all';
    const n = newsRecipientsCount(target, summary || lastSummary);
    const who = target === 'all' ? 'все устройства' : 'группа «' + target + '»';
    el.textContent = 'Получателей сейчас в сети: ' + n + ' (' + who + ').';
  }
  function renderNewsAdmin() {
    const box = $('newsAdminList');
    const countEl = $('newsCount');
    if (countEl) countEl.textContent = news.length ? '· ' + news.length : '';
    if (!box) return;
    if (!news.length) {
      box.innerHTML = '<p class="admin-empty">Пока нет рассылок.</p>';
      return;
    }
    const summary = lastSummary;
    box.innerHTML = news.map((item) => {
      const kind = item.kind || 'news';
      const target = item.target || 'all';
      const badgeClass = kind === 'important' ? 'red' : kind === 'message' ? 'blue' : '';
      const cnt = summary ? newsRecipientsCount(target, summary) : null;
      const targetText = target === 'all' ? 'Всем пользователям' : 'Группа: ' + target;
      return '<article class="admin-news-item" data-news-id="' + esc(item.id) + '">'
        + '<div class="admin-news-head">'
        + '<div class="admin-badges">'
        + '<span class="admin-badge ' + badgeClass + '">' + esc(newsKindLabel(kind)) + '</span>'
        + '<span class="admin-badge">' + esc(targetText) + (cnt !== null ? ' · ' + cnt + ' устр.' : '') + '</span>'
        + '</div>'
        + '<time class="muted small">' + esc(fmtDateTime(item.createdAt)) + '</time>'
        + '</div>'
        + (item.title ? '<strong>' + esc(item.title) + '</strong>' : '')
        + '<p class="admin-news-text">' + esc(item.text) + '</p>'
        + '<div class="admin-news-actions"><button type="button" class="btn btn-danger-ghost btn-sm" data-news-del="' + esc(item.id) + '">Удалить</button></div>'
        + '</article>';
    }).join('');
  }
  function sendNews() {
    const status = $('newsStatus');
    const text = String(($('newsTextInput') && $('newsTextInput').value) || '').trim();
    const title = String(($('newsTitleInput') && $('newsTitleInput').value) || '').trim();
    const kindRaw = ($('newsKindSelect') && $('newsKindSelect').value) || 'news';
    const kind = ['news', 'message', 'important'].includes(kindRaw) ? kindRaw : 'news';
    const target = ($('newsTargetSelect') && $('newsTargetSelect').value) || 'all';
    if (!text) {
      if (status) status.textContent = 'Напишите текст сообщения.';
      if ($('newsTextInput') && typeof $('newsTextInput').focus === 'function') $('newsTextInput').focus();
      return;
    }
    if (!config().room || !mesh) {
      if (status) status.textContent = 'Сеть не настроена — отправлять некуда (нет room в admin-config.js).';
      return;
    }
    const item = {
      id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      title: title.slice(0, 120),
      text: text.slice(0, 1500),
      kind,
      target: target || 'all',
      createdAt: Date.now()
    };
    news = normalizeNewsList([item].concat(news));
    saveAdminNews();
    try { mesh.publishNews(news); } catch (e) {}
    if ($('newsTitleInput')) $('newsTitleInput').value = '';
    if ($('newsTextInput')) $('newsTextInput').value = '';
    renderNewsAdmin();
    const cnt = newsRecipientsCount(item.target, lastSummary);
    if (status) {
      status.textContent = connected
        ? 'Отправлено ✅ Получателей в сети: ' + cnt + '.'
        : 'Сохранено; отправится при появлении связи.';
    }
  }
  function clearNewsForm() {
    if ($('newsTitleInput')) $('newsTitleInput').value = '';
    if ($('newsTextInput')) $('newsTextInput').value = '';
    const status = $('newsStatus');
    if (status) status.textContent = '';
    if ($('newsTextInput') && typeof $('newsTextInput').focus === 'function') $('newsTextInput').focus();
  }
  function deleteNewsById(id) {
    const targetId = String(id || '');
    if (!targetId) return;
    news = news.filter((x) => x.id !== targetId);
    saveAdminNews();
    if (mesh) { try { mesh.publishNews(news); } catch (e) {} }
    renderNewsAdmin();
    const status = $('newsStatus');
    if (status) {
      status.textContent = mesh && connected
        ? 'Удалено у всех устройств ✅'
        : 'Удалено локально; удаление разошлём, как только появится связь.';
    }
  }

  function renderAll() {
    const lib = netLib();
    if (!lib) return;
    collectOpenDetails();
    const now = Date.now();
    const summary = lib.summarizePeers([...peers.values()], now);
    lastSummary = summary;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = String(v); };
    set('statTotal', summary.stats.total);
    set('statOnline', summary.stats.online);
    set('statGroups', summary.stats.groups);
    set('statSchedules', summary.stats.schedules);
    renderUsers(summary, now);
    renderGroups(summary, now);
    renderActivity(summary);
    renderGeoDevices(summary);
    renderGeoMap(summary, now);
    populateNewsTargets(summary);
    renderNewsAdmin();
    renderUpdateCard();
    loadLatestUpdateInfo(false);
  }

  // ---------------- Геозона ----------------
  function updateGeoForm() {
    const latEl = $('geoLat'), lonEl = $('geoLon'), radEl = $('geoRadius'), enEl = $('geoEnabled');
    if (latEl) latEl.value = geo.lat !== null && geo.lat !== undefined ? geo.lat : '';
    if (lonEl) lonEl.value = geo.lon !== null && geo.lon !== undefined ? geo.lon : '';
    if (radEl) radEl.value = geo.radius || 300;
    if (enEl) enEl.checked = geo.enabled !== false;
    const status = $('geoStatus');
    if (status) {
      status.textContent = geo.lat !== null && geo.lat !== undefined
        ? `Сейчас в сети: ${geo.enabled === false ? 'геозона выключена' : 'радиус ' + geo.radius + ' м'} · точка ${geo.lat}, ${geo.lon}` + (geo.updatedAt ? ` · обновлено ${fmtDateTime(geo.updatedAt)}` : '')
        : 'Координаты университета ещё не заданы — напоминания приходят без проверки места.';
    }
    const link = $('geoMapLink');
    if (link) {
      if (geo.lat !== null && geo.lat !== undefined && geo.lon !== null && geo.lon !== undefined) {
        link.href = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(geo.lat)}&mlon=${encodeURIComponent(geo.lon)}#map=17/${encodeURIComponent(geo.lat)}/${encodeURIComponent(geo.lon)}`;
        link.hidden = false;
      } else {
        link.hidden = true;
      }
    }
  }
  function saveGeoFromForm() {
    const lib = netLib();
    const status = $('geoStatus');
    const lat = parseFloat(String(($('geoLat') && $('geoLat').value) || '').replace(',', '.'));
    const lon = parseFloat(String(($('geoLon') && $('geoLon').value) || '').replace(',', '.'));
    const radius = parseInt(($('geoRadius') && $('geoRadius').value) || '300', 10);
    const enabled = $('geoEnabled') ? !!$('geoEnabled').checked : true;
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) { if (status) status.textContent = 'Укажите широту от -90 до 90 (например, 41.311081).'; return; }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) { if (status) status.textContent = 'Укажите долготу от -180 до 180 (например, 69.240562).'; return; }
    const next = { enabled, lat, lon, radius: Number.isFinite(radius) ? radius : 300, updatedAt: Date.now() };
    const g = lib ? lib.normalizeGeo(next) : next;
    saveGeo(Object.assign({}, g, { updatedAt: Date.now() }));
    if (mesh) {
      try { mesh.publishConfig({ geo: { enabled: g.enabled, lat: g.lat, lon: g.lon, radius: g.radius } }); } catch (e) {}
      if (status) status.textContent = connected ? 'Сохранено и разослано устройствам ✅' : 'Сохранено локально; сеть недоступна — разошлём, как только появится связь.';
    } else if (status) {
      status.textContent = 'Сохранено локально, но сеть не запущена (нет room в admin-config.js).';
    }
    updateGeoForm();
    renderAll();
  }
  function locateMe() {
    const status = $('geoStatus');
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      if (status) status.textContent = 'Геолокация не поддерживается этим браузером.';
      return;
    }
    if (status) status.textContent = 'Определяем местоположение…';
    navigator.geolocation.getCurrentPosition((pos) => {
      const c = pos.coords;
      if ($('geoLat')) $('geoLat').value = Number(c.latitude).toFixed(6);
      if ($('geoLon')) $('geoLon').value = Number(c.longitude).toFixed(6);
      if (status) status.textContent = `Моё местоположение: ${Number(c.latitude).toFixed(6)}, ${Number(c.longitude).toFixed(6)} (точность ~${Math.round(c.accuracy || 0)} м). Нажмите «Сохранить и разослать».`;
    }, (err) => {
      if (status) status.textContent = err && err.code === 1 ? 'Разрешите доступ к геолокации в браузере.' : 'Не удалось определить местоположение.';
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
  }

  // ---------------- События интерфейса ----------------
  function switchPanel(name) {
    document.querySelectorAll('.admin-panel').forEach((p) => { p.hidden = p.dataset.apanel !== name; });
    document.querySelectorAll('.admin-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.atab === name));
    window.scrollTo(0, 0);
    if (name === 'map') {
      renderGeoMap(lastSummary || { devices: [] }, Date.now());
      const sync = () => {
        try { if (leafletMap) leafletMap.invalidateSize(); } catch (e) {}
      };
      if (typeof window.setTimeout === 'function') window.setTimeout(sync, 60);
      else sync();
    }
  }
  function bind() {
    const loginBtn = $('adminLoginBtn');
    if (loginBtn) loginBtn.addEventListener('click', tryLogin);
    const pin = $('adminPinInput');
    if (pin) pin.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryLogin(); });
    document.querySelectorAll('.admin-tab').forEach((b) => b.addEventListener('click', () => switchPanel(b.dataset.atab)));
    const refresh = $('refreshBtn');
    if (refresh) refresh.addEventListener('click', () => { if (mesh) { try { mesh.ping(); } catch (e) {} } renderAll(); });
    const updateAllBtn = $('updateAllBtn');
    if (updateAllBtn) updateAllBtn.addEventListener('click', () => { sendUpdateAll(); });
    const updateCheckBtn = $('updateCheckBtn');
    if (updateCheckBtn) updateCheckBtn.addEventListener('click', () => {
      const status = $('updateAllStatus');
      if (status) status.textContent = 'Проверяем версию на сайте…';
      if (mesh) { try { mesh.ping(); } catch (e) {} }
      loadLatestUpdateInfo(true).then((info) => {
        if (!status) return;
        if (info && info.versionCode) {
          status.textContent = 'Последняя версия на сайте: ' + versionLabel(info) + ' (сборка ' + info.versionCode + '). Данные устройств обновлены.';
        } else {
          status.textContent = 'Не удалось загрузить apk/version.json с сайта. Проверьте интернет и попробуйте ещё раз.';
        }
      });
    });
    const openMapBtn = $('openMapBtn');
    if (openMapBtn) openMapBtn.addEventListener('click', () => switchPanel('map'));
    const mapAllBtn = $('mapAllBtn');
    if (mapAllBtn) mapAllBtn.addEventListener('click', () => {
      fitMapToDevices(true);
      renderGeoMap(lastSummary || { devices: [] }, Date.now());
    });
    const mapAlmalykBtn = $('mapAlmalykBtn');
    if (mapAlmalykBtn) mapAlmalykBtn.addEventListener('click', () => {
      centerMapOnAlmalyk(true);
      renderGeoMap(lastSummary || { devices: [] }, Date.now());
    });
    const mapList = $('mapDevicesList');
    if (mapList) mapList.addEventListener('click', (e) => {
      const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-map-focus]') : null;
      if (btn) focusMapDevice(btn.getAttribute('data-map-focus'));
    });
    const logoutBtn = $('logoutBtn');
    if (logoutBtn) logoutBtn.addEventListener('click', logout);
    const search = $('userSearch');
    if (search) search.addEventListener('input', () => { if (lastSummary) renderUsers(lastSummary, Date.now()); });
    document.addEventListener('toggle', (e) => {
      const d = e.target;
      if (!d || !d.dataset || !d.dataset.key || !d.classList || !d.classList.contains('admin-schedule')) return;
      if (d.open) openDetails.add(d.dataset.key); else openDetails.delete(d.dataset.key);
    }, true);
    const locate = $('geoLocateBtn');
    if (locate) locate.addEventListener('click', locateMe);
    const saveBtn = $('geoSaveBtn');
    if (saveBtn) saveBtn.addEventListener('click', saveGeoFromForm);
    const sendNewsBtn = $('newsSendBtn');
    if (sendNewsBtn) sendNewsBtn.addEventListener('click', sendNews);
    const clearNewsBtn = $('newsClearFormBtn');
    if (clearNewsBtn) clearNewsBtn.addEventListener('click', clearNewsForm);
    const targetSel = $('newsTargetSelect');
    if (targetSel) targetSel.addEventListener('change', () => updateNewsRecipients(lastSummary));
    const newsBox = $('newsAdminList');
    if (newsBox) newsBox.addEventListener('click', (e) => {
      const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-news-del]') : null;
      if (btn) deleteNewsById(btn.getAttribute('data-news-del'));
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { /* ничего */ } });
  }

  function init() {
    loadGeo();
    loadAdminNews();
    loadLastUpdateRequest();
    bind();
    updateGeoForm();
    let unlocked = false;
    try { unlocked = sessionStorage.getItem('pary.admin.ok') === '1'; } catch (e) {}
    if (unlocked) { unlock(); return; }
    const left = guardRemainingMs(loadGuard(), Date.now());
    if (left > 0) setLoginLockedUi(left);
  }

  // Экспорт для тестов/отладки
  window.ParyAdmin = {
    verifyPassword, verifyPin: verifyPassword, pbkdf2Hex, loadGuard, saveGuard, tryLogin, logout,
    guardRemainingMs, lockMsForFails, ADMIN_GUARD_KEY, ADMIN_MAX_FAILS, ADMIN_LOCK_BASE_MS, ADMIN_LOCK_MAX_MS,
    fmtAgo, fmtDistance, deviceLabel, fmtDateTime, plural,
    sendNews, deleteNewsById, newsRecipientsCount,
    sendUpdateAll, loadLatestUpdateInfo, updateStats, appVersionText, normalizeLatestUpdate,
    readGeoPoint, geoMapDevices, geoMapStats, renderGeoMap, fitMapToDevices, centerMapOnAlmalyk,
    focusMapDevice, ALMALYK_CENTER,
    get summary() { return lastSummary; },
    get news() { return news.slice(); },
    get updateInfo() { return updateInfo; },
    get lastUpdateRequest() { return lastUpdateRequest; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
