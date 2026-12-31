/* ============================================================
   Пары — расписание студента
   Чистый JS + localStorage + PWA, без сервера.
   ============================================================ */
(() => {
  'use strict';

  // QR-библиотека: включаем UTF-8, если доступно
  if (typeof qrcode === 'function' && qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
  }

  // Версия веб-части: попадает в снимок устройства (админка/сеть) и в настройки,
  // чтобы было видно, какая именно версия интерфейса загружена на устройстве.
  const WEB_BUILD = '2026-12-30.40';
  // Короткие публичные адреса (редирект на сайт): без длинных ссылок в шаринге и интерфейсе.
  const SHORT_SITE_URL = 'https://is.gd/pary25';
  const SHORT_APK_URL = 'https://is.gd/pary25apk';
  const STORAGE_KEY = 'pary.state.v1';
  const FIRED_KEY = 'pary.fired.v1';
  const DAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const DAY_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];

  // ---------------- Утилиты ----------------
  const $ = (id) => document.getElementById(id);
  // Кэш последней записанной разметки: повторные renderAll/таймеры не пересобирают
  // DOM (и не сбрасывают фокус/анимации), если данные не изменились.
  const htmlCache = new WeakMap();
  function setHtml(el, html) {
    if (!el) return false;
    const next = String(html);
    if (htmlCache.get(el) === next) return false;
    htmlCache.set(el, next);
    el.innerHTML = next;
    return true;
  }
  function setText(el, text) {
    if (!el) return false;
    const next = String(text);
    if (el.textContent === next) return false;
    el.textContent = next;
    return true;
  }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const pad2 = (n) => String(n).padStart(2, '0');
  const clampInt = (v, min, max, fallback) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const esc = (value) => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

  function toISODate(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  function parseISODate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  function addDays(date, days) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    d.setDate(d.getDate() + days);
    return d;
  }
  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function dayIndex(d) { return (d.getDay() + 6) % 7; } // 0 = Пн ... 6 = Вс
  function timeToMin(t) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''));
    if (!m) return null;
    const h = Number(m[1]), mm = Number(m[2]);
    if (h < 0 || h > 23 || mm < 0 || mm > 59) return null;
    return h * 60 + mm;
  }
  function fmtShortDate(iso) {
    const d = parseISODate(iso);
    return d ? d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' }).replace(/\.$/, '') : iso;
  }
  function plural(n, forms) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return forms[2];
    if (b > 1 && b < 5) return forms[1];
    if (b === 1) return forms[0];
    return forms[2];
  }
  function shortName(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length <= 1) return parts[0] || '';
    return parts[0] + ' ' + parts.slice(1).map((p) => p.charAt(0).toUpperCase() + '.').join(' ');
  }

  // ---------------- Состояние ----------------
  function defaultNotifications() {
    return {
      enabled: true,
      sound: true,
      morning: { enabled: true, time: '07:50', days: [0, 1, 2, 3, 4, 5] },
      after4: { enabled: true, days: [0, 1, 2, 3, 4, 5], fallbackEnabled: false, fallbackTime: '14:00' },
      beforeClass: { enabled: true, minutes: 10, days: [0, 1, 2, 3, 4, 5] },
      beforePresence: { enabled: false, minutes: 15, days: [0, 1, 2, 3, 4, 5] }
    };
  }
  function newSchedule(name) {
    return { id: uid(), name: name || 'Моё расписание', classes: [] };
  }
  function presetData() {
    const p = window.PARY_PRESET;
    return p && Array.isArray(p.classes) ? p : null;
  }
  function presetVersion() {
    const p = presetData();
    return p ? (Number(p.presetVersion) || 1) : 0;
  }
  const STARTER_MARK = 'empty-v1';
  function defaultState() {
    const s = newSchedule('Моё расписание');
    return {
      version: 1,
      preset: 0,
      starter: STARTER_MARK,
      activeScheduleId: s.id,
      schedules: [s],
      debts: [],
      teachers: [],
      profile: { name: '', group: '' },
      parity: 'even',
      uiScale: 100,
      notifications: defaultNotifications()
    };
  }
  // В старых версиях при первом запуске подставлялось расписание группы 1-25.
  // Теперь приложение стартует с пустым расписанием: один раз очищаем старые
  // расписания и преподавателей из пресета, сохраняя долги и настройки.
  function migrateLegacyStarter(stateObj) {
    const preset = presetData();
    const presetTeachers = new Set(
      (preset && Array.isArray(preset.teachers) ? preset.teachers : [])
        .map((t) => norm(typeof t === 'string' ? t : (t && t.name)))
        .filter(Boolean)
    );
    const demoTeachers = new Set([
      'Иванов Иван Иванович', 'Петрова Анна Сергеевна', 'Сидоров Павел Олегович',
      'Смирнова Елена Викторовна', 'Орлов Дмитрий Сергеевич'
    ].map(norm));
    const empty = newSchedule('Моё расписание');
    stateObj.schedules = [empty];
    stateObj.activeScheduleId = empty.id;
    stateObj.preset = 0;
    stateObj.starter = STARTER_MARK;
    stateObj.teachers = (stateObj.teachers || []).filter((t) => {
      const key = norm(t.name);
      if (demoTeachers.has(key)) return false;
      return !(presetTeachers.has(key) && !t.phone && !t.note && (!t.presence || t.presence.length === 0));
    });
    return stateObj;
  }
  function normalizeClass(c) {
    return {
      id: c && c.id ? String(c.id) : uid(),
      subject: String(c && c.subject || '').trim() || 'Без названия',
      day: clampInt(c && c.day, 0, 6, 0),
      start: /^\d{2}:\d{2}$/.test(c && c.start) ? c.start : '09:00',
      end: /^\d{2}:\d{2}$/.test(c && c.end) ? c.end : '10:30',
      room: String(c && c.room || '').trim(),
      teacher: String(c && c.teacher || '').trim(),
      parity: ['all', 'even', 'odd'].includes(c && c.parity) ? c.parity : 'all'
    };
  }
  function normalizePresence(p) {
    return {
      id: p && p.id ? String(p.id) : uid(),
      date: String(p && p.date || ''),
      start: /^\d{2}:\d{2}$/.test(p && p.start) ? p.start : '',
      end: /^\d{2}:\d{2}$/.test(p && p.end) ? p.end : ''
    };
  }
  function normalizeTeacher(t) {
    return {
      id: t && t.id ? String(t.id) : uid(),
      name: String(t && t.name || '').trim(),
      room: String(t && t.room || '').trim(),
      phone: String(t && t.phone || '').trim(),
      note: String(t && t.note || '').trim(),
      presence: Array.isArray(t && t.presence) ? t.presence.map(normalizePresence).filter((p) => p.date) : []
    };
  }
  function normalizeDebt(d) {
    return {
      id: d && d.id ? String(d.id) : uid(),
      subject: String(d && d.subject || '').trim() || 'Без названия',
      teacher: String(d && d.teacher || '').trim(),
      what: String(d && d.what || '').trim(),
      deadline: String(d && d.deadline || ''),
      note: String(d && d.note || '').trim(),
      status: d && d.status === 'done' ? 'done' : 'open'
    };
  }
  function normalizeState(raw) {
    const base = defaultState();
    if (!raw || typeof raw !== 'object') return base;
    const st = {
      version: 1,
      preset: Number(raw.preset) || 0,
      starter: raw.starter === STARTER_MARK ? STARTER_MARK : '',
      activeScheduleId: raw.activeScheduleId || null,
      schedules: Array.isArray(raw.schedules) && raw.schedules.length
        ? raw.schedules.map((s) => ({
            id: s && s.id ? String(s.id) : uid(),
            name: String(s && s.name || '').trim() || 'Расписание',
            classes: Array.isArray(s && s.classes) ? s.classes.map(normalizeClass) : []
          }))
        : base.schedules,
      debts: Array.isArray(raw.debts) ? raw.debts.map(normalizeDebt) : [],
      teachers: Array.isArray(raw.teachers) ? raw.teachers.map(normalizeTeacher).filter((t) => t.name) : [],
      profile: {
        name: String(raw.profile && raw.profile.name || '').trim().slice(0, 60),
        group: String(raw.profile && raw.profile.group || '').trim().slice(0, 60)
      },
      parity: raw.parity === 'odd' ? 'odd' : 'even',
      uiScale: clampInt(raw.uiScale, 80, 130, 100),
      notifications: defaultNotifications()
    };
    if (!st.schedules.some((s) => s.id === st.activeScheduleId)) {
      st.activeScheduleId = st.schedules[0].id;
    }
    const rn = raw.notifications && typeof raw.notifications === 'object' ? raw.notifications : {};
    const defN = defaultNotifications();
    const mergeDays = (days, fallback) => Array.isArray(days)
      ? [...new Set(days.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b)
      : fallback;
    st.notifications.enabled = rn.enabled !== false;
    st.notifications.sound = rn.sound !== false;
    st.notifications.morning = {
      enabled: !rn.morning || rn.morning.enabled !== false,
      time: rn.morning && /^\d{2}:\d{2}$/.test(rn.morning.time) ? rn.morning.time : defN.morning.time,
      days: mergeDays(rn.morning && rn.morning.days, defN.morning.days)
    };
    st.notifications.after4 = {
      enabled: !rn.after4 || rn.after4.enabled !== false,
      days: mergeDays(rn.after4 && rn.after4.days, defN.after4.days),
      fallbackEnabled: !!(rn.after4 && rn.after4.fallbackEnabled),
      fallbackTime: rn.after4 && /^\d{2}:\d{2}$/.test(rn.after4.fallbackTime) ? rn.after4.fallbackTime : defN.after4.fallbackTime
    };
    st.notifications.beforeClass = {
      enabled: !rn.beforeClass || rn.beforeClass.enabled !== false,
      minutes: clampInt(rn.beforeClass && rn.beforeClass.minutes, 1, 180, defN.beforeClass.minutes),
      days: mergeDays(rn.beforeClass && rn.beforeClass.days, defN.beforeClass.days)
    };
    st.notifications.beforePresence = {
      enabled: !!(rn.beforePresence && rn.beforePresence.enabled),
      minutes: clampInt(rn.beforePresence && rn.beforePresence.minutes, 1, 180, defN.beforePresence.minutes),
      days: mergeDays(rn.beforePresence && rn.beforePresence.days, defN.beforePresence.days)
    };
    return st;
  }

  let state;
  let storageOk = true;
  try {
    const rawStr = localStorage.getItem(STORAGE_KEY);
    const raw = rawStr ? JSON.parse(rawStr) : null;
    state = normalizeState(raw);
    if (raw && raw.starter !== STARTER_MARK) {
      migrateLegacyStarter(state);
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    }
  } catch (e) {
    storageOk = false;
    state = defaultState();
  }

  // Миграция пресета v2 → v3: пара «(лаб)» во вторник 13:00 существует
  // только в нечётную неделю. Правим только её, ручные изменения не трогаем.
  if (state && state.preset > 0 && state.preset < presetVersion()) {
    let migrated = false;
    for (const s of state.schedules || []) {
      for (const c of s.classes || []) {
        if (c.day === 1 && c.start === '13:00' && c.parity === 'all' && /\(лаб\)/i.test(c.subject)) {
          c.parity = 'odd';
          migrated = true;
        }
      }
    }
    state.preset = presetVersion();
    if (migrated) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      storageOk = true;
    } catch (e) {
      if (storageOk) {
        storageOk = false;
        showToast('Не удалось сохранить данные в браузере');
      }
    }
    scheduleNativeSync();
    scheduleNetPublish();
  }

  function activeSchedule() {
    return state.schedules.find((s) => s.id === state.activeScheduleId) || state.schedules[0];
  }

  // ---------------- Сеть устройств, геозона и журнал действий ----------------
  // Отдельного сервера нет: каждое устройство само публикует свой снимок
  // (профиль, расписание, последние действия, геозону) в общую комнату,
  // а админ-панель собирает снимки всех устройств.
  const GEO_KEY = 'pary.geo.v1';
  const POS_KEY = 'pary.lastpos.v1';
  const SHARE_KEY = 'pary.geo.share.v1';
  const EVENTS_KEY = 'pary.events.v1';
  const DEVICE_KEY = 'pary.device.v1';
  const ARRIVAL_KEY = 'pary.arrival.v1';
  const NEWS_KEY = 'pary.news.v1';
  const MAP_CIRCLE_KEY = 'pary.map.circle.v1';
  const MAP_JOINED_KEY = 'pary.map.joined.v1'; // старые круги v35–v37: только для очистки
  const FRIEND_ID_KEY = 'pary.friend.identity.v1';
  const FRIENDS_KEY = 'pary.friends.v1';
  const MAP_CIRCLE_RE = /^[A-Za-z0-9_-]{6,64}$/;
  const FRIEND_FP_RE = /^[A-Za-z0-9_-]{6,32}$/;
  const MAX_EVENTS = 40;
  const GEO_FRESH_MS = 10 * 60 * 1000;
  const ARRIVAL_COOLDOWN_MS = 20 * 60 * 1000;
  const ARRIVAL_EXIT_MARGIN_M = 50;

  // Друзья: у каждого устройства свой личный круг-приглашение (случайный id).
  // Ссылка #map=<circle>.<fp> открывает раздел «Карта» и отправляет заявку в
  // друзья; координаты видят только взаимные друзья (после подтверждения).
  function sanitizeMapCircle(value) {
    const v = String(value || '').trim();
    return MAP_CIRCLE_RE.test(v) ? v : '';
  }
  function sanitizeFriendFp(value) {
    const v = String(value || '').trim();
    return FRIEND_FP_RE.test(v) ? v : '';
  }
  function splitFriendInviteValue(raw) {
    const v = String(raw == null ? '' : raw).trim();
    if (!v) return { circle: '', fp: '' };
    const dot = v.indexOf('.');
    if (dot < 0) return { circle: sanitizeMapCircle(v), fp: '' };
    const circle = sanitizeMapCircle(v.slice(0, dot));
    const fp = sanitizeFriendFp(v.slice(dot + 1));
    if (!circle || !fp) return { circle: '', fp: '' };
    return { circle, fp };
  }
  function randomMapCircleId() {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = 'c';
    try {
      const arr = new Uint8Array(20);
      (window.crypto || window.msCrypto).getRandomValues(arr);
      for (let i = 0; i < arr.length; i++) out += chars[arr[i] % chars.length];
    } catch (e) {
      for (let i = 0; i < 20; i++) out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }
  let personalMapCircleMem = '';
  function personalMapCircle() {
    try {
      let c = sanitizeMapCircle(localStorage.getItem(MAP_CIRCLE_KEY));
      if (!c) {
        c = personalMapCircleMem || randomMapCircleId();
        localStorage.setItem(MAP_CIRCLE_KEY, c);
      } else {
        personalMapCircleMem = c;
      }
      return c;
    } catch (e) {
      if (!personalMapCircleMem) personalMapCircleMem = randomMapCircleId();
      return personalMapCircleMem;
    }
  }
  function readMapRawFromQuery(query) {
    if (!query) return null;
    let found = null;
    String(query).split('&').forEach((pair) => {
      if (!pair) return;
      const idx = pair.indexOf('=');
      const rawKey = idx >= 0 ? pair.slice(0, idx) : pair;
      const rawVal = idx >= 0 ? pair.slice(idx + 1) : '';
      try {
        if (decodeURIComponent(rawKey.replace(/\+/g, ' ')) === 'map') {
          found = decodeURIComponent(rawVal.replace(/\+/g, ' '));
        }
      } catch (e) {}
    });
    return found;
  }
  function readMapParamFromUrl() {
    const href = (typeof location !== 'undefined' && location && location.href) ? String(location.href) : '';
    return readMapRawFromQuery(href.split('#')[0].split('?')[1] || '');
  }
  function readMapRawFromHash(h) {
    h = String(h || '');
    if (h === '#map' || h === '#map?' || h === '#map&') return null;
    if (h.startsWith('#map=')) {
      const raw = h.slice(5);
      try { return decodeURIComponent(raw.replace(/\+/g, ' ')); } catch (e) { return raw; }
    }
    if (h.startsWith('#map?') || h.startsWith('#map&')) {
      let found = null;
      h.slice(5).split('&').forEach((pair) => {
        const idx = pair.indexOf('=');
        if (idx < 0) return;
        try {
          const key = decodeURIComponent(pair.slice(0, idx).replace(/\+/g, ' '));
          if (key === 'map' || key === 'room') found = decodeURIComponent(pair.slice(idx + 1).replace(/\+/g, ' '));
        } catch (e) {}
      });
      return found;
    }
    return null;
  }
  function readMapHashCircle() {
    let h = '';
    try { h = String((typeof location !== 'undefined' && location && location.hash) || ''); } catch (e) { return null; }
    return readMapRawFromHash(h);
  }
  // Принимает полную ссылку (короткую или длинную), хэш #map=... или код circle.fp.
  function parseFriendLinkInput(raw) {
    let v = String(raw == null ? '' : raw).trim();
    if (!v) return { circle: '', fp: '' };
    const hi = v.indexOf('#');
    if (hi >= 0) {
      const rawHash = readMapRawFromHash(v.slice(hi));
      if (rawHash !== null) v = rawHash;
      else if (v.slice(hi).startsWith('#map')) return { circle: '', fp: '' };
    } else if (v.indexOf('?') >= 0) {
      const rawQuery = readMapRawFromQuery(v.split('?')[1].split('#')[0]);
      if (rawQuery !== null) v = rawQuery;
    }
    v = v.trim();
    if (v.indexOf('%') >= 0) {
      try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) {}
    }
    return splitFriendInviteValue(v);
  }
  const mapHashCircle = readMapHashCircle();
  const mapUrlParam = readMapParamFromUrl();
  const mapHashInvite = splitFriendInviteValue(mapHashCircle !== null ? mapHashCircle : '');
  let mapInviteCircle = mapHashInvite.circle;
  let mapInviteFp = mapHashInvite.fp;
  function mapOpenFromUrl() {
    if (mapUrlParam !== null) return true;
    try {
      const h = String(location.hash || '');
      return h === '#map' || h.startsWith('#map=') || h.startsWith('#map?') || h.startsWith('#map&');
    } catch (e) { return false; }
  }

  function netConfig() {
    const c = window.PARY_NET_CONFIG;
    return c && typeof c === 'object' ? c : null;
  }
  function netRoom() {
    const c = netConfig();
    return c ? String(c.room || '').trim() : '';
  }
  function getDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_KEY);
      if (!id || !/^[a-z0-9_-]{4,40}$/i.test(id)) {
        id = 'd' + Math.random().toString(36).slice(2, 12);
        localStorage.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch (e) { return 'dlocal'; }
  }
  function loadEvents() {
    try {
      const arr = JSON.parse(localStorage.getItem(EVENTS_KEY) || '[]');
      return Array.isArray(arr) ? arr.filter((e) => e && typeof e === 'object').slice(-MAX_EVENTS) : [];
    } catch (e) { return []; }
  }
  function logEvent(type, text) {
    const ev = { t: Date.now(), type: String(type || '').slice(0, 24), text: String(text || '').slice(0, 160) };
    try {
      const arr = loadEvents();
      arr.push(ev);
      localStorage.setItem(EVENTS_KEY, JSON.stringify(arr.slice(-MAX_EVENTS)));
    } catch (e) {}
    scheduleNetPublish();
  }

  function normalizeGeoConfig(g) {
    const src = g && typeof g === 'object' ? g : {};
    const rawLat = src.lat, rawLon = src.lon;
    const lat = Number(rawLat), lon = Number(rawLon);
    const has = rawLat !== null && rawLat !== undefined && rawLat !== ''
      && rawLon !== null && rawLon !== undefined && rawLon !== ''
      && Number.isFinite(lat) && Number.isFinite(lon)
      && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
    const radius = Number.isFinite(Number(src.radius)) ? Math.min(5000, Math.max(50, Math.round(Number(src.radius)))) : 300;
    return {
      enabled: src.enabled !== false,
      lat: has ? Math.round(lat * 1e6) / 1e6 : null,
      lon: has ? Math.round(lon * 1e6) / 1e6 : null,
      radius,
      updatedAt: Number(src.updatedAt) || 0
    };
  }
  let geoConfig = normalizeGeoConfig((netConfig() && netConfig().geo) || {});
  try {
    const savedGeo = JSON.parse(localStorage.getItem(GEO_KEY) || 'null');
    if (savedGeo && typeof savedGeo === 'object') {
      const sg = normalizeGeoConfig(savedGeo);
      if (sg.lat !== null && (geoConfig.lat === null || sg.updatedAt >= geoConfig.updatedAt)) geoConfig = sg;
    }
  } catch (e) {}
  let lastPos = null;
  try {
    const lp = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
    if (lp && Number.isFinite(Number(lp.lat)) && Number.isFinite(Number(lp.lon))) {
      lastPos = { lat: Number(lp.lat), lon: Number(lp.lon), at: Number(lp.at) || 0, acc: Number(lp.acc) || 0 };
    }
  } catch (e) {}

  function saveGeoConfig(g) {
    geoConfig = normalizeGeoConfig(g);
    try { localStorage.setItem(GEO_KEY, JSON.stringify(geoConfig)); } catch (e) {}
  }
  function geoConfigured() {
    return !!(geoConfig.enabled && geoConfig.lat !== null && geoConfig.lon !== null);
  }
  function geoDistanceMeters(lat1, lon1, lat2, lon2) {
    const a = [lat1, lon1, lat2, lon2].map(Number);
    if (!a.every(Number.isFinite)) return null;
    const R = 6371000;
    const toRad = (x) => x * Math.PI / 180;
    const dLat = toRad(a[2] - a[0]);
    const dLon = toRad(a[3] - a[1]);
    const s1 = Math.sin(dLat / 2), s2 = Math.sin(dLon / 2);
    const h = s1 * s1 + Math.cos(toRad(a[0])) * Math.cos(toRad(a[2])) * s2 * s2;
    return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
  }
  function geoDistance() {
    if (!geoConfigured() || !lastPos) return null;
    return geoDistanceMeters(lastPos.lat, lastPos.lon, geoConfig.lat, geoConfig.lon);
  }
  function geoPositionFresh() {
    return !!(lastPos && Date.now() - lastPos.at < GEO_FRESH_MS);
  }
  function geoAllowsReminder() {
    if (!geoConfigured()) return true;
    const d = geoDistance();
    return !!(geoPositionFresh() && d !== null && d <= geoConfig.radius);
  }
  function applyGeoConfigFromNet(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    const incoming = normalizeGeoConfig(cfg.geo || cfg);
    incoming.updatedAt = Number(cfg.updatedAt) || incoming.updatedAt || 0;
    if (incoming.updatedAt && incoming.updatedAt < geoConfig.updatedAt) return;
    if (incoming.lat === null && geoConfig.lat !== null && !incoming.updatedAt) return;
    saveGeoConfig(incoming);
    updateGeoUI();
    maybeRefreshGeo();
    handleGeoArrival();
    syncNativeReminders(true);
    scheduleNetPublish();
  }

  // ---------------- Уведомление о прибытии к университету ----------------
  // Срабатывает при входе в радиус геозоны (переход «снаружи → внутри»).
  // Повторное прибытие — не чаще раза в 20 минут; небольшой запас на выход
  // (радиус + 50 м) защищает от колебаний GPS у границы.
  function loadArrivalState() {
    try {
      const o = JSON.parse(localStorage.getItem(ARRIVAL_KEY) || 'null');
      if (o && typeof o === 'object') {
        return { inside: o.inside === true, at: Number(o.at) || 0, lastArrivalAt: Number(o.lastArrivalAt) || 0 };
      }
    } catch (e) {}
    return { inside: false, at: 0, lastArrivalAt: 0 };
  }
  function saveArrivalState(st) {
    try { localStorage.setItem(ARRIVAL_KEY, JSON.stringify(st)); } catch (e) {}
  }
  function buildArrivalText(d) {
    const parts = ['Вы рядом с университетом (' + d + ' м).'];
    const classes = classesTodaySorted();
    if (classes.length) {
      const first = classes[0];
      parts.push('Сегодня ' + classes.length + ' ' + plural(classes.length, ['пара', 'пары', 'пар'])
        + ': первая в ' + first.start + ' — ' + first.subject + (first.room ? ', каб. ' + first.room : '') + '.');
    } else {
      parts.push('Сегодня пар нет.');
    }
    return parts.join(' ');
  }
  function handleGeoArrival() {
    if (!geoConfigured() || !lastPos || !geoPositionFresh()) return;
    if (!state.notifications || !state.notifications.enabled) return;
    const d = geoDistance();
    if (d === null) return;
    const inside = d <= geoConfig.radius;
    const outsideEnough = d > geoConfig.radius + ARRIVAL_EXIT_MARGIN_M;
    const st = loadArrivalState();
    const now = Date.now();
    if (inside) {
      if (!st.inside) {
        const cooldownOk = !st.lastArrivalAt || now - st.lastArrivalAt >= ARRIVAL_COOLDOWN_MS;
        if (cooldownOk) {
          st.lastArrivalAt = now;
          logEvent('geo_arrival', 'Прибыл к университету (' + d + ' м)');
          deliverNotification('Вы прибыли к университету 🎓', buildArrivalText(d), 'pary-arrival');
        }
        st.inside = true;
        st.at = now;
        saveArrivalState(st);
      }
    } else if (outsideEnough && st.inside) {
      st.inside = false;
      st.at = now;
      saveArrivalState(st);
    }
  }

  let geoBusy = false;
  let geoLastRefresh = 0;
  let geoPermState = 'unknown';
  let geoLastError = null;
  let geoLastTryAt = 0;
  let geoManualPending = false;
  let geoNativeTimer = null;
  // Точка получена в этой сессии (карточка «Геолокация» в разделе «Карта»).
  let geoSessionFix = false;

  function geoShareEnabled() {
    try { return localStorage.getItem(SHARE_KEY) !== '0'; } catch (e) { return true; }
  }
  let geoShare = geoShareEnabled();
  function setGeoShare(on) {
    geoShare = !!on;
    try { localStorage.setItem(SHARE_KEY, geoShare ? '1' : '0'); } catch (e) {}
    const mc = $('mapShareToggle');
    if (mc) mc.checked = geoShare;
    updateGeoUI();
    scheduleFriendsMapRender();
    scheduleNetPublish();
    // Снимок круга обновляем сразу: выключение показа должно убрать координаты без задержки.
    publishMapSnapshot();
  }
  // Разрешение на геолокацию: в APK спрашиваем у Android (getStatus), в браузере — у Permissions API.
  function geoNativeGranted() {
    if (!window.ParyNative || typeof window.ParyNative.getStatus !== 'function') return null;
    const st = geoNativeStatus();
    if (st && st.location !== undefined) return st.location === true;
    return null;
  }
  function geoEffectiveState() {
    const n = geoNativeGranted();
    if (n !== null) return n ? 'granted' : (geoPermState === 'denied' ? 'denied' : 'prompt');
    return geoPermState;
  }
  function geoTrackingAllowed() {
    const n = geoNativeGranted();
    if (n !== null) return n;
    // В браузере точку запрашиваем автоматически только при уже выданном
    // разрешении; без него запрос идёт лишь по кнопке в карточке «Геолокация».
    return geoPermState === 'granted';
  }
  function geoErrorCode(err) {
    if (!err) return 'unavailable';
    if (typeof err === 'string') return err;
    if (err.code === 1) return 'permission';
    if (err.code === 2) return 'unavailable';
    if (err.code === 3) return 'timeout';
    return 'unavailable';
  }
  function geoErrorText(code) {
    if (code === 'permission') return 'нет разрешения на геолокацию';
    if (code === 'timeout') return 'истекло время ожидания';
    if (code === 'unavailable') return 'геолокация недоступна';
    return 'не удалось определить местоположение';
  }
  function geoUiNativeStatus() {
    if (!window.ParyNative || typeof window.ParyNative.getStatus !== 'function') return null;
    const st = geoNativeStatus();
    return st && st.location !== undefined ? st : null;
  }
  function setGeoError(text, bad) {
    const el = $('geoAskError');
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; el.className = 'geo-gate-status'; return; }
    el.hidden = false;
    el.textContent = text;
    el.className = 'geo-gate-status' + (bad ? ' bad' : '');
  }
  function updateGeoUI() {
    const statusEl = $('geoStatusText');
    const infoEl = $('geoInfoText');
    const btn = $('geoAllowBtn');
    const hintEl = $('geoAskHint');
    const stepsEl = $('geoAskSteps');
    const retryBtn = $('geoAskRetryBtn');
    const settingsBtn = $('geoAskSettingsBtn');
    if (!statusEl || !infoEl) return;
    const hasGeo = typeof navigator !== 'undefined' && !!navigator.geolocation;
    const nativeBridge = !!(window.ParyNative && typeof window.ParyNative.requestLocation === 'function');
    const supported = hasGeo || nativeBridge;
    const state = geoEffectiveState();
    const setup = geoSetupStatus();
    const kind = setup && setup.kind ? setup.kind : 'web-permission';
    const nativeStatus = geoUiNativeStatus();
    const nativeGeo = !!nativeStatus;
    const play = nativeGeo && nativeStatus.play === true;
    const samsung = nativeGeo && !play && isSamsungStatus(nativeStatus);
    let permText = 'не запрашивалась';
    if (state === 'granted') permText = 'разрешена ✅';
    else if (state === 'denied') permText = 'запрещена ❌';
    else if (state === 'prompt') permText = 'не разрешена';
    if (!supported) permText = 'не поддерживается';
    const zoneText = play ? '' : (geoConfigured()
      ? ` Радиус: ${geoConfig.radius} м.`
      : ' Координаты университета не заданы.');
    statusEl.textContent = `Геолокация: ${permText}.${zoneText}`;
    const shareNote = geoShare ? ' Точка на карте.' : ' Передача точки выключена.';
    if (lastPos) {
      const d = geoDistance();
      const distText = d === null ? '' : `Вы примерно в ${d >= 1000 ? (d / 1000).toFixed(1).replace('.', ',') + ' км' : d + ' м'} от университета — `;
      const inside = d !== null && d <= geoConfig.radius;
      const ageMin = Math.max(0, Math.round((Date.now() - lastPos.at) / 60000));
      const placeText = !play && geoConfigured()
        ? (inside ? 'напоминания разрешены. ' : 'напоминания — в радиусе. ')
        : '';
      infoEl.textContent = `${distText}${placeText}Точка ${ageMin ? ageMin + ' мин назад' : 'только что'}.${shareNote}`;
    } else if (geoLastError && state !== 'denied') {
      infoEl.textContent = `Местоположение не определено (${geoLastError.text}). Включите геолокацию и нажмите «Проверить, где я».`;
    } else {
      infoEl.textContent = play
        ? 'Геолокация нужна для карты друзей.'
        : 'Геолокация нужна для напоминаний рядом с университетом и карты.';
    }

    if (stepsEl) stepsEl.hidden = !samsung;
    if (samsung) updateSamsungGeoSteps(nativeStatus);

    if (hintEl) {
      let hint = '';
      if (samsung) {
        hint = '';
      } else if (nativeGeo) {
        if (play) {
          if (kind === 'native-location') hint = 'Выберите «При использовании» — координаты нужны для карты друзей.';
          else if (kind === 'native-gps-off') hint = 'Включите геолокацию в настройках телефона и вернитесь в приложение.';
        } else if (kind === 'native-location') hint = 'Выберите «При использовании», затем «Разрешить всегда» — уведомление о прибытии будет работать, даже когда приложение закрыто.';
        else if (kind === 'native-background') hint = 'В настройках разрешений выберите «Разрешить всегда».';
        else if (kind === 'native-gps-off') hint = 'Включите геолокацию в настройках телефона и вернитесь в приложение.';
      } else if (kind === 'web-unsupported') {
        hint = 'Геолокация не поддерживается.';
      } else if (!(kind === 'ok' && geoSessionFix)) {
        hint = 'Нажмите «Разрешить» в запросе браузера. Для фоновых напоминаний рядом с университетом установите APK.';
      }
      hintEl.textContent = hint;
      hintEl.hidden = !hint;
    }

    let primaryLabel = '';
    if (btn) {
      if (!samsung && supported && setup.required) {
        primaryLabel = ({
          'native-location': '📍 Разрешить геолокацию',
          'native-background': '📍 Разрешить «Всегда»',
          'native-gps-off': '⚙️ Включить геолокацию',
          'web-permission': '📍 Разрешить геолокацию',
          'web-checking': '🔄 Проверить геолокацию',
          'web-position-error': '🔄 Проверить снова',
          'web-denied': '🔄 Проверить снова'
        })[kind] || '';
      }
      btn.hidden = !primaryLabel;
      if (primaryLabel) btn.textContent = primaryLabel;
    }
    if (retryBtn) {
      retryBtn.hidden = !samsung;
      retryBtn.textContent = '🔄 Проверить';
    }
    if (settingsBtn) {
      settingsBtn.hidden = !nativeGeo || samsung;
      settingsBtn.textContent = (window.ParyNative && typeof window.ParyNative.openLocationSettings === 'function')
        ? '⚙️ Настройки геолокации'
        : '⚙️ Настройки приложения';
    }
    const checkBtn = $('geoCheckBtn');
    if (checkBtn) checkBtn.hidden = samsung || !supported || !!primaryLabel;

    if (kind === 'web-denied') {
      setGeoError('Доступ к геолокации запрещён. Разрешите геолокацию в настройках браузера и нажмите «Проверить снова».', true);
    } else if (kind === 'web-position-error') {
      const errText = geoLastError && geoLastError.text ? geoLastError.text : 'геолокация недоступна';
      setGeoError('Разрешение есть, но координаты не определяются (' + errText + '). Включите геолокацию (GPS) в настройках устройства и нажмите «Проверить снова».', true);
    } else if (kind === 'web-checking') {
      setGeoError('Определяем местоположение…', false);
    } else if (kind === 'web-unsupported') {
      setGeoError('Геолокация не поддерживается.', true);
    } else {
      setGeoError('', false);
    }
  }
  function refreshGeoPermission() {
    try {
      if (typeof navigator === 'undefined' || !navigator.permissions || !navigator.permissions.query) return;
      navigator.permissions.query({ name: 'geolocation' }).then((res) => {
        geoPermState = res && res.state ? res.state : 'unknown';
        updateGeoUI();
        maybeRefreshGeo();
        if (res && typeof res.addEventListener === 'function') {
          res.addEventListener('change', () => { geoPermState = res.state; updateGeoUI(); maybeRefreshGeo(); });
        }
      }).catch(() => {});
    } catch (e) {}
  }
  function maybeRefreshGeo() {
    if (!geoTrackingAllowed()) return;
    refreshGeoPosition(false);
  }
  function applyGeoPosition(lat, lon, acc, at, manual) {
    const la = Number(lat), lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180
      || (Math.abs(la) < 1e-9 && Math.abs(lo) < 1e-9)) {
      return false;
    }
    geoBusy = false;
    geoLastError = null;
    const wasManual = manual === true || geoManualPending;
    geoManualPending = false;
    lastPos = { lat: la, lon: lo, at: Number(at) || Date.now(), acc: Math.round(Number(acc) || 0) };
    geoPermState = 'granted';
    geoSessionFix = true;
    try { localStorage.setItem(POS_KEY, JSON.stringify(lastPos)); } catch (e) {}
    handleGeoArrival();
    updateGeoUI();
    scheduleFriendsMapRender();
    scheduleNetPublish();
    if (wasManual) {
      const d = geoDistance();
      const inside = d !== null && d <= geoConfig.radius;
      if (geoConfigured() && d !== null) {
        logEvent('geo_check', `Проверил геолокацию: ${d} м от университета (${inside ? 'рядом' : 'далеко'})`);
        showToast(inside ? `Вы рядом с университетом (${d} м)` : `До университета ${d} м`);
      } else {
        showToast('Местоположение определено');
      }
    }
    return true;
  }
  function applyGeoError(err, manual) {
    geoBusy = false;
    const code = geoErrorCode(err);
    geoLastError = { code, text: geoErrorText(code), at: Date.now() };
    const wasManual = manual === true || geoManualPending;
    geoManualPending = false;
    if (code === 'permission' && geoNativeGranted() !== true) geoPermState = 'denied';
    updateGeoUI();
    scheduleFriendsMapRender();
    scheduleNetPublish();
    if (wasManual) showToast(code === 'permission' ? 'Разрешите доступ к геолокации в настройках' : 'Не удалось определить местоположение');
  }
  function refreshGeoPosition(manual) {
    if (geoBusy) return;
    const now = Date.now();
    if (!manual && now - geoLastRefresh < 60000) return;
    // В APK координаты берём через нативный мост (LocationManager): он работает,
    // даже если WebView не отдаёт геолокацию (например, без сервисов Google).
    const nativeLoc = !!(window.ParyNative && typeof window.ParyNative.requestLocation === 'function');
    const geo = typeof navigator !== 'undefined' ? navigator.geolocation : null;
    if (!nativeLoc && !geo) {
      if (manual) showToast('Геолокация не поддерживается');
      updateGeoUI();
      return;
    }
    geoLastRefresh = now;
    geoLastTryAt = now;
    geoManualPending = !!manual;
    geoBusy = true;
    if (nativeLoc) {
      try {
        window.ParyNative.requestLocation();
      } catch (e) { applyGeoError('unavailable', manual); return; }
      if (geoNativeTimer) clearTimeout(geoNativeTimer);
      geoNativeTimer = setTimeout(() => {
        geoNativeTimer = null;
        if (geoBusy) applyGeoError('timeout', manual);
      }, 25000);
      return;
    }
    try {
      geo.getCurrentPosition((pos) => {
        const c = pos && pos.coords;
        if (!c || !applyGeoPosition(c.latitude, c.longitude, c.accuracy, Date.now(), manual)) {
          applyGeoError('unavailable', manual);
        }
      }, (err) => {
        applyGeoError(err || 'unavailable', manual);
      }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
    } catch (e) { applyGeoError('unavailable', manual); }
  }
  function setupGeo() {
    refreshGeoPermission();
    const mapShareToggle = $('mapShareToggle');
    if (mapShareToggle) {
      mapShareToggle.checked = geoShare;
      mapShareToggle.addEventListener('change', () => {
        setGeoShare(!!mapShareToggle.checked);
        if (geoShare) maybeRefreshGeo();
      });
    }
    updateGeoUI();
    const allow = $('geoAllowBtn');
    if (allow) allow.addEventListener('click', () => {
      const status = geoSetupStatus();
      if (status.kind === 'native-location' || status.kind === 'native-background') {
        if (window.ParyNative && typeof window.ParyNative.requestLocationPermission === 'function') {
          try { window.ParyNative.requestLocationPermission(); } catch (e) {}
          return;
        }
        geoLastRefresh = 0;
        refreshGeoPosition(true);
        return;
      }
      if (status.kind === 'native-gps-off') { openGeoSystemSettings(); return; }
      if (status.kind === 'web-unsupported') return;
      // В браузере вызов geolocation из клика открывает системный запрос доступа,
      // а после разрешения сразу определяем точку.
      refreshGeoPermission();
      geoLastRefresh = 0;
      refreshGeoPosition(true);
    });
    const askRetry = $('geoAskRetryBtn');
    if (askRetry) askRetry.addEventListener('click', retryGeoGate);
    const askSettings = $('geoAskSettingsBtn');
    if (askSettings) askSettings.addEventListener('click', openGeoSystemSettings);
    // Мастер Samsung: кнопки ведут прямо в нужные системные экраны.
    const geoStepUseBtn = $('geoStepUseBtn');
    if (geoStepUseBtn) geoStepUseBtn.addEventListener('click', () => {
      if (!window.ParyNative) return;
      try {
        if (typeof window.ParyNative.requestLocationPermission === 'function') window.ParyNative.requestLocationPermission();
        else if (typeof window.ParyNative.openAppSettings === 'function') window.ParyNative.openAppSettings();
      } catch (e) {}
    });
    const geoStepAlwaysBtn = $('geoStepAlwaysBtn');
    if (geoStepAlwaysBtn) geoStepAlwaysBtn.addEventListener('click', () => {
      if (!window.ParyNative) return;
      try {
        if (typeof window.ParyNative.openBackgroundLocationSettings === 'function') window.ParyNative.openBackgroundLocationSettings();
        else if (typeof window.ParyNative.requestLocationPermission === 'function') window.ParyNative.requestLocationPermission();
        else if (typeof window.ParyNative.openAppSettings === 'function') window.ParyNative.openAppSettings();
      } catch (e) {}
    });
    const geoStepGpsBtn = $('geoStepGpsBtn');
    if (geoStepGpsBtn) geoStepGpsBtn.addEventListener('click', openGeoSystemSettings);
    const samsungBatteryBtn = $('samsungBatteryBtn');
    if (samsungBatteryBtn) samsungBatteryBtn.addEventListener('click', () => {
      if (!window.ParyNative) return;
      try {
        if (typeof window.ParyNative.openBatterySettings === 'function') window.ParyNative.openBatterySettings();
        else if (typeof window.ParyNative.openAppSettings === 'function') window.ParyNative.openAppSettings();
      } catch (e) {}
    });
    const samsungNeverSleepBtn = $('samsungNeverSleepBtn');
    if (samsungNeverSleepBtn) samsungNeverSleepBtn.addEventListener('click', () => {
      if (!window.ParyNative) return;
      try {
        if (typeof window.ParyNative.openSamsungNeverSleeping === 'function') window.ParyNative.openSamsungNeverSleeping();
        else if (typeof window.ParyNative.openAppSettings === 'function') window.ParyNative.openAppSettings();
      } catch (e) {}
    });
    const samsungNeverSleepCheck = $('samsungNeverSleepCheck');
    if (samsungNeverSleepCheck) samsungNeverSleepCheck.addEventListener('change', () => setSamsungNeverSleepAck(!!samsungNeverSleepCheck.checked));
    const samsungSetupLaterBtn = $('samsungSetupLaterBtn');
    if (samsungSetupLaterBtn) samsungSetupLaterBtn.addEventListener('click', () => closeSamsungSetup('later'));
    const samsungSetupDoneBtn = $('samsungSetupDoneBtn');
    if (samsungSetupDoneBtn) samsungSetupDoneBtn.addEventListener('click', () => closeSamsungSetup(samsungSetupComplete(geoNativeStatus()) ? 'done' : 'later'));
    const samsungWizardBtn = $('samsungWizardBtn');
    if (samsungWizardBtn) samsungWizardBtn.addEventListener('click', () => {
      if ($('settingsDialog') && $('settingsDialog').open) closeDialog($('settingsDialog'));
      openSamsungSetup();
    });
    const check = $('geoCheckBtn');
    if (check) check.addEventListener('click', () => {
      // В APK без разрешения сначала показываем системный запрос, а не сразу ошибку.
      if (window.ParyNative && geoNativeGranted() === false && typeof window.ParyNative.requestLocationPermission === 'function') {
        try { window.ParyNative.requestLocationPermission(); } catch (e) {}
        return;
      }
      geoLastRefresh = 0;
      refreshGeoPosition(true);
    });
    // Геолокация нужна и для напоминаний, и для карты: определяем точку сразу,
    // как только разрешение уже выдано (не дожидаясь настроенной геозоны).
    maybeRefreshGeo();
  }

  // ---------------- Геолокация в разделе «Карта» ----------------
  // Приложение не блокируется и не запрашивает доступ при входе: геолокация
  // нужна только для напоминаний рядом с университетом, геозоны прибытия и
  // своей точки на карте. Статус, разрешения и мастер Samsung живут в «Карте».
  const SAMSUNG_SETUP_KEY = 'pary.samsung.setup.v1';
  const SAMSUNG_NEVER_SLEEP_KEY = 'pary.samsung.neverSleeping.v1';
  function geoNativeStatus() {
    if (!window.ParyNative || typeof window.ParyNative.getStatus !== 'function') return null;
    try {
      const st = JSON.parse(window.ParyNative.getStatus());
      return st && typeof st === 'object' ? st : null;
    } catch (e) { return null; }
  }
  function nativeIsPlay() {
    const st = geoNativeStatus();
    return !!(st && st.play === true);
  }
  function geoSetupStatus() {
    const bridge = !!(window.ParyNative && typeof window.ParyNative.getStatus === 'function');
    if (bridge) {
      const st = geoNativeStatus();
      // Старые APK без полей геолокации в getStatus: работает браузерный путь WebView.
      if (st && st.location !== undefined) {
        if (st.play === true) {
          // Версия из Google Play: фоновая геолокация не используется, достаточно «При использовании».
          if (st.location !== true) return { required: true, kind: 'native-location' };
          if (st.locationOn === false) return { required: true, kind: 'native-gps-off' };
          return { required: false, kind: 'ok' };
        }
        if (st.location !== true) return { required: true, kind: 'native-location' };
        if (st.locationBackground === false) return { required: true, kind: 'native-background' };
        if (st.locationOn === false) return { required: true, kind: 'native-gps-off' };
        return { required: false, kind: 'ok' };
      }
    }
    const hasGeo = typeof navigator !== 'undefined' && !!navigator.geolocation;
    if (!hasGeo) return { required: true, kind: 'web-unsupported' };
    const state = geoEffectiveState();
    if (state === 'denied') return { required: true, kind: 'web-denied' };
    if (geoSessionFix) return { required: false, kind: 'ok' };
    if (geoLastError && geoLastError.code === 'permission') return { required: true, kind: 'web-denied' };
    if (geoLastError && (geoLastError.code === 'unavailable' || geoLastError.code === 'timeout')) {
      return { required: true, kind: 'web-position-error' };
    }
    if (state === 'granted') return { required: true, kind: 'web-checking' };
    return { required: true, kind: 'web-permission' };
  }
  function geoSetupNeeded() { return geoSetupStatus().required; }
  // ---------------- Мастер Samsung ----------------
  // Samsung сильнее остальных убивает фоновые приложения, поэтому для него
  // шаги показываются карточками с кнопками в нужные системные экраны и
  // автопроверкой статуса после возвращения в приложение. Геолокация при этом
  // необязательна для входа: шаги находятся в разделе «Карта».
  function isSamsungStatus(st) {
    return !!(st && (st.samsung === true || String(st.manufacturer || '').trim().toLowerCase() === 'samsung'));
  }
  function samsungAlwaysLabel(st) {
    const label = st && st.backgroundPermissionLabel ? String(st.backgroundPermissionLabel).trim() : '';
    return label || 'Разрешить всегда';
  }
  function samsungNeverSleepAck() {
    try { return localStorage.getItem(SAMSUNG_NEVER_SLEEP_KEY) === '1'; } catch (e) { return false; }
  }
  function setSamsungNeverSleepAck(on) {
    try {
      if (on) localStorage.setItem(SAMSUNG_NEVER_SLEEP_KEY, '1');
      else localStorage.removeItem(SAMSUNG_NEVER_SLEEP_KEY);
    } catch (e) {}
    updateSamsungSetupUI();
    updateNativeStatus();
  }
  function samsungSetupSeen() {
    try { return !!localStorage.getItem(SAMSUNG_SETUP_KEY); } catch (e) { return false; }
  }
  function markSamsungSetupSeen(value) {
    try { localStorage.setItem(SAMSUNG_SETUP_KEY, value || 'later'); } catch (e) {}
  }
  function samsungBatteryOk(st) {
    return !st || (st.batteryUnrestricted !== false && st.backgroundRestricted !== true);
  }
  function samsungSetupComplete(st) {
    return samsungBatteryOk(st) && samsungNeverSleepAck();
  }
  function setSamsungStepState(rowId, markId, btnId, done, num, keepBtn) {
    const row = $(rowId);
    const mark = $(markId);
    const btn = btnId ? $(btnId) : null;
    if (mark) mark.textContent = done ? '✓' : String(num);
    if (row && row.classList) row.classList.toggle('done', !!done);
    if (btn && !keepBtn) btn.hidden = !!done;
  }
  function updateSamsungGeoSteps(st) {
    if (!st) return;
    const useDone = st.location === true;
    const alwaysDone = st.locationBackground === true;
    const gpsDone = st.locationOn !== false;
    setSamsungStepState('geoStepUse', 'geoStepUseMark', 'geoStepUseBtn', useDone, 1);
    setSamsungStepState('geoStepAlways', 'geoStepAlwaysMark', 'geoStepAlwaysBtn', alwaysDone, 2);
    setSamsungStepState('geoStepGps', 'geoStepGpsMark', 'geoStepGpsBtn', gpsDone, 3);
    const useHint = $('geoStepUseHint');
    if (useHint) useHint.textContent = useDone ? 'Разрешена' : 'Доступ к местоположению';
    const alwaysHint = $('geoStepAlwaysHint');
    if (alwaysHint) alwaysHint.textContent = alwaysDone
      ? 'Разрешена'
      : 'Разрешения → Местоположение → «' + samsungAlwaysLabel(st) + '»';
    const gpsHint = $('geoStepGpsHint');
    if (gpsHint) gpsHint.textContent = gpsDone ? 'Включена' : 'Включите геолокацию в настройках телефона';
  }
  function updateSamsungSetupUI() {
    const dlg = $('samsungSetupDialog');
    if (!dlg) return;
    const st = geoNativeStatus() || {};
    const batteryDone = samsungBatteryOk(st);
    setSamsungStepState('samsungBatteryStep', 'samsungBatteryMark', 'samsungBatteryBtn', batteryDone, 1, true);
    const bHint = $('samsungBatteryHint');
    if (bHint) {
      if (st.backgroundRestricted === true) bHint.textContent = 'В системе включено ограничение фона — снимите его в «Приложении → Батарея»';
      else bHint.textContent = batteryDone ? 'Без ограничений' : 'Системный запрос «Разрешить работу в фоне»';
    }
    const ack = samsungNeverSleepAck();
    setSamsungStepState('samsungNeverSleepStep', 'samsungNeverSleepMark', 'samsungNeverSleepBtn', ack, 2, true);
    const check = $('samsungNeverSleepCheck');
    if (check) check.checked = ack;
    const nsHint = $('samsungNeverSleepHint');
    if (nsHint) {
      nsHint.textContent = st.neverSleepingSupported === false
        ? 'Откройте: Батарея → Не спящие приложения → добавить «Пары»'
        : 'Батарея → Не спящие приложения → добавить «Пары»';
    }
  }
  function openSamsungSetup() {
    const dlg = $('samsungSetupDialog');
    if (!dlg) return;
    updateSamsungSetupUI();
    if (!dlg.open) openDialog(dlg);
  }
  function closeSamsungSetup(mark) {
    const dlg = $('samsungSetupDialog');
    if (mark) markSamsungSetupSeen(mark);
    else if (!samsungSetupSeen()) markSamsungSetupSeen('later');
    if (dlg && dlg.open) closeDialog(dlg);
    updateNativeStatus();
  }
  function openGeoSystemSettings() {
    if (!window.ParyNative) return;
    try {
      if (typeof window.ParyNative.openLocationSettings === 'function') { window.ParyNative.openLocationSettings(); return; }
      if (typeof window.ParyNative.openAppSettings === 'function') window.ParyNative.openAppSettings();
    } catch (e) {}
  }
  function retryGeoGate() {
    if (window.ParyNative) {
      updateNativeStatus();
      refreshGeoPermission();
      updateGeoUI();
      geoLastRefresh = 0;
      if (geoNativeGranted() === true) maybeRefreshGeo();
    } else {
      refreshGeoPermission();
      updateGeoUI();
      geoLastRefresh = 0;
      if (geoTrackingAllowed()) refreshGeoPosition(true);
    }
  }

  let net = null;
  let netConnected = false;
  let netPubTimer = null;
  let friendNet = null;
  let friendNetConnected = false;
  function buildNetSnapshot() {
    const now = Date.now();
    const dist = geoDistance();
    const permState = geoEffectiveState();
    const geo = {
      enabled: !!geoConfig.enabled,
      share: !!geoShare,
      lat: geoConfig.lat,
      lon: geoConfig.lon,
      radius: geoConfig.radius,
      perm: permState,
      permGranted: permState === 'granted',
      lastTryAt: geoLastTryAt || 0
    };
    if (geoLastError) geo.lastError = { code: geoLastError.code, text: geoLastError.text, at: geoLastError.at };
    if (lastPos && geoShare) {
      geo.lastLat = lastPos.lat;
      geo.lastLon = lastPos.lon;
      geo.lastAt = lastPos.at;
      geo.distance = dist;
      geo.inside = dist !== null && dist <= geoConfig.radius;
    }
    const s = activeSchedule();
    const appVer = nativeAppVersion();
    return {
      v: 1,
      deviceId: getDeviceId(),
      name: String(state.profile && state.profile.name || '').slice(0, 60),
      group: String(state.profile && state.profile.group || '').slice(0, 60),
      platform: window.ParyNative ? 'android' : 'web',
      webVersion: WEB_BUILD,
      appVersion: appVer && appVer.name ? String(appVer.name).slice(0, 32) : '',
      appVersionCode: appVer && appVer.code !== null ? Number(appVer.code) || 0 : 0,
      updatedAt: now,
      activeTab: currentTab,
      activeScheduleId: state.activeScheduleId,
      activeScheduleName: s ? s.name : '',
      schedules: state.schedules.map((sch) => ({
        id: sch.id,
        name: sch.name,
        classes: (sch.classes || []).map((c) => ({
          subject: c.subject, day: c.day, start: c.start, end: c.end,
          room: c.room, teacher: c.teacher, parity: c.parity
        }))
      })),
      stats: {
        debtsOpen: state.debts.filter((d) => d.status !== 'done').length,
        debtsDone: state.debts.filter((d) => d.status === 'done').length,
        teachers: state.teachers.length,
        presenceDays: state.teachers.reduce((n, t) => n + ((t.presence && t.presence.length) || 0), 0)
      },
      notifications: {
        enabled: !!state.notifications.enabled,
        morning: !!state.notifications.morning.enabled,
        after4: !!state.notifications.after4.enabled,
        beforeClass: !!state.notifications.beforeClass.enabled,
        beforePresence: !!state.notifications.beforePresence.enabled
      },
      geo,
      // Журнал в общей сети: текст запросов к ИИ и имена прикреплённых файлов
      // не публикуем — они уходят только в Gemini по действию пользователя.
      events: loadEvents().slice(-25).map((e) => {
        if (!e || typeof e !== 'object') return e;
        if (e.type === 'ai_request') return Object.assign({}, e, { text: 'Запрос к ИИ-помощнику' });
        if (e.type === 'ai_apply') return Object.assign({}, e, { text: 'Применил ответ ИИ к расписанию' });
        return e;
      })
    };
  }
  function publishNetSnapshot() {
    if (!net) return;
    // До регистрации (и сразу после сброса) не публикуем пустой профиль в общую сеть.
    if (!profileComplete()) return;
    try { net.publishSnapshot(buildNetSnapshot()); } catch (e) {}
  }
  function scheduleNetPublish() {
    if (!net && !friendNet) return;
    if (netPubTimer) clearTimeout(netPubTimer);
    netPubTimer = setTimeout(() => { netPubTimer = null; publishNetSnapshot(); publishMapSnapshot(); }, 1200);
  }
  function updateNetStatusUI() {
    const el = $('netStatusText');
    if (!el) return;
    if (!netRoom()) { el.textContent = 'Синхронизация: не настроена'; return; }
    if (!net) { el.textContent = 'Синхронизация: подключение…'; return; }
    el.textContent = netConnected
      ? 'Синхронизация: подключено ✅'
      : 'Синхронизация: нет связи, пробуем снова…';
  }
  function setupNet() {
    const c = netConfig();
    const room = netRoom();
    if (!room || !window.ParyNet || typeof window.ParyNet.connect !== 'function') { updateNetStatusUI(); return; }
    net = window.ParyNet.connect({
      room,
      brokers: Array.isArray(c.brokers) ? c.brokers : [],
      clientId: getDeviceId(),
      onConfig: (cfg) => applyGeoConfigFromNet(cfg),
      onAiKey: (msg) => { applySharedAiKeyFromNet(msg); },
      onNews: (msg) => { applyNewsFromNet(msg); },
      onUpdate: (msg) => { applyAppUpdateFromNet(msg); },
      onPing: () => { publishNetSnapshot(); },
      onStatus: (st) => {
        netConnected = !!(st && st.connected);
        updateNetStatusUI();
        if (netConnected) { publishNetSnapshot(); flushWipeQueue(); }
      }
    });
    try { logEvent('app_open', 'Открыл приложение'); } catch (e) {}
    publishNetSnapshot();
    setInterval(() => { if (document.visibilityState === 'visible') publishNetSnapshot(); }, 60000);
  }

  // ---------------- Сообщения, новости и рассылки администрации ----------------
  // Админ-панель публикует retained-список в топик /news. Устройства
  // показывают новые сообщения уведомлением и баннером, а всю историю —
  // в разделе «Новости». Рассылка может быть всем или выбранной группе.
  const NEWS_KINDS = ['news', 'message', 'important'];
  const NEWS_MAX_ITEMS = 30;
  const NEWS_KIND_LABEL = { news: '📰 Новость', message: '📢 Сообщение', important: '⚠️ Важно' };
  function newsHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function normalizeNewsItem(src) {
    if (!src || typeof src !== 'object') return null;
    const text = String(src.text == null ? '' : src.text).trim().slice(0, 1500);
    if (!text) return null;
    const kind = NEWS_KINDS.includes(src.kind) ? src.kind : 'news';
    const title = String(src.title == null ? '' : src.title).trim().slice(0, 120);
    const targetRaw = String(src.target == null ? '' : src.target).trim().slice(0, 60);
    const target = targetRaw && targetRaw.toLowerCase() !== 'all' ? targetRaw : 'all';
    const createdAt = Number(src.createdAt) || 0;
    const idRaw = String(src.id == null ? '' : src.id).trim().slice(0, 40);
    const id = idRaw || ('n' + createdAt.toString(36) + '_' + newsHash(text).toString(36));
    return { id, title, text, kind, target, createdAt };
  }
  function normalizeNewsItems(items) {
    if (!Array.isArray(items)) return [];
    const map = new Map();
    items.forEach((it) => {
      const n = normalizeNewsItem(it);
      if (n) map.set(n.id, n);
    });
    return [...map.values()]
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
      .slice(0, NEWS_MAX_ITEMS);
  }
  function newsTargetsUser(item) {
    if (!item) return false;
    if (!item.target || item.target === 'all') return true;
    const group = String((state.profile && state.profile.group) || '').trim();
    return !!group && group === item.target;
  }
  function loadNewsStore() {
    try {
      const raw = localStorage.getItem(NEWS_KEY);
      if (!raw) return { items: [], seen: [], read: [], exists: false };
      const obj = JSON.parse(raw);
      return {
        items: normalizeNewsItems(obj && obj.items),
        seen: Array.isArray(obj && obj.seen) ? obj.seen.map(String).slice(-200) : [],
        read: Array.isArray(obj && obj.read) ? obj.read.map(String).slice(-200) : [],
        exists: true
      };
    } catch (e) { return { items: [], seen: [], read: [], exists: false }; }
  }
  function saveNewsStore(st) {
    try {
      localStorage.setItem(NEWS_KEY, JSON.stringify({
        items: normalizeNewsItems(st.items),
        seen: (st.seen || []).map(String).slice(-200),
        read: (st.read || []).map(String).slice(-200)
      }));
    } catch (e) {}
  }
  function fmtNewsDate(ts) {
    const t = Number(ts);
    if (!t) return '';
    try {
      return new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return ''; }
  }
  function notificationForNews(item) {
    const kind = NEWS_KINDS.includes(item.kind) ? item.kind : 'news';
    const prefix = kind === 'important' ? '⚠️ Важно' : kind === 'message' ? '📢 Сообщение' : '📰 Новость';
    const defTitle = kind === 'important' ? 'Важное сообщение от администрации'
      : kind === 'message' ? 'Сообщение от администрации' : 'Новость от администрации';
    const title = item.title ? prefix + ': ' + item.title : defTitle;
    const body = item.text.length > 500 ? item.text.slice(0, 499) + '…' : item.text;
    return { title, body };
  }
  function applyNewsFromNet(msg) {
    if (!msg || typeof msg !== 'object') return;
    const incoming = normalizeNewsItems(msg.items);
    const prev = loadNewsStore();
    const incomingIds = new Set(incoming.map((i) => i.id));
    const seen = new Set(prev.seen);
    const fresh = [];
    incoming.forEach((item) => {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        // На первом подключении старые рассылки не спамим уведомлениями —
        // они просто появятся в разделе «Новости».
        if (prev.exists && newsTargetsUser(item)) fresh.push(item);
      }
    });
    const read = prev.read.filter((id) => incomingIds.has(id));
    saveNewsStore({ items: incoming, seen: [...seen], read });
    if (fresh.length) {
      fresh.slice().sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)).slice(-3).forEach((item) => {
        const n = notificationForNews(item);
        deliverNotification(n.title, n.body, 'pary-news-' + item.id, true);
        logEvent('news', 'Сообщение от администрации: ' + (item.title || item.text.slice(0, 60)));
      });
    }
    renderNews();
    updateNewsBadge();
  }
  function newsUnreadCount() {
    const st = loadNewsStore();
    const read = new Set(st.read);
    return st.items.filter((i) => newsTargetsUser(i) && !read.has(i.id)).length;
  }
  function updateNewsBadge() {
    const el = $('newsNavBadge');
    if (!el) return;
    const n = newsUnreadCount();
    el.textContent = n > 9 ? '9+' : String(n);
    el.hidden = n === 0;
  }
  function markNewsRead() {
    const st = loadNewsStore();
    const read = new Set(st.read);
    st.items.forEach((i) => { if (newsTargetsUser(i)) read.add(i.id); });
    saveNewsStore({ items: st.items, seen: st.seen, read: [...read] });
    updateNewsBadge();
  }
  function renderNews() {
    const box = $('newsList');
    if (!box) return;
    const st = loadNewsStore();
    const items = st.items.filter(newsTargetsUser);
    if (!items.length) {
      setHtml(box, '<div class="empty"><div class="empty-emoji">📰</div><h3>Пока нет новостей</h3></div>');
      return;
    }
    const read = new Set(st.read);
    setHtml(box, items.map((item) => {
      const kind = NEWS_KINDS.includes(item.kind) ? item.kind : 'news';
      const unread = read.has(item.id) ? '' : ' is-unread';
      return '<article class="news-item' + unread + '" data-news-id="' + esc(item.id) + '">'
        + '<div class="news-head">'
        + '<span class="news-kind news-kind-' + kind + '">' + esc(NEWS_KIND_LABEL[kind] || NEWS_KIND_LABEL.news) + '</span>'
        + '<time class="news-date">' + esc(fmtNewsDate(item.createdAt)) + '</time>'
        + '</div>'
        + (item.title ? '<h3 class="news-title">' + esc(item.title) + '</h3>' : '')
        + '<p class="news-text">' + esc(item.text) + '</p>'
        + '</article>';
    }).join(''));
  }

  // ---------------- Друзья и карта друзей (раздел «Карта») ----------------
  // На карте показываются только взаимные друзья. Заявка в друзья уходит по
  // ссылке-приглашению #map=<circle>.<fp>, подтверждение — только после нажатия
  // «Принять». До взаимности и после удаления координаты не передаются.
  const FRIENDS_MAP_CENTER = { lat: 40.8447, lon: 69.5983, zoom: 13 };
  const FRIENDS_MAP_STALE_MS = 30 * 60 * 1000;
  const FRIENDS_ONLINE_MS = 3 * 60 * 1000;
  const FRIEND_MSG_RE = /^[A-Za-z0-9_-]{6,64}$/;
  const mapPeers = new Map(); // deviceId -> последний снимок взаимного друга
  let friendsMap = null;
  let friendsOverlayLayer = null;
  let friendsMarkersLayer = null;
  let friendsMapMarkers = new Map();
  let friendsMapSig = '';
  let friendsMapTileFailed = false;
  let friendsMapTileLoaded = false;
  let friendsMapRenderTimer = null;

  // Leaflet (147 КБ JS + 15 КБ CSS) грузится лениво — только при первом открытии
  // раздела «Карта». Это ускоряет запуск и освобождает память на остальных вкладках;
  // файлы по-прежнему лежат локально в vendor/ и кэшируются Service Worker для офлайна.
  const LEAFLET_JS_URL = 'vendor/leaflet/leaflet.js?v=40';
  const LEAFLET_CSS_URL = 'vendor/leaflet/leaflet.css?v=40';
  let leafletLoadPromise = null;
  let leafletLoading = false;
  let leafletFailed = false;
  let leafletFailedAt = 0;

  function leafletAvailable() {
    return !!(typeof window !== 'undefined' && window.L && typeof window.L.map === 'function');
  }
  function leafletCanLoad() {
    return typeof document !== 'undefined' && !!document.head && typeof document.createElement === 'function';
  }
  function loadLeaflet() {
    if (leafletAvailable()) return Promise.resolve(true);
    if (leafletLoadPromise) return leafletLoadPromise;
    if (!leafletCanLoad()) return Promise.resolve(false);
    leafletLoading = true;
    leafletFailed = false;
    leafletLoadPromise = new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        leafletLoading = false;
        if (!ok) {
          leafletFailed = true;
          leafletFailedAt = Date.now();
          leafletLoadPromise = null;
        }
        resolve(ok);
      };
      try {
        if (!document.querySelector('link[data-pary-leaflet]')) {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = LEAFLET_CSS_URL;
          link.setAttribute('data-pary-leaflet', '1');
          document.head.appendChild(link);
        }
        const script = document.createElement('script');
        script.src = LEAFLET_JS_URL;
        script.async = true;
        script.setAttribute('data-pary-leaflet', '1');
        script.onload = () => finish(leafletAvailable());
        script.onerror = () => finish(false);
        document.head.appendChild(script);
      } catch (e) {
        finish(false);
      }
    });
    return leafletLoadPromise;
  }
  function ensureLeafletLoaded() {
    if (leafletAvailable() || leafletLoading || !leafletCanLoad()) return;
    // После ошибки не долбим сеть на каждом тике: повтор через 15 секунд или по кнопке «Обновить».
    if (leafletFailed && Date.now() - leafletFailedAt < 15000) return;
    loadLeaflet().then((ok) => {
      if (ok) friendsMapSig = '';
      if (currentTab === 'map') renderFriendsMap();
    }).catch(() => {});
  }

  function friendPubValid(pub) {
    return !!(pub && typeof pub === 'object' && pub.kty === 'EC' && pub.crv === 'P-256'
      && /^[A-Za-z0-9_-]{20,120}$/.test(String(pub.x || ''))
      && /^[A-Za-z0-9_-]{20,120}$/.test(String(pub.y || ''))
      && pub.d === undefined);
  }
  function sameFriendPub(a, b) {
    return !!(friendPubValid(a) && friendPubValid(b) && a.x === b.x && a.y === b.y);
  }
  function cleanFriendPub(pub) {
    return { kty: 'EC', crv: 'P-256', x: String(pub.x), y: String(pub.y) };
  }
  function sanitizeFriendDeviceId(value) {
    const v = String(value == null ? '' : value).trim();
    return /^[A-Za-z0-9_-]{4,64}$/.test(v) ? v : '';
  }
  function profileNameValue() {
    return String(state.profile && state.profile.name || '').trim().slice(0, 60);
  }
  function profileGroupValue() {
    return String(state.profile && state.profile.group || '').trim().slice(0, 60);
  }
  function randomFriendMsgId(prefix) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = String(prefix || 'm') + Date.now().toString(36);
    try {
      const arr = new Uint8Array(10);
      (window.crypto || window.msCrypto).getRandomValues(arr);
      for (let i = 0; i < arr.length; i++) out += chars[arr[i] % chars.length];
    } catch (e) {
      for (let i = 0; i < 10; i++) out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out.slice(0, 64);
  }

  // Долговременная пара ключей устройства (ECDH P-256) для заявок и парных ключей друзей.
  function loadFriendIdentity() {
    try {
      const raw = JSON.parse(localStorage.getItem(FRIEND_ID_KEY) || 'null');
      if (!raw || raw.v !== 1 || !raw.privateJwk || raw.privateJwk.d === undefined || !friendPubValid(raw.publicJwk)) return null;
      const fp = sanitizeFriendFp(raw.fingerprint);
      if (!fp) return null;
      return { v: 1, privateJwk: raw.privateJwk, publicJwk: cleanFriendPub(raw.publicJwk), fingerprint: fp };
    } catch (e) { return null; }
  }
  let friendIdentity = loadFriendIdentity();
  let friendIdentityPromise = null;
  function ensureFriendIdentity() {
    if (friendIdentity) return Promise.resolve(friendIdentity);
    if (friendIdentityPromise) return friendIdentityPromise;
    if (!window.ParyNet || typeof window.ParyNet.generateFriendIdentity !== 'function') return Promise.resolve(null);
    friendIdentityPromise = window.ParyNet.generateFriendIdentity().then((id) => {
      if (!id || !id.privateJwk || !friendPubValid(id.publicJwk)) throw new Error('bad identity');
      const fp = sanitizeFriendFp(id.fingerprint);
      if (!fp) throw new Error('bad fingerprint');
      friendIdentity = { v: 1, privateJwk: id.privateJwk, publicJwk: cleanFriendPub(id.publicJwk), fingerprint: fp };
      try { localStorage.setItem(FRIEND_ID_KEY, JSON.stringify(friendIdentity)); } catch (e) {}
      return friendIdentity;
    }).catch(() => {
      friendIdentityPromise = null;
      return null;
    });
    return friendIdentityPromise;
  }

  // Хранилище друзей: mutual (friends), исходящие заявки (outgoing по circle) и входящие (incoming по deviceId).
  function emptyFriendStore() { return { v: 1, friends: {}, outgoing: {}, incoming: {} }; }
  function normalizeFriendRecord(r) {
    if (!r || typeof r !== 'object') return null;
    const deviceId = sanitizeFriendDeviceId(r.deviceId);
    const circle = sanitizeMapCircle(r.circle);
    if (!deviceId || !circle || !friendPubValid(r.pub)) return null;
    return {
      deviceId, circle, pub: cleanFriendPub(r.pub),
      fingerprint: sanitizeFriendFp(r.fingerprint),
      name: String(r.name == null ? '' : r.name).trim().slice(0, 60),
      group: String(r.group == null ? '' : r.group).trim().slice(0, 60),
      since: Number(r.since) || 0
    };
  }
  function normalizeOutgoing(r) {
    if (!r || typeof r !== 'object') return null;
    const circle = sanitizeMapCircle(r.circle);
    const msgId = String(r.msgId || '');
    if (!circle || !friendPubValid(r.pub) || !FRIEND_MSG_RE.test(msgId)) return null;
    return {
      circle, pub: cleanFriendPub(r.pub), fingerprint: sanitizeFriendFp(r.fingerprint),
      msgId, sentAt: Number(r.sentAt) || 0
    };
  }
  function normalizeIncoming(r) {
    if (!r || typeof r !== 'object') return null;
    const deviceId = sanitizeFriendDeviceId(r.deviceId);
    const circle = sanitizeMapCircle(r.circle);
    const msgId = String(r.msgId || '');
    if (!deviceId || !circle || !friendPubValid(r.pub) || !FRIEND_MSG_RE.test(msgId)) return null;
    return {
      deviceId, circle, pub: cleanFriendPub(r.pub), fingerprint: sanitizeFriendFp(r.fingerprint),
      name: String(r.name == null ? '' : r.name).trim().slice(0, 60),
      group: String(r.group == null ? '' : r.group).trim().slice(0, 60),
      receivedAt: Number(r.receivedAt) || 0, msgId
    };
  }
  function loadFriendStore() {
    const out = emptyFriendStore();
    try {
      const raw = JSON.parse(localStorage.getItem(FRIENDS_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return out;
      const fs = raw.friends && typeof raw.friends === 'object' ? raw.friends : {};
      Object.keys(fs).forEach((k) => { const r = normalizeFriendRecord(fs[k]); if (r) out.friends[r.deviceId] = r; });
      const os = raw.outgoing && typeof raw.outgoing === 'object' ? raw.outgoing : {};
      Object.keys(os).forEach((k) => { const r = normalizeOutgoing(os[k]); if (r) out.outgoing[r.circle] = r; });
      const ins = raw.incoming && typeof raw.incoming === 'object' ? raw.incoming : {};
      Object.keys(ins).forEach((k) => { const r = normalizeIncoming(ins[k]); if (r) out.incoming[r.deviceId] = r; });
    } catch (e) {}
    return out;
  }
  let friendStore = loadFriendStore();
  function saveFriendStore() {
    try { localStorage.setItem(FRIENDS_KEY, JSON.stringify(friendStore)); } catch (e) {}
  }
  function findFriendByCircle(circle) {
    const c = sanitizeMapCircle(circle);
    if (!c) return null;
    return Object.keys(friendStore.friends).map((id) => friendStore.friends[id]).find((f) => f && f.circle === c) || null;
  }
  function addOrUpdateFriend(rec) {
    const n = normalizeFriendRecord(rec);
    if (!n) return null;
    friendStore.friends[n.deviceId] = n;
    return n;
  }

  let friendNetReadyPromise = null;
  let pendingFriendAdd = null;
  let pendingFriendAddSeq = 0;
  let legacyCleanupDone = false;

  function mapNetAvailable() {
    const c = netConfig();
    const brokers = c && Array.isArray(c.brokers) ? c.brokers.filter(Boolean) : [];
    return !!(brokers.length && window.ParyNet && typeof window.ParyNet.connectFriends === 'function'
      && typeof window.ParyNet.generateFriendIdentity === 'function'
      && typeof window.ParyNet.publicKeyFingerprint === 'function');
  }
  function buildMapSnapshot() {
    const now = Date.now();
    const permState = geoEffectiveState();
    const geo = {
      share: !!geoShare,
      perm: permState,
      permGranted: permState === 'granted',
      lastTryAt: geoLastTryAt || 0
    };
    if (geoLastError) geo.lastError = { code: geoLastError.code, text: geoLastError.text, at: geoLastError.at };
    if (lastPos && geoShare) {
      const dist = geoDistance();
      geo.lastLat = lastPos.lat;
      geo.lastLon = lastPos.lon;
      geo.lastAt = lastPos.at;
      geo.distance = dist;
      geo.inside = dist !== null && dist <= geoConfig.radius;
    }
    return {
      v: 1,
      deviceId: getDeviceId(),
      name: profileNameValue(),
      group: profileGroupValue(),
      platform: window.ParyNative ? 'android' : 'web',
      updatedAt: now,
      geo
    };
  }
  function publishMapSnapshot() {
    if (!friendNet || typeof friendNet.publishLocation !== 'function') return;
    try {
      const res = friendNet.publishLocation(buildMapSnapshot());
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch (e) {}
  }
  function publishFriendInvite() {
    if (!friendNet || typeof friendNet.publishInvite !== 'function') return;
    try { friendNet.publishInvite(); } catch (e) {}
  }
  function cleanupLegacyMapTopics() {
    if (legacyCleanupDone || !friendNet || typeof friendNet.publishLegacyClear !== 'function') return;
    legacyCleanupDone = true;
    const circles = [personalMapCircle()];
    try {
      const arr = JSON.parse(localStorage.getItem(MAP_JOINED_KEY) || '[]');
      if (Array.isArray(arr)) {
        arr.forEach((it) => {
          const c = sanitizeMapCircle(typeof it === 'string' ? it : (it && it.id));
          if (c && c !== netRoom() && !circles.includes(c)) circles.push(c);
        });
      }
      localStorage.removeItem(MAP_JOINED_KEY);
    } catch (e) {}
    const deviceId = getDeviceId();
    circles.forEach((c) => { try { friendNet.publishLegacyClear(c, deviceId); } catch (e) {} });
  }
  function friendNetList() {
    return Object.keys(friendStore.friends).map((id) => friendStore.friends[id])
      .filter(Boolean)
      .map((f) => ({ deviceId: f.deviceId, circle: f.circle, pub: f.pub }));
  }
  function applyFriendsToNet() {
    if (friendNet && typeof friendNet.setFriends === 'function') {
      try {
        const res = friendNet.setFriends(friendNetList());
        if (res && typeof res.then === 'function') res.then(() => { scheduleFriendsMapRender(); }).catch(() => {});
      } catch (e) {}
    }
    [...mapPeers.keys()].forEach((id) => { if (!friendStore.friends[id]) mapPeers.delete(id); });
    publishMapSnapshot();
    scheduleFriendsMapRender();
  }
  function setupMapNet() {
    if (friendNetReadyPromise) return friendNetReadyPromise;
    friendNetReadyPromise = (async () => {
      if (!mapNetAvailable()) {
        try { localStorage.removeItem(MAP_JOINED_KEY); } catch (e) {}
        scheduleFriendsMapRender();
        return;
      }
      const identity = await ensureFriendIdentity();
      if (!identity) {
        try { localStorage.removeItem(MAP_JOINED_KEY); } catch (e) {}
        scheduleFriendsMapRender();
        return;
      }
      const c = netConfig();
      friendNet = window.ParyNet.connectFriends({
        brokers: Array.isArray(c.brokers) ? c.brokers : [],
        clientId: getDeviceId(),
        deviceId: getDeviceId(),
        myCircle: personalMapCircle(),
        identity: { privateJwk: identity.privateJwk, publicJwk: identity.publicJwk },
        onInvite: (info) => { handleFriendInvite(info); },
        onMessage: (msg, meta) => { handleFriendMessage(msg, meta); },
        onLocation: (snap, meta) => { applyFriendLocationFromNet(snap, meta); },
        onStatus: (st) => {
          friendNetConnected = !!(st && st.connected);
          if (friendNetConnected) {
            publishFriendInvite();
            publishMapSnapshot();
            cleanupLegacyMapTopics();
          }
          scheduleFriendsMapRender();
        }
      });
      applyFriendsToNet();
      publishFriendInvite();
      cleanupLegacyMapTopics();
      processPendingFriendInvite();
      scheduleFriendsMapRender();
      setInterval(() => { if (document.visibilityState === 'visible') publishMapSnapshot(); }, 60000);
    })().catch(() => { scheduleFriendsMapRender(); });
    return friendNetReadyPromise;
  }

  function clearPendingFriendAdd() {
    if (pendingFriendAdd && pendingFriendAdd.timer) clearTimeout(pendingFriendAdd.timer);
    pendingFriendAdd = null;
  }
  function processPendingFriendInvite() {
    if (pendingFriendAdd && friendNet && friendIdentity) {
      try { friendNet.watchInvite(pendingFriendAdd.circle); } catch (e) {}
    }
  }
  function addFriendByLink(raw, opts) {
    const parsed = parseFriendLinkInput(raw);
    const circle = parsed.circle;
    const fp = parsed.fp;
    if (!circle) {
      if (opts && opts.manual) showToast('Нужна ссылка-приглашение из раздела «Карта»');
      return false;
    }
    if (circle === personalMapCircle()) {
      if (opts && opts.manual) showToast('Это ваша ссылка');
      return false;
    }
    if (circle === netRoom()) {
      if (opts && opts.manual) showToast('Некорректная ссылка');
      return false;
    }
    if (findFriendByCircle(circle)) {
      showToast('Этот пользователь уже у вас в друзьях');
      return false;
    }
    if (friendStore.outgoing[circle]) {
      showToast('Запрос в друзья уже отправлен');
      return false;
    }
    if (Object.keys(friendStore.incoming).some((id) => friendStore.incoming[id] && friendStore.incoming[id].circle === circle)) {
      showToast('У вас есть заявка от этого пользователя — примите её в списке');
      return false;
    }
    if (pendingFriendAdd && pendingFriendAdd.circle === circle) {
      if (opts && opts.manual) showToast('Заявка уже отправляется…');
      return false;
    }
    if (!mapNetAvailable()) {
      showToast('Сеть для друзей не настроена');
      return false;
    }
    clearPendingFriendAdd();
    const pending = { token: ++pendingFriendAddSeq, circle, fp, manual: !!(opts && opts.manual) };
    pending.timer = setTimeout(() => {
      if (pendingFriendAdd !== pending) return;
      clearPendingFriendAdd();
      if (friendNet) { try { friendNet.unwatchInvite(circle); } catch (e) {} }
      showToast('Не удалось найти пользователя по ссылке — проверьте ссылку и интернет');
      scheduleFriendsMapRender();
    }, 8000);
    pendingFriendAdd = pending;
    if (friendNet && friendIdentity) {
      try { friendNet.watchInvite(circle); } catch (e) {
        clearPendingFriendAdd();
        showToast('Не удалось открыть ссылку');
        return false;
      }
    }
    scheduleFriendsMapRender();
    return true;
  }
  async function handleFriendInvite(info) {
    if (!info || !pendingFriendAdd) return;
    const pending = pendingFriendAdd;
    const circle = sanitizeMapCircle(info.invite || info.circle);
    if (!circle || circle !== pending.circle) return;
    if (!friendPubValid(info.pub)) return;
    let fp = '';
    try { fp = await window.ParyNet.publicKeyFingerprint(info.pub); } catch (e) { return; }
    if (pendingFriendAdd !== pending) return;
    if (pending.fp && fp !== pending.fp) {
      clearPendingFriendAdd();
      if (friendNet) { try { friendNet.unwatchInvite(circle); } catch (e) {} }
      showToast('Ссылка устарела — попросите друга отправить её заново');
      scheduleFriendsMapRender();
      return;
    }
    if (!friendIdentity || !friendNet) return;
    clearPendingFriendAdd();
    try { friendNet.unwatchInvite(circle); } catch (e) {}
    const pub = cleanFriendPub(info.pub);
    const msgId = randomFriendMsgId('r');
    const payload = {
      v: 1, kind: 'request', toCircle: circle,
      deviceId: getDeviceId(), circle: personalMapCircle(),
      pub: friendIdentity.publicJwk, name: profileNameValue(), group: profileGroupValue(), ts: Date.now()
    };
    let ok = false;
    try { ok = await friendNet.sendMessage(circle, pub, msgId, payload); } catch (e) { ok = false; }
    if (!ok) {
      showToast('Не удалось отправить заявку — проверьте интернет');
      scheduleFriendsMapRender();
      return;
    }
    friendStore.outgoing[circle] = {
      circle, pub, fingerprint: fp, msgId, sentAt: Date.now()
    };
    saveFriendStore();
    scheduleFriendsMapRender();
    showToast('Запрос в друзья отправлен');
    logEvent('map', 'Отправил заявку в друзья');
  }

  function sendFriendMessage(kind, circle, pub, extra) {
    if (!friendNet || !friendIdentity) return Promise.resolve(false);
    const prefix = kind === 'request' ? 'r' : (kind === 'accept' ? 'a' : 'm');
    const msgId = randomFriendMsgId(prefix);
    const payload = Object.assign({
      v: 1, kind,
      deviceId: getDeviceId(), circle: personalMapCircle(),
      pub: friendIdentity.publicJwk, name: profileNameValue(), group: profileGroupValue(), ts: Date.now()
    }, extra || {});
    try {
      return Promise.resolve(friendNet.sendMessage(circle, pub, msgId, payload)).catch(() => false);
    } catch (e) { return Promise.resolve(false); }
  }

  function handleFriendMessage(msg, meta) {
    if (!msg || typeof msg !== 'object' || msg.v !== 1) return;
    const myId = getDeviceId();
    const myCircle = personalMapCircle();
    const kind = String(msg.kind || '');
    const fromId = sanitizeFriendDeviceId(msg.deviceId);
    const fromCircle = sanitizeMapCircle(msg.circle);
    if (!fromId || fromId === myId || !fromCircle || fromCircle === myCircle) return;
    if (!friendPubValid(msg.pub)) return;
    const fromPub = cleanFriendPub(msg.pub);
    if (meta && meta.fromPub && !sameFriendPub(msg.pub, meta.fromPub)) return;
    const msgId = meta && meta.msgId ? String(meta.msgId) : '';
    const clearIncomingMsg = () => {
      if (!msgId || !friendNet) return;
      try { friendNet.clearInbox(myCircle, msgId); } catch (e) {}
    };
    const profile = {
      name: String(msg.name == null ? '' : msg.name).trim().slice(0, 60),
      group: String(msg.group == null ? '' : msg.group).trim().slice(0, 60)
    };

    if (kind === 'request') {
      if (msg.toCircle !== myCircle) return;
      const existing = friendStore.friends[fromId];
      if (existing) { clearIncomingMsg(); return; }
      const out = friendStore.outgoing[fromCircle];
      if (out && sameFriendPub(out.pub, fromPub)) {
        delete friendStore.outgoing[fromCircle];
        addOrUpdateFriend(Object.assign({}, profile, {
          deviceId: fromId, circle: fromCircle, pub: fromPub, fingerprint: out.fingerprint, since: Date.now()
        }));
        clearIncomingMsg();
        saveFriendStore();
        applyFriendsToNet();
        sendFriendMessage('accept', fromCircle, fromPub, {});
        showToast('Встречная заявка — теперь вы друзья');
        logEvent('map', 'Принял встречную заявку в друзья');
        return;
      }
      const wasIncoming = !!friendStore.incoming[fromId];
      if (wasIncoming && !sameFriendPub(friendStore.incoming[fromId].pub, fromPub)) return;
      const req = normalizeIncoming({
        deviceId: fromId, circle: fromCircle, pub: fromPub, fingerprint: '',
        name: profile.name, group: profile.group, receivedAt: Date.now(), msgId
      });
      if (!req) return;
      friendStore.incoming[fromId] = req;
      saveFriendStore();
      scheduleFriendsMapRender();
      if (!wasIncoming) {
        showToast('Новая заявка в друзья: ' + (profile.name || 'Без имени'));
        logEvent('map', 'Получил заявку в друзья');
      }
      return;
    }

    if (kind === 'accept') {
      const out = friendStore.outgoing[fromCircle];
      if (!out || !sameFriendPub(out.pub, fromPub)) { clearIncomingMsg(); return; }
      delete friendStore.outgoing[fromCircle];
      addOrUpdateFriend(Object.assign({}, profile, {
        deviceId: fromId, circle: fromCircle, pub: fromPub, fingerprint: out.fingerprint, since: Date.now()
      }));
      clearIncomingMsg();
      saveFriendStore();
      applyFriendsToNet();
      showToast('Теперь вы друзья: ' + (profile.name || 'Без имени'));
      logEvent('map', 'Заявка в друзья принята');
      return;
    }

    if (kind === 'decline') {
      const out = friendStore.outgoing[fromCircle];
      clearIncomingMsg();
      if (!out || !sameFriendPub(out.pub, fromPub)) return;
      delete friendStore.outgoing[fromCircle];
      saveFriendStore();
      scheduleFriendsMapRender();
      showToast('Заявка в друзья отклонена');
      return;
    }

    if (kind === 'cancel') {
      const inc = friendStore.incoming[fromId];
      clearIncomingMsg();
      if (!inc || inc.circle !== fromCircle || !sameFriendPub(inc.pub, fromPub)) return;
      delete friendStore.incoming[fromId];
      saveFriendStore();
      scheduleFriendsMapRender();
      showToast('Заявка отменена');
      return;
    }

    if (kind === 'remove') {
      const friend = friendStore.friends[fromId];
      clearIncomingMsg();
      if (!friend || friend.circle !== fromCircle || !sameFriendPub(friend.pub, fromPub)) return;
      delete friendStore.friends[fromId];
      mapPeers.delete(fromId);
      saveFriendStore();
      applyFriendsToNet();
      showToast('Пользователь удалил вас из друзей');
      logEvent('map', 'Пользователь удалил из друзей');
    }
  }

  function acceptFriend(deviceId) {
    const id = sanitizeFriendDeviceId(deviceId);
    const req = id ? friendStore.incoming[id] : null;
    if (!req) return false;
    if (!friendNet || !friendIdentity) { showToast('Сеть для друзей не настроена'); return false; }
    delete friendStore.incoming[id];
    addOrUpdateFriend({
      deviceId: req.deviceId, circle: req.circle, pub: req.pub, fingerprint: req.fingerprint,
      name: req.name, group: req.group, since: Date.now()
    });
    if (req.msgId) { try { friendNet.clearInbox(personalMapCircle(), req.msgId); } catch (e) {} }
    saveFriendStore();
    applyFriendsToNet();
    sendFriendMessage('accept', req.circle, req.pub, {}).then((ok) => {
      if (!ok) showToast('Не удалось отправить подтверждение — повторите при связи');
      scheduleFriendsMapRender();
    });
    showToast('Заявка принята');
    logEvent('map', 'Принял заявку в друзья');
    return true;
  }
  function rejectFriend(deviceId) {
    const id = sanitizeFriendDeviceId(deviceId);
    const req = id ? friendStore.incoming[id] : null;
    if (!req) return false;
    if (req.msgId && friendNet) { try { friendNet.clearInbox(personalMapCircle(), req.msgId); } catch (e) {} }
    delete friendStore.incoming[id];
    saveFriendStore();
    sendFriendMessage('decline', req.circle, req.pub, {});
    scheduleFriendsMapRender();
    showToast('Заявка отклонена');
    return true;
  }
  function cancelOutgoingRequest(circle) {
    const c = sanitizeMapCircle(circle);
    const out = c ? friendStore.outgoing[c] : null;
    if (!out) return false;
    delete friendStore.outgoing[c];
    saveFriendStore();
    if (friendNet) { try { friendNet.clearInbox(c, out.msgId); } catch (e) {} }
    sendFriendMessage('cancel', c, out.pub, {});
    scheduleFriendsMapRender();
    showToast('Заявка отменена');
    return true;
  }
  function removeFriend(deviceId) {
    const id = sanitizeFriendDeviceId(deviceId);
    const friend = id ? friendStore.friends[id] : null;
    if (!friend) return false;
    delete friendStore.friends[id];
    mapPeers.delete(id);
    saveFriendStore();
    applyFriendsToNet();
    sendFriendMessage('remove', friend.circle, friend.pub, {});
    // Стираем с брокера и его точку у нас, и нашу точку в его топике.
    const myId = sanitizeFriendDeviceId(getDeviceId());
    if (friendNet && myId) {
      try { friendNet.clearLocation(friend.circle, friend.deviceId, myId); } catch (e) {}
      try { friendNet.clearLocation(personalMapCircle(), myId, friend.deviceId); } catch (e) {}
    }
    scheduleFriendsMapRender();
    showToast('Удалено из друзей');
    logEvent('map', 'Удалил друга');
    return true;
  }

  function applyFriendLocationFromNet(snap, meta) {
    if (!snap || typeof snap !== 'object' || (snap.v !== undefined && snap.v !== 1)) return false;
    const ownerId = sanitizeFriendDeviceId(meta && meta.ownerId);
    const circle = sanitizeMapCircle(meta && meta.circle);
    const friend = ownerId ? friendStore.friends[ownerId] : null;
    if (!friend || friend.circle !== circle) return false;
    const id = String(snap.deviceId || '').slice(0, 64);
    if (!id || id !== ownerId || id === getDeviceId()) return false;
    if (snap.cleared === true) {
      if (mapPeers.delete(id)) { scheduleFriendsMapRender(); return true; }
      return false;
    }
    const prev = mapPeers.get(id);
    if (prev && (Number(prev.updatedAt) || 0) > (Number(snap.updatedAt) || 0)) return false;
    mapPeers.set(id, Object.assign({}, snap, { deviceId: id, circle }));
    scheduleFriendsMapRender();
    return true;
  }
  function mapPeerSnapshots() {
    const latest = new Map();
    mapPeers.forEach((p) => {
      if (!p || !p.deviceId || !friendStore.friends[p.deviceId]) return;
      const prev = latest.get(p.deviceId);
      if (!prev || (Number(p.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) latest.set(p.deviceId, p);
    });
    return [...latest.values()];
  }

  function friendShareOn(g) {
    if (!g || typeof g !== 'object') return false;
    if (g.share !== undefined) return g.share !== false;
    return g.enabled !== false;
  }
  function friendGeoNoPointReason(g) {
    if (!g || typeof g !== 'object') return 'нет данных о геолокации';
    if (g.perm === 'denied' || g.perm === 'prompt' || g.permGranted === false) return 'нет разрешения на геолокацию';
    if (g.lastError && g.lastError.text) return 'ошибка: ' + String(g.lastError.text).slice(0, 80);
    if (g.permGranted === true) return 'разрешение есть, точка ещё не получена';
    return 'точка ещё не определялась';
  }
  function readFriendGeoPoint(g) {
    if (!g || typeof g !== 'object') return null;
    const rawLat = g.lastLat, rawLon = g.lastLon;
    if (rawLat === null || rawLat === undefined || rawLat === '' || rawLon === null || rawLon === undefined || rawLon === '') return null;
    const lat = Number(rawLat), lon = Number(rawLon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    if (Math.abs(lat) < 1e-9 && Math.abs(lon) < 1e-9) return null;
    return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
  }
  function friendAgoText(ts, now) {
    if (!ts) return 'нет данных';
    const sec = Math.max(0, Math.round(((now || Date.now()) - ts) / 1000));
    if (sec < 60) return 'только что';
    const min = Math.round(sec / 60);
    if (min < 60) return min + ' ' + plural(min, ['минуту', 'минуты', 'минут']) + ' назад';
    const hrs = Math.round(min / 60);
    if (hrs < 24) return hrs + ' ' + plural(hrs, ['час', 'часа', 'часов']) + ' назад';
    const days = Math.round(hrs / 24);
    if (days < 30) return days + ' ' + plural(days, ['день', 'дня', 'дней']) + ' назад';
    try { return new Date(ts).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' }); } catch (e) { return ''; }
  }
  function friendDistanceMeters(lat1, lon1, lat2, lon2) {
    const a = [lat1, lon1, lat2, lon2].map(Number);
    if (!a.every(Number.isFinite)) return null;
    const R = 6371000;
    const toRad = (x) => x * Math.PI / 180;
    const dLat = toRad(a[2] - a[0]);
    const dLon = toRad(a[3] - a[1]);
    const s1 = Math.sin(dLat / 2), s2 = Math.sin(dLon / 2);
    const h = s1 * s1 + Math.cos(toRad(a[0])) * Math.cos(toRad(a[2])) * s2 * s2;
    return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
  }
  function friendDistText(d) {
    if (d == null || !Number.isFinite(Number(d))) return '';
    const m = Number(d);
    return m >= 1000 ? (m / 1000).toFixed(1).replace('.', ',') + ' км' : m + ' м';
  }
  function friendsMapDevices(now) {
    const ts = Number(now) || Date.now();
    const hasGeoZone = geoConfig.lat !== null && geoConfig.lat !== undefined && geoConfig.lon !== null && geoConfig.lon !== undefined;
    const myId = getDeviceId();
    const myPerm = geoEffectiveState();
    const selfGeo = {
      enabled: !!geoConfig.enabled,
      share: !!geoShare,
      lastLat: lastPos && geoShare ? lastPos.lat : undefined,
      lastLon: lastPos && geoShare ? lastPos.lon : undefined,
      lastAt: lastPos && geoShare ? lastPos.at : undefined,
      perm: myPerm,
      permGranted: myPerm === 'granted',
      lastError: geoLastError || undefined
    };
    const self = {
      deviceId: myId,
      name: profileNameValue(),
      group: profileGroupValue(),
      platform: window.ParyNative ? 'android' : 'web',
      updatedAt: ts,
      isMe: true,
      geo: selfGeo
    };
    const all = [self];
    mapPeerSnapshots().forEach((p) => { if (p && p.deviceId && p.deviceId !== myId) all.push(p); });
    const out = [];
    all.forEach((p) => {
      const g = p.geo && typeof p.geo === 'object' ? p.geo : null;
      if (!friendShareOn(g)) return;
      const pt = readFriendGeoPoint(g);
      const lastAt = Number(g.lastAt) || 0;
      const updatedAt = p.isMe ? ts : (Number(p.updatedAt) || 0);
      const online = p.isMe ? true : (ts - updatedAt < FRIENDS_ONLINE_MS);
      let distance = null;
      if (pt && hasGeoZone) {
        distance = friendDistanceMeters(pt.lat, pt.lon, geoConfig.lat, geoConfig.lon);
      }
      if (distance === null && pt && g.distance !== null && g.distance !== undefined && Number.isFinite(Number(g.distance))) {
        distance = Math.round(Number(g.distance));
      }
      let inside = null;
      if (pt) {
        if (distance !== null && hasGeoZone) inside = distance <= (Number(geoConfig.radius) || 300);
        else if (typeof g.inside === 'boolean') inside = g.inside;
      }
      const name = String(p.name || '').trim();
      const group = String(p.group || '').trim();
      const label = p.isMe
        ? (name ? name + ' (вы)' : 'Вы') + (group ? ' · ' + group : '')
        : (name && group ? name + ' · ' + group : (name || group || 'Без имени'));
      const stale = !p.isMe && (!online || !lastAt || ts - lastAt > FRIENDS_MAP_STALE_MS);
      out.push({
        deviceId: String(p.deviceId || ''),
        name, group, label, isMe: !!p.isMe,
        platform: p.platform === 'android' ? 'android' : 'web',
        online, updatedAt,
        hasPoint: !!pt, reason: pt ? '' : friendGeoNoPointReason(g),
        perm: g && g.perm ? String(g.perm) : '',
        permGranted: !!(g && g.permGranted === true),
        lat: pt ? pt.lat : null, lon: pt ? pt.lon : null, lastAt,
        distance, inside, stale
      });
    });
    out.sort((a, b) => (Number(b.isMe) - Number(a.isMe))
      || (Number(b.hasPoint) - Number(a.hasPoint))
      || (Number(b.online) - Number(a.online))
      || a.label.localeCompare(b.label, 'ru'));
    return out;
  }
  function friendsMapStats(now, precomputed) {
    const list = precomputed || friendsMapDevices(now);
    const totalPeers = 1 + mapPeerSnapshots().length;
    const onMap = list.filter((d) => d.hasPoint).length;
    return {
      totalPeers,
      enabled: list.length,
      onMap,
      noPoint: list.length - onMap,
      stale: list.filter((d) => d.hasPoint && d.stale).length,
      hidden: Math.max(0, totalPeers - list.length)
    };
  }
  function friendsMapRenderSig(devices) {
    return JSON.stringify([
      !!geoConfig.enabled, geoConfig.lat, geoConfig.lon, geoConfig.radius,
      devices.filter((d) => d.hasPoint).map((d) => [d.deviceId, d.lat, d.lon, d.label, d.name, d.group, d.inside, d.stale, d.isMe, d.online, d.lastAt, d.distance])
    ]);
  }
  function friendsMapPinIcon(d, L) {
    const cls = d.isMe ? 'is-me' : (d.stale ? 'is-stale' : (d.inside === true ? 'is-inside' : 'is-outside'));
    const initial = Array.from(d.name || (d.isMe ? 'Я' : d.group) || '?')[0] || '?';
    return L.divIcon({
      className: 'friends-map-marker',
      html: '<span class="friends-map-pin ' + cls + '"><span>' + esc(initial.toUpperCase()) + '</span></span>',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14]
    });
  }
  function friendsMapPopupHtml(d, ts) {
    const rows = [];
    rows.push('<strong>' + esc(d.name || (d.isMe ? 'Вы' : 'Без имени')) + (d.isMe ? ' <span class="friends-map-you">вы</span>' : '') + '</strong>');
    if (d.group) rows.push('<div>' + esc(d.group) + '</div>');
    rows.push('<div>' + (d.isMe ? '● вы на карте' : (d.online ? '● онлайн' : '○ ' + esc(friendAgoText(d.updatedAt, ts)))) + '</div>');
    let geoText;
    if (d.inside === true) geoText = 'Рядом с университетом';
    else if (d.inside === false) geoText = 'Далеко от университета';
    else geoText = 'Геозона не настроена';
    if (d.distance !== null) geoText += ' · ' + friendDistText(d.distance);
    rows.push('<div>📍 ' + esc(geoText) + '</div>');
    rows.push('<div>Точка: ' + esc(d.lastAt ? friendAgoText(d.lastAt, ts) : 'время неизвестно') + '</div>');
    const lat = encodeURIComponent(d.lat), lon = encodeURIComponent(d.lon);
    rows.push('<div><a href="https://www.openstreetmap.org/?mlat=' + lat + '&amp;mlon=' + lon + '#map=17/' + lat + '/' + lon + '" target="_blank" rel="noopener">Открыть в OpenStreetMap</a></div>');
    return '<div class="friends-map-popup">' + rows.join('') + '</div>';
  }
  function ensureFriendsMap() {
    if (friendsMap) return true;
    const el = $('friendsMap');
    const L = window.L;
    if (!el || !L || typeof L.map !== 'function' || typeof L.tileLayer !== 'function' || typeof L.marker !== 'function') return false;
    try {
      friendsMap = L.map(el, {
        zoomControl: true,
        attributionControl: true,
        minZoom: 8,
        maxZoom: 19,
        scrollWheelZoom: false
      });
      friendsMap.setView([FRIENDS_MAP_CENTER.lat, FRIENDS_MAP_CENTER.lon], FRIENDS_MAP_CENTER.zoom);
      const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        minZoom: 8,
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
      });
      if (typeof tiles.on === 'function') {
        tiles.on('tileload', () => {
          const wasFailed = friendsMapTileFailed;
          friendsMapTileLoaded = true;
          friendsMapTileFailed = false;
          if (wasFailed) renderFriendsMap();
        });
        tiles.on('tileerror', () => {
          if (friendsMapTileLoaded || friendsMapTileFailed) return;
          friendsMapTileFailed = true;
          const st = $('friendsMapStatus');
          if (st && !st.textContent.includes('Подложка OpenStreetMap не загрузилась')) {
            st.textContent = (st.textContent ? st.textContent + ' ' : '') + 'Подложка OpenStreetMap не загрузилась — проверьте интернет; метки и список работают.';
          }
        });
      }
      tiles.addTo(friendsMap);
      friendsOverlayLayer = L.layerGroup().addTo(friendsMap);
      friendsMarkersLayer = L.layerGroup().addTo(friendsMap);
      friendsMapMarkers = new Map();
      friendsMapSig = '';
      const city = L.marker([FRIENDS_MAP_CENTER.lat, FRIENDS_MAP_CENTER.lon], {
        icon: L.divIcon({ className: 'friends-map-city', iconSize: [8, 8], iconAnchor: [4, 4], html: '' }),
        interactive: false,
        zIndexOffset: -50
      });
      city.addTo(friendsMap);
      if (typeof city.bindTooltip === 'function') {
        city.bindTooltip('Алмалык', { permanent: true, direction: 'top', className: 'friends-map-city-tip', offset: [0, -6] });
      }
      return true;
    } catch (e) {
      friendsMap = null;
      friendsOverlayLayer = null;
      friendsMarkersLayer = null;
      friendsMapMarkers = new Map();
      friendsMapSig = '';
      return false;
    }
  }
  function drawFriendsMap(devices, ts) {
    if (!friendsMap || !friendsOverlayLayer || !friendsMarkersLayer) return false;
    const L = window.L;
    if (!L || typeof L.marker !== 'function') return false;
    friendsOverlayLayer.clearLayers();
    friendsMarkersLayer.clearLayers();
    friendsMapMarkers = new Map();
    if (geoConfigured() && geoConfig.enabled !== false) {
      if (typeof L.circle === 'function') {
        L.circle([geoConfig.lat, geoConfig.lon], {
          radius: Number(geoConfig.radius) || 300,
          color: '#4f46e5', weight: 2, fillColor: '#4f46e5', fillOpacity: 0.1, interactive: false
        }).addTo(friendsOverlayLayer);
      }
      const uni = L.marker([geoConfig.lat, geoConfig.lon], {
        icon: L.divIcon({
          className: 'friends-map-uni',
          iconSize: [30, 30], iconAnchor: [15, 15],
          html: '<span class="friends-map-uni-pin">🎓</span>'
        }),
        zIndexOffset: 200
      });
      uni.addTo(friendsOverlayLayer);
      if (typeof uni.bindTooltip === 'function') {
        uni.bindTooltip('Университет · радиус ' + (Number(geoConfig.radius) || 300) + ' м', { direction: 'top', offset: [0, -12] });
      }
    }
    devices.filter((d) => d.hasPoint).forEach((d) => {
      const marker = L.marker([d.lat, d.lon], {
        icon: friendsMapPinIcon(d, L),
        zIndexOffset: d.isMe ? 150 : (d.online ? 100 : 0)
      });
      marker.addTo(friendsMarkersLayer);
      if (typeof marker.bindPopup === 'function') marker.bindPopup(friendsMapPopupHtml(d, ts), { maxWidth: 270 });
      if (typeof marker.bindTooltip === 'function') marker.bindTooltip(esc(d.label), { direction: 'top', offset: [0, -14] });
      friendsMapMarkers.set(d.deviceId, marker);
    });
    return true;
  }
  function renderFriendsMapList(devices, ts) {
    const box = $('friendsMapList');
    if (!box) return;
    if (!devices.length) {
      setHtml(box, '<div class="empty"><div class="empty-emoji">🗺️</div><h3>Пока никого на карте</h3>'
        + '<p>Добавьте друга по ссылке и включите «Показывать моё местоположение на карте».</p></div>');
      return;
    }
    setHtml(box, devices.map((d) => {
      const badges = [];
      if (d.isMe) badges.push('<span class="pill pill-primary">вы</span>');
      badges.push(d.online
        ? '<span class="map-chip is-online">● онлайн</span>'
        : '<span class="map-chip">○ ' + esc(friendAgoText(d.updatedAt, ts)) + '</span>');
      if (!d.hasPoint) {
        badges.push('<span class="map-chip">точка не определена</span>');
      } else {
        if (d.stale) badges.push('<span class="map-chip">точка устарела</span>');
        if (d.inside === true) badges.push('<span class="map-chip is-near">📍 рядом</span>');
        else if (d.inside === false) badges.push('<span class="map-chip">📍 далеко</span>');
      }
      const pos = d.hasPoint
        ? '📍 ' + esc(d.lat.toFixed(5) + ', ' + d.lon.toFixed(5))
          + (d.distance !== null ? ' · ' + esc(friendDistText(d.distance)) + ' до университета' : '')
          + ' · точка ' + esc(d.lastAt ? friendAgoText(d.lastAt, ts) : 'без времени')
        : (d.reason === 'нет разрешения на геолокацию'
          ? 'Нет разрешения на геолокацию — откройте приложение и разрешите доступ.'
          : 'Координаты ещё не определены (' + esc(d.reason || 'точка ещё не определялась') + ').');
      const title = (d.name ? esc(d.name) : (d.isMe ? 'Вы' : 'Без имени'))
        + (d.group ? ' <span class="muted">· ' + esc(d.group) + '</span>' : '');
      return '<article class="map-person-card' + (d.isMe ? ' is-me' : '') + '">'
        + '<div class="map-person-head"><strong>' + title + '</strong><span class="map-person-badges">' + badges.join('') + '</span></div>'
        + '<p class="muted small map-person-pos">' + pos + '</p>'
        + (d.hasPoint ? '<div class="card-actions"><button type="button" class="btn btn-outline btn-sm" data-friend-focus="' + esc(d.deviceId) + '">Показать на карте</button></div>' : '')
        + '</article>';
    }).join(''));
  }
  function friendPersonTitle(rec) {
    const name = String(rec && rec.name || '').trim() || 'Без имени';
    const group = String(rec && rec.group || '').trim();
    return '<strong>' + esc(name) + '</strong>' + (group ? '<span class="muted small">' + esc(group) + '</span>' : '');
  }
  function renderFriendPanels() {
    const ts = Date.now();
    const incoming = Object.keys(friendStore.incoming).map((id) => friendStore.incoming[id])
      .filter(Boolean).sort((a, b) => (Number(b.receivedAt) || 0) - (Number(a.receivedAt) || 0));
    const reqCard = $('friendRequestsCard');
    if (reqCard) reqCard.hidden = !incoming.length;
    setText($('friendRequestsCount'), incoming.length ? '· ' + incoming.length : '');
    const reqBox = $('friendRequestsList');
    if (reqBox) {
      setHtml(reqBox, incoming.map((r) => '<article class="friend-item" data-friend-id="' + esc(r.deviceId) + '">'
        + '<div class="friend-item-info">' + friendPersonTitle(r)
        + '<span class="muted small">Заявка в друзья · ' + esc(friendAgoText(r.receivedAt, ts)) + '</span></div>'
        + '<div class="friend-item-actions">'
        + '<button type="button" class="btn btn-primary btn-sm" data-friend-accept="' + esc(r.deviceId) + '">Принять</button>'
        + '<button type="button" class="btn btn-outline btn-sm" data-friend-reject="' + esc(r.deviceId) + '">Отклонить</button>'
        + '</div></article>').join(''));
    }
    const mutual = Object.keys(friendStore.friends).map((id) => friendStore.friends[id])
      .filter(Boolean).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ru'));
    const outgoing = Object.keys(friendStore.outgoing).map((c) => friendStore.outgoing[c])
      .filter(Boolean).sort((a, b) => (Number(b.sentAt) || 0) - (Number(a.sentAt) || 0));
    setText($('friendListCount'), (mutual.length + outgoing.length) ? '· ' + (mutual.length + outgoing.length) : '');
    const listBox = $('friendList');
    if (!listBox) return;
    const items = [];
    mutual.forEach((f) => {
      items.push('<article class="friend-item is-mutual" data-friend-id="' + esc(f.deviceId) + '">'
        + '<div class="friend-item-info">' + friendPersonTitle(f)
        + '<span class="muted small">взаимный друг' + (f.since ? ' · с ' + esc(friendAgoText(f.since, ts).replace(/ назад$/, '')) : '') + '</span></div>'
        + '<div class="friend-item-actions"><button type="button" class="btn btn-danger-ghost btn-sm" data-friend-remove="' + esc(f.deviceId) + '">Удалить</button></div>'
        + '</article>');
    });
    outgoing.forEach((o) => {
      items.push('<article class="friend-item" data-friend-outgoing="' + esc(o.circle) + '">'
        + '<div class="friend-item-info"><strong>Заявка отправлена</strong>'
        + '<span class="muted small">Ожидает подтверждения · ' + esc(friendAgoText(o.sentAt, ts)) + '</span></div>'
        + '<div class="friend-item-actions"><button type="button" class="btn btn-outline btn-sm" data-friend-cancel="' + esc(o.circle) + '">Отменить</button></div>'
        + '</article>');
    });
    setHtml(listBox, items.length ? items.join('') : '<p class="muted small friend-list-empty">Пока нет друзей. Отправьте свою ссылку или добавьте друга по ссылке.</p>');
  }
  function renderFriendsMap() {
    const ts = Date.now();
    const devices = friendsMapDevices(ts);
    const stats = friendsMapStats(ts, devices);
    setText($('friendsMapCount'), devices.length ? '· ' + devices.length : '');
    const linkEl = $('mapShareLink');
    if (linkEl) {
      const link = mapShareLink();
      if (linkEl.value !== link) linkEl.value = link;
    }
    renderFriendPanels();
    const panel = typeof document.querySelector === 'function' ? document.querySelector('[data-tab="map"]') : null;
    const visible = !panel || !panel.hidden;
    let mapReady = !!friendsMap;
    if (visible) {
      const ready = ensureFriendsMap();
      if (!ready && !friendsMap) ensureLeafletLoaded();
      const fb = $('friendsMapFallback');
      const box = $('friendsMap');
      if (fb) {
        const loading = !ready && leafletLoading;
        if (typeof fb.querySelector === 'function') {
          setText(fb.querySelector('strong'), loading ? 'Загружаем карту…' : 'Карта не загрузилась');
          setText(fb.querySelector('span'), loading ? 'Это займёт мгновение — список друзей уже ниже.' : 'Координаты и список друзей — ниже.');
        }
        fb.hidden = ready;
      }
      if (box) box.hidden = !ready;
      mapReady = ready || !!friendsMap;
    }
    if (friendsMap) {
      const sig = friendsMapRenderSig(devices);
      if (sig !== friendsMapSig) {
        drawFriendsMap(devices, ts);
        friendsMapSig = sig;
      }
      mapReady = true;
    }
    let outside = 0;
    if (mapReady && friendsMap && typeof friendsMap.getBounds === 'function') {
      try {
        const bounds = friendsMap.getBounds();
        devices.forEach((d) => {
          if (d.hasPoint && bounds && typeof bounds.contains === 'function' && !bounds.contains([d.lat, d.lon])) outside++;
        });
      } catch (e) {}
    }
    const status = $('friendsMapStatus');
    if (status) {
      const parts = [];
      if (!stats.enabled) {
        parts.push('Пока никто не показывает местоположение.');
      } else {
        parts.push('На карте: ' + stats.onMap + ' из ' + stats.enabled + ' — взаимные друзья, у кого включён показ местоположения.');
        if (stats.noPoint) parts.push('Без точки: ' + stats.noPoint + ' (нет разрешения или координаты ещё не получены).');
      }
      if (stats.hidden) parts.push('Не показывают местоположение: ' + stats.hidden + '.');
      if (!mapNetAvailable()) parts.push('Сеть для карты друзей не настроена.');
      const netConnectedNow = friendNet ? (typeof friendNet.isConnected === 'function' ? friendNet.isConnected() : friendNetConnected) : false;
      if (friendNet && !netConnectedNow) parts.push('Нет связи с сетью — пробуем снова.');
      if (visible && !mapReady) {
        parts.push(leafletLoading ? 'Карта загружается…' : 'Карта не загрузилась — список и координаты ниже.');
      }
      if (visible && mapReady && friendsMapTileFailed) parts.push('Подложка OpenStreetMap не загрузилась — проверьте интернет; метки и список работают.');
      if (outside) parts.push('Вне видимой области карты: ' + outside + ' — нажмите «Показать всех».');
      setText(status, parts.join(' '));
    }
    renderFriendsMapList(devices, ts);
  }
  function scheduleFriendsMapRender() {
    if (friendsMapRenderTimer) { clearTimeout(friendsMapRenderTimer); friendsMapRenderTimer = null; }
    friendsMapRenderTimer = setTimeout(() => {
      friendsMapRenderTimer = null;
      renderFriendsMap();
    }, 150);
  }
  function friendsMapFitAll(animate) {
    if (!friendsMap && !ensureFriendsMap()) return false;
    const pts = [];
    if (geoConfigured()) pts.push([geoConfig.lat, geoConfig.lon]);
    friendsMapDevices(Date.now()).forEach((d) => { if (d.hasPoint) pts.push([d.lat, d.lon]); });
    if (!pts.length) {
      friendsMap.setView([FRIENDS_MAP_CENTER.lat, FRIENDS_MAP_CENTER.lon], FRIENDS_MAP_CENTER.zoom, { animate: !!animate });
      return false;
    }
    if (pts.length === 1) {
      friendsMap.setView(pts[0], 16, { animate: !!animate });
      return true;
    }
    const L = window.L;
    if (!L || typeof L.latLngBounds !== 'function') return false;
    const bounds = L.latLngBounds(pts).pad(0.25);
    friendsMap.fitBounds(bounds, { maxZoom: 16, animate: !!animate });
    return true;
  }
  function friendsMapCenterAlmalyk(animate) {
    if (!friendsMap && !ensureFriendsMap()) return false;
    friendsMap.setView([FRIENDS_MAP_CENTER.lat, FRIENDS_MAP_CENTER.lon], FRIENDS_MAP_CENTER.zoom, { animate: !!animate });
    return true;
  }
  function focusFriendsMapDevice(deviceId) {
    const id = String(deviceId || '');
    const d = friendsMapDevices(Date.now()).find((x) => x.deviceId === id && x.hasPoint);
    if (!d) return false;
    const panel = typeof document.querySelector === 'function' ? document.querySelector('[data-tab="map"]') : null;
    if ((panel && panel.hidden) || !friendsMap) {
      if (panel && panel.hidden) switchTab('map');
      else renderFriendsMap();
    }
    if (!friendsMap) {
      const status = $('friendsMapStatus');
      if (status) status.textContent = 'Карта не загрузилась — координаты: ' + d.lat.toFixed(5) + ', ' + d.lon.toFixed(5) + '.';
      return false;
    }
    try { friendsMap.setView([d.lat, d.lon], 16, { animate: true }); } catch (e) {}
    const marker = friendsMapMarkers.get(d.deviceId);
    if (marker && typeof marker.openPopup === 'function') {
      try { marker.openPopup(); } catch (e) {}
    }
    return true;
  }
  function mapShareLink() {
    // Личная ссылка: круг-приглашение + отпечаток публичного ключа устройства.
    // Круг и отпечаток кладём во фрагмент (#map=<circle>.<fp>): короткая ссылка
    // is.gd перенаправляет на сайт, а фрагмент браузер сохраняет при редиректе.
    const circle = personalMapCircle();
    const fp = friendIdentity && friendIdentity.fingerprint ? '.' + friendIdentity.fingerprint : '';
    return SHORT_SITE_URL + '#map=' + encodeURIComponent(circle + fp);
  }
  async function copyMapShareLink() {
    const link = mapShareLink();
    const linkEl = $('mapShareLink');
    if (linkEl) linkEl.value = link;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(link);
      } else {
        if (!linkEl) throw new Error('no link field');
        linkEl.focus(); linkEl.select();
        const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
        if (!ok) throw new Error('copy failed');
      }
      showToast('Ссылка для друзей скопирована');
    } catch (e) {
      if (linkEl) { linkEl.focus(); linkEl.select(); }
      showToast('Выделил ссылку — скопируйте её вручную');
    }
  }
  async function shareFriendsMap() {
    const link = mapShareLink();
    const linkEl = $('mapShareLink');
    if (linkEl) linkEl.value = link;
    logEvent('map', 'Поделился ссылкой для друзей');
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: 'Карта «Пары»', text: 'Добавь меня в друзья в «Парах»', url: link });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    await copyMapShareLink();
  }
  function handleFriendPanelClick(e) {
    const target = e && e.target;
    const find = (attr) => {
      if (!target || typeof target.closest !== 'function') return null;
      const btn = target.closest('[' + attr + ']');
      return btn && typeof btn.getAttribute === 'function' ? btn : null;
    };
    let btn = find('data-friend-accept');
    if (btn) { acceptFriend(btn.getAttribute('data-friend-accept')); return; }
    btn = find('data-friend-reject');
    if (btn) { rejectFriend(btn.getAttribute('data-friend-reject')); return; }
    btn = find('data-friend-remove');
    if (btn) { removeFriend(btn.getAttribute('data-friend-remove')); return; }
    btn = find('data-friend-cancel');
    if (btn) { cancelOutgoingRequest(btn.getAttribute('data-friend-cancel')); }
  }
  function setupFriendMap() {
    const linkEl = $('mapShareLink');
    if (linkEl) linkEl.value = mapShareLink();
    const shareBtn = $('mapShareBtn');
    if (shareBtn) shareBtn.addEventListener('click', () => { shareFriendsMap(); });
    const copyBtn = $('mapCopyBtn');
    if (copyBtn) copyBtn.addEventListener('click', () => { copyMapShareLink(); });
    const addBtn = $('friendAddBtn');
    if (addBtn) addBtn.addEventListener('click', () => {
      const input = $('friendAddInput');
      const raw = input ? input.value : '';
      if (addFriendByLink(raw, { manual: true })) {
        if (input) input.value = '';
      }
    });
    const addInput = $('friendAddInput');
    if (addInput) addInput.addEventListener('keydown', (e) => {
      if (e && e.key === 'Enter') {
        if (e.preventDefault) e.preventDefault();
        const ok = addFriendByLink(addInput.value, { manual: true });
        if (ok) addInput.value = '';
      }
    });
    const refreshBtn = $('friendsMapRefreshBtn');
    if (refreshBtn) refreshBtn.addEventListener('click', () => {
      publishNetSnapshot();
      publishMapSnapshot();
      publishFriendInvite();
      maybeRefreshGeo();
      if (!friendsMap && !leafletLoading) { leafletFailed = false; leafletFailedAt = 0; }
      ensureLeafletLoaded();
      renderFriendsMap();
      showToast('Карта обновлена');
    });
    const reqList = $('friendRequestsList');
    if (reqList) reqList.addEventListener('click', handleFriendPanelClick);
    const friendList = $('friendList');
    if (friendList) friendList.addEventListener('click', handleFriendPanelClick);
    const allBtn = $('friendsMapAllBtn');
    if (allBtn) allBtn.addEventListener('click', () => { friendsMapFitAll(true); renderFriendsMap(); });
    const centerBtn = $('friendsMapAlmalykBtn');
    if (centerBtn) centerBtn.addEventListener('click', () => { friendsMapCenterAlmalyk(true); renderFriendsMap(); });
    const list = $('friendsMapList');
    if (list) list.addEventListener('click', (e) => {
      const btn = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-friend-focus]') : null;
      if (btn && typeof btn.getAttribute === 'function') focusFriendsMapDevice(btn.getAttribute('data-friend-focus'));
    });
    // Списки и карта готовятся при первом открытии раздела «Карта» (см. renderTab).
    if (currentTab === 'map') renderFriendsMap();
  }

  // ---------------- UI-хелперы ----------------
  let toastTimer = null, bannerTimer = null;
  function showToast(message) {
    const el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    requestAnimationFrame(() => el.classList.add('show'));
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => { el.hidden = true; }, 220);
    }, 2600);
  }

  function openDialog(dlg) {
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else if (!dlg.open) {
      dlg.open = true;
    }
  }
  function closeDialog(dlg) {
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.open = false;
  }

  // ---------------- Навигация ----------------
  let selectedDay = dayIndex(new Date());
  let lastToday = toISODate(new Date());
  let currentTab = 'schedule';

  function switchTab(tab) {
    const prev = currentTab;
    currentTab = tab;
    if (prev !== tab && typeof logEvent === 'function') {
      const names = { schedule: 'Расписание', debts: 'Долги', teachers: 'Преподаватели', map: 'Карта', news: 'Новости' };
      logEvent('tab', `Открыл раздел «${names[tab] || tab}»`);
    }
    document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.dataset.tab !== tab; });
    document.querySelectorAll('.nav-btn').forEach((b) => {
      const on = b.dataset.nav === tab;
      b.classList.toggle('is-active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    const newsBtn = $('newsBtn');
    if (newsBtn) newsBtn.classList.toggle('is-active', tab === 'news');
    if (tab === 'news' && typeof markNewsRead === 'function') {
      markNewsRead();
      renderNews();
      tabDirty.news = false;
    }
    if (tab === 'map' && typeof renderFriendsMap === 'function') {
      // Карта и её тяжёлые списки готовятся только при первом открытии раздела.
      renderTab('map');
      if (friendsMap && typeof friendsMap.invalidateSize === 'function') {
        try { friendsMap.invalidateSize(); } catch (e) {}
        setTimeout(() => {
          if (!friendsMap || currentTab !== 'map') return;
          try { friendsMap.invalidateSize(); renderFriendsMap(); } catch (e) {}
        }, 60);
      }
    } else if (typeof renderTab === 'function' && tabDirty[tab]) {
      renderTab(tab);
    }
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.nav));
  });
  const newsNavBtn = $('newsBtn');
  if (newsNavBtn) newsNavBtn.addEventListener('click', () => switchTab('news'));

  // ---------------- Заголовок и чётность ----------------
  let headerSig = '';
  function updateHeader() {
    const now = new Date();
    const sig = toISODate(now) + '|' + state.parity;
    if (sig === headerSig) return;
    headerSig = sig;
    const text = now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
    setText($('todayLabel'), cap(text));
    document.querySelectorAll('.parity-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.parity === state.parity);
    });
  }
  document.querySelectorAll('.parity-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.parity = btn.dataset.parity === 'odd' ? 'odd' : 'even';
      saveState();
      updateHeader();
      renderSchedule();
      renderDebts();
    });
  });

  function parityMatches(c) {
    return c.parity === 'all' || c.parity === state.parity;
  }
  function classesForDay(day, useParity) {
    const sched = activeSchedule();
    return (sched.classes || [])
      .filter((c) => c.day === day && (!useParity || parityMatches(c)))
      .sort((a, b) => (timeToMin(a.start) || 0) - (timeToMin(b.start) || 0) || (timeToMin(a.end) || 0) - (timeToMin(b.end) || 0));
  }

  // ---------------- Рендер: расписание ----------------
  function renderScheduleSelect() {
    const sel = $('scheduleSelect');
    if (!sel) return;
    setHtml(sel, state.schedules.map((s) =>
      `<option value="${esc(s.id)}"${s.id === state.activeScheduleId ? ' selected' : ''}>${esc(s.name)}</option>`
    ).join(''));
  }

  function renderWeekdays() {
    const today = new Date();
    const todayIdx = dayIndex(today);
    const monday = addDays(today, -todayIdx);
    const strip = $('weekdayStrip');
    if (!strip) return;
    const hasByDay = [0, 0, 0, 0, 0, 0, 0];
    (activeSchedule().classes || []).forEach((c) => {
      if (c && c.day >= 0 && c.day <= 6 && parityMatches(c)) hasByDay[c.day] = 1;
    });
    setHtml(strip, Array.from({ length: 7 }, (_, i) => {
      const d = addDays(monday, i);
      const cls = [
        'weekday-btn',
        i === selectedDay ? 'is-selected' : '',
        i === todayIdx ? 'is-today' : '',
        hasByDay[i] ? 'has-classes' : ''
      ].filter(Boolean).join(' ');
      return `<button type="button" class="${cls}" data-day="${i}" role="tab" aria-selected="${i === selectedDay}">
        <span class="weekday-short">${DAY_SHORT[i]}</span>
        <span class="weekday-num">${d.getDate()}</span>
        <span class="weekday-dot" aria-hidden="true"></span>
      </button>`;
    }).join(''));
  }
  // Один делегированный обработчик на полосу дней: не создаём 7 слушателей при каждом рендере.
  const weekdayStripEl = $('weekdayStrip');
  if (weekdayStripEl) {
    weekdayStripEl.addEventListener('click', (e) => {
      const btn = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('.weekday-btn') : null;
      if (!btn) return;
      const day = Number(btn.dataset && btn.dataset.day);
      if (!Number.isInteger(day) || day < 0 || day > 6) return;
      if (selectedDay === day) return;
      selectedDay = day;
      renderSchedule();
    });
  }

  function classStatus(c, isToday, nowMin) {
    if (!isToday) return { cls: '', chip: '' };
    const s = timeToMin(c.start), e = timeToMin(c.end);
    if (s == null || e == null) return { cls: '', chip: '' };
    if (nowMin >= s && nowMin < e) return { cls: 'is-now', chip: 'Сейчас идёт' };
    if (nowMin >= e) return { cls: 'is-past', chip: 'Завершена' };
    return { cls: '', chip: '' };
  }

  let scheduleRenderSig = '';
  function scheduleTimeSig(todayIdx, nowMin) {
    if (selectedDay !== todayIdx) return '';
    return classesForDay(selectedDay, true).map((c) => {
      const st = classStatus(c, true, nowMin);
      let extra = st.chip || '';
      if (!st.cls && !extra) {
        const start = timeToMin(c.start);
        if (start != null && start > nowMin) extra = 'next:' + (start - nowMin);
      }
      return c.id + ':' + st.cls + ':' + extra;
    }).join('|');
  }

  function renderSchedule() {
    const today = new Date();
    const todayIdx = dayIndex(today);
    const nowMin = today.getHours() * 60 + today.getMinutes();
    const sched = activeSchedule();
    const classes = (sched && sched.classes) || [];
    // Полная пересборка DOM только когда изменились данные, день, чётность или
    // минутный статус пар («сейчас идёт», «через N мин»), а не каждые 30 секунд.
    const sig = toISODate(today) + '|' + selectedDay + '|' + state.parity + '|'
      + (sched && sched.id) + '|' + (sched && sched.name) + '|'
      + JSON.stringify(classes) + '|' + scheduleTimeSig(todayIdx, nowMin);
    if (sig === scheduleRenderSig) return;
    scheduleRenderSig = sig;

    renderScheduleSelect();
    renderWeekdays();

    const selDate = addDays(today, selectedDay - todayIdx);
    const isToday = selectedDay === todayIdx;

    $('dayHeading').textContent = isToday ? 'Сегодня' : cap(DAY_FULL[selectedDay]);
    $('daySub').textContent = selDate.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
    const badge = $('dayParityBadge');
    badge.textContent = state.parity === 'even' ? 'Чётная неделя' : 'Нечётная неделя';
    badge.className = 'pill ' + (state.parity === 'even' ? 'pill-success' : 'pill-warning pill-blink');

    const items = classesForDay(selectedDay, true);
    const list = $('classList');
    const empty = $('classEmpty');
    const addBtn = $('addClassBtn');

    // есть ли пары в этот день вообще (для другого типа чётности)
    const allDayItems = classesForDay(selectedDay, false);

    let nextMarked = false;
    setHtml(list, items.map((c) => {
      const st = classStatus(c, isToday, nowMin);
      let chipHtml = '';
      if (st.chip) {
        chipHtml = `<span class="status-chip ${st.cls === 'is-past' ? 'done' : ''}">${esc(st.chip)}</span>`;
      } else if (isToday && !st.cls) {
        const s = timeToMin(c.start);
        if (!nextMarked && s != null && s > nowMin) {
          nextMarked = true;
          const diff = s - nowMin;
          chipHtml = `<span class="status-chip">Через ${diff} мин</span>`;
        }
      }
      const badges = [];
      if (c.parity === 'even') badges.push('<span class="pill pill-success">Только чётная неделя</span>');
      if (c.parity === 'odd') badges.push('<span class="pill pill-warning pill-blink">Только нечётная неделя</span>');
      const meta = [];
      if (c.room) meta.push(`<span>Каб. ${esc(c.room)}</span>`);
      if (c.teacher) meta.push(`<span class="meta-text">${esc(c.teacher)}</span>`);
      return `<article class="class-card ${st.cls} ${c.parity === 'even' ? 'is-even' : c.parity === 'odd' ? 'is-odd' : ''}" data-id="${esc(c.id)}">
        <div class="class-time">
          <span class="start">${esc(c.start)}</span>
          <span class="end">до ${esc(c.end)}</span>
        </div>
        <div class="class-main">
          <div class="class-title-line">
            <div class="class-title">${esc(c.subject)}</div>
            ${chipHtml}
          </div>
          ${meta.length ? `<div class="class-meta">${meta.join('')}</div>` : ''}
          ${badges.length ? `<div class="class-badges">${badges.join('')}</div>` : ''}
          <div class="card-actions">
            <button type="button" class="icon-btn sm" data-action="edit-class" data-id="${esc(c.id)}" aria-label="Редактировать пару" title="Редактировать">✏️</button>
            <button type="button" class="icon-btn sm danger" data-action="delete-class" data-id="${esc(c.id)}" aria-label="Удалить пару" title="Удалить">🗑</button>
          </div>
        </div>
      </article>`;
    }).join(''));

    const hasItems = items.length > 0;
    list.hidden = !hasItems;
    empty.hidden = hasItems;
    addBtn.hidden = !hasItems;
    const scheduleHasClasses = (activeSchedule().classes || []).length > 0;
    const addScheduleAiBtn = $('addScheduleAiBtn');
    const addClassEmptyBtn = $('addClassEmptyBtn');
    if (addScheduleAiBtn) addScheduleAiBtn.hidden = scheduleHasClasses;
    if (addClassEmptyBtn) addClassEmptyBtn.hidden = false;
    if (!hasItems) {
      const h3 = empty.querySelector('h3');
      const p = empty.querySelector('p');
      if (!scheduleHasClasses) {
        h3.textContent = 'У вас пока нет расписания';
        p.textContent = 'Добавьте расписание с помощью ИИ-помощника или вручную.';
      } else if (allDayItems.length > 0) {
        h3.textContent = 'В эту неделю пар нет';
        p.textContent = 'Пары в эту неделю относятся к другой чётности — переключите неделю сверху.';
      } else {
        h3.textContent = isToday ? 'Сегодня пар нет' : 'На этот день пар нет';
        p.textContent = 'Пары есть в другие дни.';
      }
    }
  }

  // ---------------- Рендер: долги ----------------
  function deadlineInfo(deadline, status) {
    if (!deadline) return { text: 'Без дедлайна', cls: '' };
    const d = parseISODate(deadline);
    if (!d) return { text: 'Без дедлайна', cls: '' };
    const today = startOfDay(new Date());
    const diff = Math.round((d - today) / 86400000);
    const dateStr = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
    if (status === 'done') return { text: `Дедлайн ${dateStr}`, cls: '' };
    if (diff < 0) return { text: `Просрочено на ${-diff} ${plural(-diff, ['день', 'дня', 'дней'])} · ${dateStr}`, cls: 'overdue' };
    if (diff === 0) return { text: `Сдать сегодня · ${dateStr}`, cls: 'overdue' };
    if (diff === 1) return { text: `Завтра · ${dateStr}`, cls: 'soon' };
    if (diff <= 3) return { text: `Через ${diff} ${plural(diff, ['день', 'дня', 'дней'])} · ${dateStr}`, cls: 'soon' };
    return { text: `До ${dateStr} (${diff} ${plural(diff, ['день', 'дня', 'дней'])})`, cls: '' };
  }

  let debtsRenderSig = '';
  function renderDebts() {
    const today = startOfDay(new Date());
    const todayIso = toISODate(today);
    const sig = todayIso + '|' + JSON.stringify(state.debts);
    if (sig === debtsRenderSig) return;
    debtsRenderSig = sig;
    const open = state.debts.filter((d) => d.status !== 'done');
    const done = state.debts.filter((d) => d.status === 'done');
    const overdue = open.filter((d) => {
      const dt = parseISODate(d.deadline);
      return dt && dt < today;
    });
    setHtml($('debtStats'), `
      <div class="stat-card"><div class="stat-value">${open.length}</div><div class="stat-label">Открытых долгов</div></div>
      <div class="stat-card ${overdue.length ? 'danger' : ''}"><div class="stat-value">${overdue.length}</div><div class="stat-label">Просрочено</div></div>
      <div class="stat-card success"><div class="stat-value">${done.length}</div><div class="stat-label">Сдано</div></div>`);

    const openSorted = open.slice().sort((a, b) => {
      const ad = a.deadline || '9999-99-99', bd = b.deadline || '9999-99-99';
      return ad.localeCompare(bd) || a.subject.localeCompare(b.subject, 'ru');
    });
    const sorted = [...openSorted, ...done.slice().sort((a, b) => a.subject.localeCompare(b.subject, 'ru'))];

    const list = $('debtList');
    const empty = $('debtEmpty');
    list.hidden = sorted.length === 0;
    empty.hidden = sorted.length > 0;
    if (!sorted.length) { setHtml(list, ''); return; }

    setHtml(list, sorted.map((d) => {
      const info = deadlineInfo(d.deadline, d.status);
      const done = d.status === 'done';
      const meta = [];
      if (d.teacher) meta.push(`<span>👤 ${esc(d.teacher)}</span>`);
      if (d.deadline) meta.push(`<span class="debt-due ${info.cls}">${esc(info.text)}</span>`);
      else meta.push('<span>Без дедлайна</span>');
      return `<article class="debt-card ${done ? 'is-done' : ''}" data-id="${esc(d.id)}">
        <div class="debt-top">
          <div class="debt-main">
            <div class="debt-subject">${esc(d.subject)}</div>
            ${d.what ? `<div class="debt-what">${esc(d.what)}</div>` : ''}
          </div>
          <button type="button" class="debt-done-btn ${done ? 'is-done' : ''}" data-action="toggle-debt" data-id="${esc(d.id)}">
            ${done ? '✓ Сдано' : 'Отметить сданным'}
          </button>
        </div>
        ${meta.length ? `<div class="debt-meta">${meta.join('')}</div>` : ''}
        ${d.note ? `<div class="debt-note">${esc(d.note)}</div>` : ''}
        <div class="card-actions">
          <button type="button" class="icon-btn sm" data-action="edit-debt" data-id="${esc(d.id)}" aria-label="Редактировать долг" title="Редактировать">✏️</button>
          <button type="button" class="icon-btn sm danger" data-action="delete-debt" data-id="${esc(d.id)}" aria-label="Удалить долг" title="Удалить">🗑</button>
        </div>
      </article>`;
    }).join(''));
  }

  // ---------------- Рендер: преподаватели ----------------
  function renderTeacherSearchInput() {
    // фильтрация без перерисовки поля поиска
    renderTeachersList();
  }

  let teachersRenderSig = '';
  function renderTeachersList() {
    const list = $('teacherList');
    const empty = $('teacherEmpty');
    const searchEl = $('teacherSearch');
    const queryRaw = ((searchEl && searchEl.value) || '').trim();
    const query = queryRaw.toLowerCase();
    const todayIso = toISODate(new Date());
    const sig = todayIso + '|' + query + '|' + JSON.stringify(state.teachers);
    if (sig === teachersRenderSig) return;
    teachersRenderSig = sig;

    const teachers = state.teachers.slice().sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    const filtered = teachers.filter((t) => {
      if (!query) return true;
      return [t.name, t.room, t.phone].some((v) => String(v || '').toLowerCase().includes(query));
    });

    if (!filtered.length) {
      list.hidden = true;
      setHtml(list, '');
      empty.hidden = false;
      const h3 = empty.querySelector('h3');
      const p = empty.querySelector('p');
      const btn = $('addTeacherEmptyBtn');
      if (teachers.length && queryRaw) {
        h3.textContent = 'Ничего не найдено';
        p.textContent = `По запросу «${queryRaw}» преподавателей нет.`;
        btn.hidden = true;
      } else {
        h3.textContent = 'Преподавателей пока нет';
        p.textContent = 'Добавьте преподавателя: ФИО, кабинет и телефон — и отмечайте дни, когда он принимает.';
        btn.hidden = false;
      }
      return;
    }

    empty.hidden = true;
    list.hidden = false;

    setHtml(list, filtered.map((t) => {
      const initials = t.name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p.charAt(0).toUpperCase()).join('') || '👤';
      const tel = String(t.phone || '').replace(/[^\d+]/g, '');
      const presence = (t.presence || []).slice().sort((a, b) => a.date.localeCompare(b.date));
      const presentHtml = presence.map((p) => {
        const time = p.start ? `${p.start}${p.end ? '–' + p.end : ''}` : '';
        const cls = p.date === todayIso ? 'is-today' : (p.date < todayIso ? 'is-past' : '');
        return `<span class="presence-chip ${cls}" title="День приёма">📅 ${esc(fmtShortDate(p.date))}${time ? ` <span class="presence-time">${esc(time)}</span>` : ''}</span>`;
      }).join('');
      return `<article class="teacher-card" data-id="${esc(t.id)}">
        <div class="avatar" aria-hidden="true">${esc(initials)}</div>
        <div class="teacher-main">
          <div class="teacher-name">${esc(t.name)}</div>
          <div class="teacher-fields">
            ${t.room ? `<span class="room-line">🚪 Кабинет ${esc(t.room)}</span>` : ''}
            ${t.phone ? `<span>☎️ <a href="tel:${esc(tel)}">${esc(t.phone)}</a></span>` : ''}
          </div>
          ${t.note ? `<div class="teacher-note">${esc(t.note)}</div>` : ''}
          ${presentHtml ? `<div class="presence-list">${presentHtml}</div>` : '<div class="muted small" style="margin-top:8px">Дни приёма не указаны</div>'}
          <div class="card-actions">
            <button type="button" class="icon-btn sm" data-action="edit-teacher" data-id="${esc(t.id)}" aria-label="Редактировать преподавателя" title="Редактировать">✏️</button>
            <button type="button" class="icon-btn sm danger" data-action="delete-teacher" data-id="${esc(t.id)}" aria-label="Удалить преподавателя" title="Удалить">🗑</button>
          </div>
        </div>
      </article>`;
    }).join(''));
  }

  let teacherDatalistSig = '';
  function renderTeacherDatalist() {
    const box = $('teacherNames');
    if (!box) return;
    const sig = JSON.stringify(state.teachers.map((t) => t.name));
    if (sig === teacherDatalistSig) return;
    teacherDatalistSig = sig;
    setHtml(box, state.teachers
      .slice().sort((a, b) => a.name.localeCompare(b.name, 'ru'))
      .map((t) => `<option value="${esc(t.name)}"></option>`).join(''));
  }

  function applyUiScale() {
    // Интерфейс всегда занимает весь экран в масштабе 100%: CSS-zoom на html
    // раньше сдвигал и «качал» вёрстку, поэтому больше его не применяем.
    const scale = clampInt(state.uiScale, 80, 130, 100);
    const root = document.documentElement;
    if (root && root.style) {
      root.style.zoom = '';
      if (typeof root.style.removeProperty === 'function') root.style.removeProperty('zoom');
    }
    const label = $('uiScaleValue');
    if (label) label.textContent = scale + '%';
    const range = $('uiScaleRange');
    if (range && String(range.value) !== String(scale)) range.value = String(scale);
  }

  // Каждый раздел перерисовывается только когда он видим (или когда его данные
  // изменились): при запуске не тратим время на скрытые «Долги», «Преподаватели»,
  // «Новости» и «Карту». При переключении вкладки dirty-флаг вызывает отложенный рендер.
  const tabDirty = { schedule: true, debts: true, teachers: true, news: true, map: true };
  function renderTab(tab) {
    if (tab === 'schedule') {
      renderSchedule();
    } else if (tab === 'debts') {
      renderDebts();
    } else if (tab === 'teachers') {
      renderTeachersList();
      renderTeacherDatalist();
    } else if (tab === 'news') {
      renderNews();
      updateNewsBadge();
    } else if (tab === 'map') {
      renderFriendsMap();
    }
    tabDirty[tab] = false;
  }
  function markAllTabsDirty() {
    tabDirty.schedule = true;
    tabDirty.debts = true;
    tabDirty.teachers = true;
    tabDirty.news = true;
    tabDirty.map = true;
  }
  function renderAll() {
    applyUiScale();
    updateHeader();
    renderTeacherDatalist();
    updateNewsBadge();
    markAllTabsDirty();
    renderTab(currentTab);
  }

  // ---------------- Диалог: пара ----------------
  function openClassDialog(id) {
    const schedule = activeSchedule();
    const item = id ? schedule.classes.find((c) => c.id === id) : null;
    $('classDialogTitle').textContent = item ? 'Редактировать пару' : 'Добавить пару';
    $('classId').value = item ? item.id : '';
    $('classSubject').value = item ? item.subject : '';
    $('classDay').innerHTML = DAY_SHORT.map((d, i) => `<option value="${i}">${cap(DAY_FULL[i])}</option>`).join('');
    $('classDay').value = item ? String(item.day) : String(selectedDay);
    $('classStart').value = item ? item.start : '09:00';
    $('classEnd').value = item ? item.end : '10:30';
    $('classRoom').value = item ? item.room : '';
    $('classTeacher').value = item ? item.teacher : '';
    $('classParity').value = item ? item.parity : 'all';
    hideError('classError');
    renderTeacherDatalist();
    openDialog($('classDialog'));
    setTimeout(() => { try { $('classSubject').focus(); } catch (e) {} }, 50);
  }

  $('classForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const subject = $('classSubject').value.trim();
    const start = $('classStart').value;
    const end = $('classEnd').value;
    const day = clampInt($('classDay').value, 0, 6, 0);
    const sm = timeToMin(start), em = timeToMin(end);
    if (!subject) return showError('classError', 'Укажите название предмета.');
    if (sm == null || em == null) return showError('classError', 'Укажите время начала и конца пары.');
    if (em <= sm) return showError('classError', 'Время конца должно быть позже времени начала.');

    const data = {
      subject,
      day,
      start,
      end,
      room: $('classRoom').value.trim(),
      teacher: $('classTeacher').value.trim(),
      parity: ['all', 'even', 'odd'].includes($('classParity').value) ? $('classParity').value : 'all'
    };
    const id = $('classId').value;
    const schedule = activeSchedule();
    if (id) {
      const item = schedule.classes.find((c) => c.id === id);
      if (item) Object.assign(item, data);
    } else {
      schedule.classes.push({ id: uid(), ...data });
    }
    saveState();
    logEvent(id ? 'class_edit' : 'class_add', `${id ? 'Изменил' : 'Добавил'} пару: ${subject} (${DAY_SHORT[day]} ${start})`);
    selectedDay = day;
    closeDialog($('classDialog'));
    renderSchedule();
    renderTeacherDatalist();
    showToast(id ? 'Пара обновлена' : 'Пара добавлена');
  });

  $('addClassBtn').addEventListener('click', () => openClassDialog(null));
  $('addClassEmptyBtn').addEventListener('click', () => openClassDialog(null));
  $('classList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const schedule = activeSchedule();
    if (btn.dataset.action === 'edit-class') {
      openClassDialog(id);
    } else if (btn.dataset.action === 'delete-class') {
      const item = schedule.classes.find((c) => c.id === id);
      if (!item) return;
      if (confirm(`Удалить пару «${item.subject}»?`)) {
        schedule.classes = schedule.classes.filter((c) => c.id !== id);
        saveState();
        logEvent('class_delete', `Удалил пару: ${item.subject}`);
        renderSchedule();
        showToast('Пара удалена');
      }
    }
  });

  // ---------------- Диалог: долг ----------------
  function openDebtDialog(id) {
    const item = id ? state.debts.find((d) => d.id === id) : null;
    $('debtDialogTitle').textContent = item ? 'Редактировать долг' : 'Добавить долг';
    $('debtId').value = item ? item.id : '';
    $('debtSubject').value = item ? item.subject : '';
    $('debtTeacher').value = item ? item.teacher : '';
    $('debtWhat').value = item ? item.what : '';
    $('debtDeadline').value = item ? item.deadline : '';
    $('debtNote').value = item ? item.note : '';
    $('debtStatus').value = item ? item.status : 'open';
    hideError('debtError');
    renderTeacherDatalist();
    openDialog($('debtDialog'));
    setTimeout(() => { try { $('debtSubject').focus(); } catch (e) {} }, 50);
  }

  $('debtForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const subject = $('debtSubject').value.trim();
    if (!subject) return showError('debtError', 'Укажите предмет.');
    const data = {
      subject,
      teacher: $('debtTeacher').value.trim(),
      what: $('debtWhat').value.trim(),
      deadline: $('debtDeadline').value || '',
      note: $('debtNote').value.trim(),
      status: $('debtStatus').value === 'done' ? 'done' : 'open'
    };
    const id = $('debtId').value;
    if (id) {
      const item = state.debts.find((d) => d.id === id);
      if (item) Object.assign(item, data);
    } else {
      state.debts.push({ id: uid(), ...data });
    }
    saveState();
    logEvent(id ? 'debt_edit' : 'debt_add', `${id ? 'Изменил' : 'Добавил'} долг: ${subject}`);
    closeDialog($('debtDialog'));
    renderDebts();
    showToast(id ? 'Долг обновлён' : 'Долг добавлен');
  });

  $('addDebtBtn').addEventListener('click', () => openDebtDialog(null));
  $('addDebtEmptyBtn').addEventListener('click', () => openDebtDialog(null));
  $('debtList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const item = state.debts.find((d) => d.id === id);
    if (!item) return;
    if (btn.dataset.action === 'toggle-debt') {
      item.status = item.status === 'done' ? 'open' : 'done';
      saveState();
      logEvent('debt_toggle', `${item.status === 'done' ? 'Сдал' : 'Вернул в работу'} долг: ${item.subject}`);
      renderDebts();
    } else if (btn.dataset.action === 'edit-debt') {
      openDebtDialog(id);
    } else if (btn.dataset.action === 'delete-debt') {
      if (confirm(`Удалить долг «${item.subject}»?`)) {
        state.debts = state.debts.filter((d) => d.id !== id);
        saveState();
        logEvent('debt_delete', `Удалил долг: ${item.subject}`);
        renderDebts();
        showToast('Долг удалён');
      }
    }
  });

  // ---------------- Диалог: преподаватель ----------------
  function makePresenceRow(p) {
    const row = document.createElement('div');
    row.className = 'presence-row';
    row.innerHTML = `
      <input type="date" class="presence-date" aria-label="Дата приёма" value="${esc(p && p.date || '')}">
      <input type="time" class="presence-start" aria-label="Время с" value="${esc(p && p.start || '')}">
      <input type="time" class="presence-end" aria-label="Время до" value="${esc(p && p.end || '')}">
      <button type="button" class="icon-btn sm danger remove-presence" aria-label="Удалить дату" title="Удалить">✕</button>`;
    row.querySelector('.remove-presence').addEventListener('click', () => {
      row.remove();
      updatePresenceHint();
    });
    return row;
  }
  function updatePresenceHint() {
    const count = $('presenceRows').children.length;
    $('presenceHint').textContent = '';
  }
  function openTeacherDialog(id) {
    const item = id ? state.teachers.find((t) => t.id === id) : null;
    $('teacherDialogTitle').textContent = item ? 'Редактировать преподавателя' : 'Добавить преподавателя';
    $('teacherId').value = item ? item.id : '';
    $('teacherName').value = item ? item.name : '';
    $('teacherRoom').value = item ? item.room : '';
    $('teacherPhone').value = item ? item.phone : '';
    $('teacherNote').value = item ? item.note : '';
    const rows = $('presenceRows');
    rows.innerHTML = '';
    (item ? item.presence : []).forEach((p) => rows.appendChild(makePresenceRow(p)));
    updatePresenceHint();
    hideError('teacherError');
    openDialog($('teacherDialog'));
    setTimeout(() => { try { $('teacherName').focus(); } catch (e) {} }, 50);
  }
  $('addPresenceBtn').addEventListener('click', () => {
    const row = makePresenceRow(null);
    $('presenceRows').appendChild(row);
    updatePresenceHint();
    const dateInput = row.querySelector('.presence-date');
    try { dateInput.focus(); } catch (e) {}
  });

  $('teacherForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('teacherName').value.trim();
    if (!name) return showError('teacherError', 'Укажите ФИО преподавателя.');
    const presence = [];
    for (const row of $('presenceRows').children) {
      const date = row.querySelector('.presence-date').value;
      const start = row.querySelector('.presence-start').value;
      const end = row.querySelector('.presence-end').value;
      if (!date) {
        if (start || end) return showError('teacherError', 'В строке приёма не указана дата.');
        continue;
      }
      const sm = timeToMin(start), em = timeToMin(end);
      if (start && end && sm != null && em != null && em <= sm) {
        return showError('teacherError', 'В дне приёма время «до» должно быть позже времени «с».');
      }
      if (!parseISODate(date)) return showError('teacherError', 'Некорректная дата приёма.');
      presence.push({ id: uid(), date, start: start || '', end: end || '' });
    }
    const data = {
      name,
      room: $('teacherRoom').value.trim(),
      phone: $('teacherPhone').value.trim(),
      note: $('teacherNote').value.trim(),
      presence
    };
    const id = $('teacherId').value;
    if (id) {
      const item = state.teachers.find((t) => t.id === id);
      if (item) Object.assign(item, data);
    } else {
      state.teachers.push({ id: uid(), ...data });
    }
    saveState();
    logEvent(id ? 'teacher_edit' : 'teacher_add', `${id ? 'Изменил' : 'Добавил'} преподавателя: ${name}`);
    closeDialog($('teacherDialog'));
    renderTeachersList();
    renderTeacherDatalist();
    showToast(id ? 'Преподаватель обновлён' : 'Преподаватель добавлен');
  });

  $('addTeacherBtn').addEventListener('click', () => openTeacherDialog(null));
  $('addTeacherEmptyBtn').addEventListener('click', () => openTeacherDialog(null));
  // Поиск перерисовывает список не чаще одного раза за кадр — ввод не «подвисает».
  let teacherSearchPending = false;
  function scheduleTeacherListRender() {
    if (teacherSearchPending) return;
    teacherSearchPending = true;
    const run = () => { teacherSearchPending = false; renderTeachersList(); };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(run);
    else run();
  }
  $('teacherSearch').addEventListener('input', scheduleTeacherListRender);
  $('teacherList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const item = state.teachers.find((t) => t.id === id);
    if (!item) return;
    if (btn.dataset.action === 'edit-teacher') openTeacherDialog(id);
    else if (btn.dataset.action === 'delete-teacher') {
      if (confirm(`Удалить преподавателя «${item.name}»? Пары и долги останутся без изменений.`)) {
        state.teachers = state.teachers.filter((t) => t.id !== id);
        saveState();
        logEvent('teacher_delete', `Удалил преподавателя: ${item.name}`);
        renderTeachersList();
        renderTeacherDatalist();
        showToast('Преподаватель удалён');
      }
    }
  });

  // ---------------- Расписания (создать / переименовать / удалить) ----------------
  function openScheduleDialog(mode, id) {
    const s = id ? state.schedules.find((x) => x.id === id) : null;
    $('scheduleDialogTitle').textContent = mode === 'rename' ? 'Переименовать расписание' : 'Новое расписание';
    $('scheduleId').value = mode === 'rename' && s ? s.id : '';
    $('scheduleNameInput').value = mode === 'rename' && s ? s.name : '';
    hideError('scheduleError');
    openDialog($('scheduleDialog'));
    setTimeout(() => { try { $('scheduleNameInput').focus(); } catch (e) {} }, 50);
  }
  $('scheduleForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('scheduleNameInput').value.trim();
    if (!name) return showError('scheduleError', 'Укажите название расписания.');
    const id = $('scheduleId').value;
    if (id) {
      const s = state.schedules.find((x) => x.id === id);
      if (s) s.name = name;
    } else {
      const s = newSchedule(name);
      state.schedules.push(s);
      state.activeScheduleId = s.id;
    }
    saveState();
    logEvent(id ? 'schedule_rename' : 'schedule_add', `${id ? 'Переименовал' : 'Создал'} расписание: ${name}`);
    closeDialog($('scheduleDialog'));
    renderSchedule();
    showToast(id ? 'Расписание переименовано' : 'Расписание создано');
  });
  $('newScheduleBtn').addEventListener('click', () => openScheduleDialog('new'));
  $('scheduleSelect').addEventListener('change', (e) => {
    state.activeScheduleId = e.target.value;
    saveState();
    logEvent('schedule_switch', `Выбрал расписание: ${activeSchedule() ? activeSchedule().name : ''}`);
    renderSchedule();
  });
  $('scheduleMenuBtn').addEventListener('click', () => openDialog($('scheduleMenuDialog')));
  $('renameScheduleBtn').addEventListener('click', () => {
    const id = state.activeScheduleId;
    closeDialog($('scheduleMenuDialog'));
    openScheduleDialog('rename', id);
  });
  $('deleteScheduleBtn').addEventListener('click', () => {
    if (state.schedules.length <= 1) {
      showToast('Нельзя удалить единственное расписание');
      return;
    }
    const s = activeSchedule();
    if (confirm(`Удалить расписание «${s.name}»? Пары этого расписания будут удалены.`)) {
      state.schedules = state.schedules.filter((x) => x.id !== s.id);
      state.activeScheduleId = state.schedules[0].id;
      saveState();
      logEvent('schedule_delete', `Удалил расписание: ${s.name}`);
      closeDialog($('scheduleMenuDialog'));
      renderSchedule();
      showToast('Расписание удалено');
    }
  });

  // ---------------- Шаринг / экспорт / импорт ----------------
  // Компактный формат ссылки (v: 2): классы — короткие массивы, время — минуты,
  // преподаватели без дней приёма/кабинета не дублируются (они и так есть в парах).
  // Понимает и старый формат v: 1 (объекты), чтобы прежние ссылки не ломались.
  function shareSignature(classes) {
    let h = 2166136261;
    const push = (str) => {
      const text = String(str || '');
      for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
    };
    (classes || []).forEach((c) => {
      push([c.subject, c.day, c.start, c.end, c.room || '', c.teacher || '', c.parity || 'all'].join('|'));
    });
    return (h >>> 0).toString(36);
  }

  function buildSharePayload() {
    const sched = activeSchedule();
    const classes = (sched.classes || []).map((c) => [
      c.subject,
      c.day,
      Number.isFinite(timeToMin(c.start)) ? timeToMin(c.start) : 540,
      Number.isFinite(timeToMin(c.end)) ? timeToMin(c.end) : 630,
      c.room || '',
      c.teacher || '',
      c.parity === 'even' ? 1 : c.parity === 'odd' ? 2 : 0
    ]);
    const referenced = new Set(classes.map((c) => norm(c[5])).filter(Boolean));
    const teachers = state.teachers
      .filter((t) => {
        const hasPresence = !!(t.presence && t.presence.length);
        return hasPresence || (referenced.has(norm(t.name)) && !!t.room);
      })
      .map((t) => [
        t.name,
        t.room || '',
        (t.presence || []).map((p) => [p.date, p.start || '', p.end || ''])
      ]);
    const payload = { v: 3, k: 'pary-share' };
    const preset = presetData();
    let presetShare = false;
    if (preset && Array.isArray(preset.classes) && preset.classes.length === classes.length) {
      const presetClasses = preset.classes.map((c) => normalizeClass(c));
      const same = presetClasses.every((c, i) => {
        const a = classes[i];
        return a[0] === c.subject && a[1] === c.day &&
          a[2] === timeToMin(c.start) && a[3] === timeToMin(c.end) &&
          a[4] === c.room && a[5] === c.teacher && a[6] === (c.parity === 'even' ? 1 : c.parity === 'odd' ? 2 : 0);
      });
      if (same) {
        presetShare = true;
        payload.p = presetVersion();
        payload.ph = shareSignature(presetClasses);
        if (sched.name !== String(preset.scheduleName || '')) payload.n = sched.name;
      }
    }
    if (!presetShare) {
      payload.n = sched.name;
      payload.c = classes;
    }
    if (teachers.length) payload.t = teachers;
    return payload;
  }

  function minToTime(min) {
    const n = Number(min);
    if (!Number.isFinite(n) || n < 0 || n >= 1440) return '';
    return pad2(Math.floor(n / 60)) + ':' + pad2(Math.floor(n % 60));
  }

  function validateSharePayload(payload) {
    if (!payload || typeof payload !== 'object') return null;
    if (payload.k !== 'pary-share') return null;
    const classes = [];
    let presetName = '';
    if (!Array.isArray(payload.c) && payload.p) {
      const preset = presetData();
      if (!preset || Number(payload.p) !== presetVersion()) return null;
      const presetClasses = preset.classes.map((c) => normalizeClass(c));
      if (payload.ph && payload.ph !== shareSignature(presetClasses)) return null;
      presetClasses.forEach((c) => classes.push({ ...c, id: uid() }));
      presetName = String(preset.scheduleName || '').trim();
    } else if (Array.isArray(payload.c)) {
      for (const c of payload.c) {
      let subject = '', day = 0, start = '09:00', end = '10:30', room = '', teacher = '', parity = 'all';
      if (Array.isArray(c)) {
        subject = String(c[0] || '').trim();
        day = clampInt(c[1], 0,6, 0);
        const a = minToTime(c[2]);
        const b = minToTime(c[3]);
        if (!a || !b) continue;
        start = a; end = b;
        room = String(c[4] || '').trim();
        teacher = String(c[5] || '').trim();
        parity = c[6] === 1 ? 'even' : c[6] === 2 ? 'odd' : 'all';
      } else if (c && typeof c === 'object') {
        subject = String(c.s || '').trim();
        day = clampInt(c.d, 0, 6, 0);
        start = /^\d{2}:\d{2}$/.test(c.a) ? c.a : '09:00';
        end = /^\d{2}:\d{2}$/.test(c.b) ? c.b : '10:30';
        room = String(c.r || '').trim();
        teacher = String(c.t || '').trim();
        parity = ['all', 'even', 'odd'].includes(c.p) ? c.p : 'all';
      } else {
        continue;
      }
      if (!subject) continue;
      classes.push({
        id: uid(),
        subject: subject.slice(0, 200),
        day,
        start,
        end,
        room: room.slice(0, 80),
        teacher: teacher.slice(0, 160),
        parity
      });
      }
    } else {
      return null;
    }

    const byName = new Map();
    const addPresence = (t, p) => {
      if (!p.date) return;
      const dup = t.presence.some((x) => x.date === p.date && (x.start || '') === (p.start || '') && (x.end || '') === (p.end || ''));
      if (!dup) t.presence.push({ id: uid(), date: p.date, start: p.start || '', end: p.end || '' });
    };
    const addTeacher = (name, room, presence) => {
      const key = norm(name);
      if (!key) return null;
      let t = byName.get(key);
      if (!t) {
        t = { name, room: room || '', presence: [] };
        byName.set(key, t);
      } else if (!t.room && room) {
        t.room = room;
      }
      (presence || []).forEach((p) => addPresence(t, p));
      return t;
    };

    if (Array.isArray(payload.t)) {
      for (const t of payload.t) {
        if (Array.isArray(t)) {
          const name = String(t[0] || '').trim().slice(0, 160);
          if (!name) continue;
          const presence = Array.isArray(t[2]) ? t[2].map((p) => {
            const raw = Array.isArray(p) ? p : [];
            return {
              date: /^\d{4}-\d{2}-\d{2}$/.test(raw[0]) ? raw[0] : '',
              start: /^\d{2}:\d{2}$/.test(raw[1]) ? raw[1] : '',
              end: /^\d{2}:\d{2}$/.test(raw[2]) ? raw[2] : ''
            };
          }).filter((p) => p.date) : [];
          addTeacher(name, String(t[1] || '').trim().slice(0, 80), presence);
        } else if (t && typeof t === 'object') {
          const name = String(t.n || '').trim().slice(0, 160);
          if (!name) continue;
          const presence = Array.isArray(t.d) ? t.d.map((p) => ({
            date: /^\d{4}-\d{2}-\d{2}$/.test(p && p.d) ? p.d : '',
            start: /^\d{2}:\d{2}$/.test(p && p.a) ? p.a : '',
            end: /^\d{2}:\d{2}$/.test(p && p.b) ? p.b : ''
          })).filter((p) => p.date) : [];
          addTeacher(name, String(t.r || '').trim().slice(0, 80), presence);
        }
      }
    }
    // Преподаватели из пар, которых не было в таблице t, всё равно попадают в справочник
    for (const c of classes) {
      if (c.teacher && !byName.has(norm(c.teacher))) addTeacher(c.teacher, '', []);
    }
    const teachers = [...byName.values()];
    const name = String(payload.name || payload.n || presetName || '').trim().slice(0, 80) || 'Поделённое расписание';
    return { name, classes, teachers };
  }

  function bytesToB64url(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }
  function b64urlToBytes(str) {
    const clean = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = clean + '='.repeat((4 - clean.length % 4) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  async function deflateRaw(bytes) {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  }
  async function inflateRaw(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  }
  async function encodeSharePayload(payload) {
    const json = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(json);
    let code;
    if (typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined') {
      try {
        const comp = await deflateRaw(bytes);
        code = 'z' + bytesToB64url(comp);
      } catch (e) {
        code = 'j' + bytesToB64url(bytes);
      }
    } else {
      code = 'j' + bytesToB64url(bytes);
    }
    return SHORT_SITE_URL + '#s=' + code;
  }
  async function decodeShareCode(code) {
    if (!code || code.length < 2) throw new Error('empty');
    const flag = code[0];
    let bytes = b64urlToBytes(code.slice(1));
    if (flag === 'z') {
      if (typeof DecompressionStream === 'undefined') throw new Error('no decompression');
      bytes = await inflateRaw(bytes);
    } else if (flag !== 'j') {
      throw new Error('bad format');
    }
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json);
  }
  function clearHashQuietly() {
    try {
      history.replaceState(null, '', location.href.split('#')[0]);
    } catch (e) {
      try { location.hash = ''; } catch (e2) {}
    }
  }
  function safeFileName(name) {
    return String(name || 'raspisanie').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'raspisanie';
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
  function downloadShareJson() {
    const payload = buildSharePayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    downloadBlob(blob, `raspisanie-${safeFileName(payload.name)}.json`);
    showToast('JSON скачан');
  }

  let pendingShare = null;

  function summarizePayload(clean) {
    const presenceCount = clean.teachers.reduce((n, t) => n + t.presence.length, 0);
    return {
      classes: clean.classes.length,
      teachers: clean.teachers.length,
      presence: presenceCount
    };
  }

  function showSharePreview(payload) {
    const clean = validateSharePayload(payload);
    if (!clean) {
      showToast('Не удалось прочитать расписание из ссылки или файла');
      return;
    }
    pendingShare = payload;
    const sum = summarizePayload(clean);
    $('previewShareInfo').innerHTML = `
      <strong>${esc(clean.name)}</strong>
      <div>Пар: <b>${sum.classes}</b></div>
      <div>Преподавателей: <b>${sum.teachers}</b> · дней приёма: <b>${sum.presence}</b></div>
      ${sum.classes ? `<ul>${clean.classes.slice(0, 5).map((c) => `<li>${DAY_SHORT[c.day]} ${esc(c.start)}–${esc(c.end)} · ${esc(c.subject)}${c.room ? ' · каб. ' + esc(c.room) : ''}</li>`).join('')}${sum.classes > 5 ? `<li>…и ещё ${sum.classes - 5}</li>` : ''}</ul>` : ''}
    `;
    openDialog($('previewShareDialog'));
  }

  function applyShared(payload) {
    const clean = validateSharePayload(payload);
    if (!clean) return 0;
    const schedule = { id: uid(), name: clean.name, classes: clean.classes };
    state.schedules.push(schedule);
    state.activeScheduleId = schedule.id;
    clean.teachers.forEach((st) => {
      let existing = state.teachers.find((t) => norm(t.name) === norm(st.name));
      if (!existing) {
        existing = { id: uid(), name: st.name, room: st.room, phone: '', note: '', presence: [] };
        state.teachers.push(existing);
      } else if (!existing.room && st.room) {
        existing.room = st.room;
      }
      st.presence.forEach((p) => {
        const dup = existing.presence.some((x) => x.date === p.date && (x.start || '') === (p.start || '') && (x.end || '') === (p.end || ''));
        if (!dup) existing.presence.push({ id: uid(), date: p.date, start: p.start || '', end: p.end || '' });
      });
    });
    selectedDay = dayIndex(new Date());
    saveState();
    logEvent('share_import', `Сохранил расписание из ссылки: ${clean.name} (${clean.classes.length} пар)`);
    return clean.classes.length;
  }

  $('saveSharedBtn').addEventListener('click', () => {
    if (!pendingShare) { closeDialog($('previewShareDialog')); return; }
    const count = applyShared(pendingShare);
    pendingShare = null;
    closeDialog($('previewShareDialog'));
    renderAll();
    showToast(count ? `Расписание сохранено (${count} ${plural(count, ['пара', 'пары', 'пар'])})` : 'Расписание сохранено');
  });
  $('previewShareCancelBtn').addEventListener('click', () => closeDialog($('previewShareDialog')));
  $('previewShareCloseBtn').addEventListener('click', () => closeDialog($('previewShareDialog')));
  $('previewShareDialog').addEventListener('close', () => { pendingShare = null; });

  async function handleShareHash() {
    const hash = location.hash || '';
    if (hash === '#map' || hash.startsWith('#map=') || hash.startsWith('#map?') || hash.startsWith('#map&')) {
      const raw = readMapHashCircle();
      const parsed = parseFriendLinkInput(raw);
      mapInviteCircle = parsed.circle;
      mapInviteFp = parsed.fp;
      if (raw !== null) clearHashQuietly();
      if (parsed.circle) {
        const started = addFriendByLink(raw, { manual: false });
        if (started) {
          showToast('Отправляем заявку в друзья…');
          logEvent('map', 'Открыл ссылку-приглашение');
        }
      }
      switchTab('map');
      return;
    }
    let code = '';
    if (hash.startsWith('#share=')) code = hash.slice('#share='.length);
    else if (hash.startsWith('#s=')) code = hash.slice('#s='.length);
    else return;
    clearHashQuietly();
    try {
      const payload = await decodeShareCode(code);
      showSharePreview(payload);
    } catch (e) {
      showToast('Не удалось открыть ссылку с расписанием');
    }
  }

  // ---- диалог шаринга ----
  let shareRenderSeq = 0;
  function buildQrSvg(text) {
    if (typeof qrcode !== 'function') throw new Error('no qrcode');
    const qr = qrcode(0, 'L');
    qr.addData(text, 'Byte');
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
  }

  function renderQr(text) {
    const box = $('qrContainer');
    const errEl = $('qrError');
    const hintEl = $('qrHint');
    errEl.hidden = true;
    box.innerHTML = '';
    try {
      box.innerHTML = buildQrSvg(text);
      if (hintEl) hintEl.hidden = false;
    } catch (e) {
      if (hintEl) hintEl.hidden = true;
      box.innerHTML = '<div class="qr-unavailable">Ссылка слишком длинная для QR-кода.</div>';
      errEl.hidden = false;
      errEl.textContent = 'QR-код не поместился — скопируйте ссылку или скачайте JSON.';
    }
  }

  function openQrZoom() {
    const text = $('shareLink').value;
    if (!/^https?:\/\//i.test(text)) return;
    try {
      $('qrZoomContainer').innerHTML = buildQrSvg(text);
      openDialog($('qrZoomDialog'));
    } catch (e) {
      showToast('Не удалось увеличить QR-код');
    }
  }
  $('qrContainer').addEventListener('click', openQrZoom);
  $('qrContainer').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openQrZoom(); }
  });
  $('qrZoomClose').addEventListener('click', () => closeDialog($('qrZoomDialog')));
  $('qrZoomDialog').addEventListener('close', () => { $('qrZoomContainer').innerHTML = ''; });
  $('shareDialog').addEventListener('close', () => {
    if ($('qrZoomDialog').open) closeDialog($('qrZoomDialog'));
  });

  async function openShareDialog() {
    const dlg = $('shareDialog');
    logEvent('share', `Открыл шаринг расписания: ${activeSchedule().name}`);
    const seq = ++shareRenderSeq;
    $('shareTitle').textContent = `Поделиться: ${activeSchedule().name}`;
    $('shareLink').value = 'Генерация ссылки…';
    $('shareLengthHint').textContent = '';
    $('qrContainer').innerHTML = '<div class="qr-unavailable">Готовим QR-код…</div>';
    $('qrError').hidden = true;
    if ($('qrHint')) $('qrHint').hidden = true;
    openDialog(dlg);
    const payload = buildSharePayload();
    let link = '';
    try {
      link = await encodeSharePayload(payload);
    } catch (e) {
      link = '';
    }
    if (seq !== shareRenderSeq) return;
    if (!link) {
      $('shareLink').value = '';
      $('qrContainer').innerHTML = '<div class="qr-unavailable">Не удалось сформировать ссылку.</div>';
      $('shareLengthHint').textContent = 'Попробуйте скачать JSON.';
      return;
    }
    $('shareLink').value = link;
    $('shareLengthHint').textContent = `Длина ссылки: ${link.length} символов. Внутри только расписание и дни присутствия преподавателей.`;
    renderQr(link);
  }

  $('shareBtn').addEventListener('click', openShareDialog);
  $('downloadJsonBtn').addEventListener('click', downloadShareJson);
  $('copyLinkBtn').addEventListener('click', async () => {
    const text = $('shareLink').value;
    if (!text) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = $('shareLink');
        ta.focus(); ta.select();
        const ok = document.execCommand('copy');
        if (!ok) throw new Error('copy failed');
      }
      showToast('Ссылка скопирована');
    } catch (e) {
      const ta = $('shareLink');
      ta.focus(); ta.select();
      showToast('Выделил ссылку — скопируйте её вручную');
    }
  });
  if (navigator.share) {
    $('nativeShareBtn').hidden = false;
    $('nativeShareBtn').addEventListener('click', async () => {
      const text = $('shareLink').value;
      if (!text) return;
      try {
        await navigator.share({ title: `Расписание: ${activeSchedule().name}`, text: `Расписание «${activeSchedule().name}»`, url: text });
      } catch (e) { /* пользователь отменил */ }
    });
  }

  // ---- импорт JSON ----
  function triggerImport() {
    const input = $('jsonFileInput');
    input.value = '';
    input.click();
  }
  $('jsonFileInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const payload = JSON.parse(String(reader.result || ''));
        showSharePreview(payload);
      } catch (err) {
        showToast('Не удалось прочитать JSON-файл');
      }
    };
    reader.onerror = () => showToast('Не удалось открыть файл');
    reader.readAsText(file);
  });
  ['importJsonBtn', 'importJsonBtn2', 'settingsImportBtn'].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('click', triggerImport);
  });
  $('exportScheduleJsonBtn').addEventListener('click', () => {
    downloadShareJson();
    closeDialog($('scheduleMenuDialog'));
  });
  $('settingsExportBtn').addEventListener('click', downloadShareJson);

  // ---------------- ИИ-помощник (Gemini) ----------------
  // Ключ и модель хранятся отдельно от расписания и никогда не попадают
  // в экспорт/шаринг. Запрос уходит напрямую в Google.
  const AI_STORAGE_KEY = 'pary.ai.v1';
  const AI_MAX_FILE = 14 * 1024 * 1024;
  const AI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
  const AI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-3.6-flash'];
  const AI_LEGACY_MODELS = {
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite',
    'gemini-2.5-pro': 'gemini-3.8-flash',
    'gemini-2.0-flash': 'gemini-3.5-flash-lite'
  };
  function normalizeAiModel(model) {
    const m = String(model || '').trim();
    if (AI_MODELS.includes(m)) return m;
    return AI_LEGACY_MODELS[m] || AI_DEFAULT_MODEL;
  }
  let aiConfig = { key: '', model: AI_DEFAULT_MODEL };
  let aiFile = null;
  let aiPending = null;
  let aiBusy = false;

  // Общий пул ключей и лимит на устройство (конфиг ai-config.js, который лежит рядом с сайтом).
  // В пул входят все встроенные ключи (sharedKeys / устаревшее sharedKey) и ключ,
  // добавленный в настройках (он публикуется в общей сети и становится общим для всех
  // устройств). Запросы распределяются между ключами по кругу, а при 429/401/403
  // автоматически пробуется следующий ключ. Лимит на устройство — dailyLimit (7)
  // на каждый ключ пула; на каждый встроенный ключ — totalDailyLimit (350) примерно
  // на users (50) человек.
  const AI_USAGE_KEY = 'pary.ai.usage.v1';
  const AI_SHARED_KEY = 'pary.ai.shared.v1';
  const AI_KEYSTATE_KEY = 'pary.ai.keystate.v1';
  const AI_KEY_COOLDOWN_MS = 65 * 1000;
  function aiSharedConfig() {
    const cfg = window.PARY_AI_CONFIG;
    return cfg && typeof cfg === 'object' ? cfg : {};
  }
  function aiKeyValid(key) {
    return typeof key === 'string' && key.length >= 8 && key.length <= 200 && !/\s/.test(key);
  }
  function aiSharedKeys() {
    const cfg = aiSharedConfig();
    const out = [];
    const add = (k) => {
      const v = String(k == null ? '' : k).trim();
      if (aiKeyValid(v) && out.indexOf(v) < 0) out.push(v);
    };
    if (Array.isArray(cfg.sharedKeys)) cfg.sharedKeys.forEach(add);
    add(cfg.sharedKey);
    return out;
  }
  // Старое имя: первый встроенный ключ.
  function aiSharedKey() {
    const keys = aiSharedKeys();
    return keys.length ? keys[0] : '';
  }
  function aiStoredKey() {
    return String(aiConfig.key || '').trim();
  }
  // Весь пул ключей: сначала ключ из настроек (если есть), затем встроенные, без повторов.
  function aiPoolKeys() {
    const out = [];
    const add = (k) => {
      const v = String(k == null ? '' : k).trim();
      if (aiKeyValid(v) && out.indexOf(v) < 0) out.push(v);
    };
    add(aiStoredKey());
    aiSharedKeys().forEach(add);
    return out;
  }
  function aiKeyCount() { return aiPoolKeys().length; }
  function aiKeysWord(n) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return 'ключей';
    if (b === 1) return 'ключ';
    if (b >= 2 && b <= 4) return 'ключа';
    return 'ключей';
  }
  function aiUsingShared() {
    // Только встроенные ключи из ai-config.js (своя модель и лимит из конфига).
    return !aiStoredKey() && aiSharedKeys().length > 0;
  }
  function aiEffectiveKey() {
    const keys = aiPoolKeys();
    return keys.length ? keys[0] : '';
  }
  function aiEffectiveModel() {
    if (aiUsingShared()) return normalizeAiModel(aiSharedConfig().model || AI_DEFAULT_MODEL);
    return normalizeAiModel(aiConfig.model);
  }
  function aiBaseDailyLimit() {
    const n = parseInt(aiSharedConfig().dailyLimit, 10);
    return Number.isFinite(n) && n > 0 ? n : 7;
  }
  function aiDailyLimit() {
    return aiBaseDailyLimit() * Math.max(1, aiKeyCount());
  }
  function aiPoolUsers() {
    const users = parseInt(aiSharedConfig().users, 10);
    const base = Number.isFinite(users) && users > 0 ? users : 50;
    return base * Math.max(1, aiKeyCount());
  }
  function aiPoolTotalLimit() {
    const total = parseInt(aiSharedConfig().totalDailyLimit, 10);
    const base = Number.isFinite(total) && total > 0 ? total : 350;
    return base * Math.max(1, aiKeyCount());
  }
  function aiKeyId(key) {
    let h = 5381;
    const str = String(key || '');
    for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
    return 'k' + h.toString(36);
  }
  function aiLoadKeyState() {
    try {
      const obj = JSON.parse(localStorage.getItem(AI_KEYSTATE_KEY) || '{}');
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (e) { return {}; }
  }
  function aiSaveKeyState(st) {
    try { localStorage.setItem(AI_KEYSTATE_KEY, JSON.stringify(st)); } catch (e) {}
  }
  function aiNextQuotaResetMs() {
    try {
      const now = new Date();
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
      }).formatToParts(now);
      const get = (t) => { const p = parts.find((x) => x.type === t); return p ? Number(p.value) : 0; };
      const pacificAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
      const offset = pacificAsUtc - now.getTime();
      return Date.UTC(get('year'), get('month') - 1, get('day') + 1, 0, 0, 0) - offset;
    } catch (e) { return Date.now() + 12 * 3600 * 1000; }
  }
  // Ключ временно уходит в конец очереди: при 429 — на минуту (или до полуночи
  // по Калифорнии, если исчерпан дневной лимит), при 401/403 — до конца дня.
  function aiMarkKey(key, status, data) {
    const id = aiKeyId(key);
    const st = aiLoadKeyState();
    let until;
    if (status === 401 || status === 403) {
      until = aiNextQuotaResetMs();
    } else {
      let detail = '';
      try { detail = data && data.error && data.error.message ? String(data.error.message) : ''; } catch (e) {}
      until = /per\s*day|perday|daily|requests?\s+per\s+day/i.test(detail)
        ? aiNextQuotaResetMs()
        : Date.now() + AI_KEY_COOLDOWN_MS;
    }
    st[id] = { until };
    aiSaveKeyState(st);
  }
  // Порядок ключей: на разных устройствах и при каждом следующем запросе старт
  // сдвигается (нагрузка распределяется равномерно), «остывшие» ключи — в конце.
  function aiCandidateKeys() {
    const pool = aiPoolKeys();
    if (pool.length <= 1) return pool;
    const st = aiLoadKeyState();
    const now = Date.now();
    const seedStr = String(getDeviceId() || '') + '|' + aiQuotaDay();
    let h = 0;
    for (let i = 0; i < seedStr.length; i++) h = (h * 31 + seedStr.charCodeAt(i)) >>> 0;
    const start = (h + aiLoadUsage().count) % pool.length;
    const ordered = pool.slice(start).concat(pool.slice(0, start));
    const fresh = [], cooling = [];
    ordered.forEach((k) => {
      const rec = st[aiKeyId(k)];
      if (rec && Number(rec.until) > now) cooling.push(k);
      else fresh.push(k);
    });
    return fresh.concat(cooling);
  }
  function loadSharedAiState() {
    try {
      const raw = localStorage.getItem(AI_SHARED_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object' && typeof obj.key === 'string') {
        return { key: obj.key.trim(), updatedAt: Number(obj.updatedAt) || 0 };
      }
    } catch (e) {}
    return null;
  }
  function saveSharedAiState(state) {
    try { localStorage.setItem(AI_SHARED_KEY, JSON.stringify(state)); } catch (e) {}
  }
  // Ключ пришёл из общей сети (его добавил кто-то другой) — применяем ко всем.
  function applySharedAiKeyFromNet(msg) {
    if (!msg || typeof msg !== 'object') return false;
    const key = String(msg.key == null ? '' : msg.key).trim();
    const ts = Number(msg.updatedAt) || 0;
    if (key && (key.length < 8 || key.length > 200 || /\s/.test(key))) return false;
    const prev = loadSharedAiState();
    if (prev && ts && prev.updatedAt > ts) return false;
    if (prev && prev.key === key && prev.updatedAt === ts) return false;
    saveSharedAiState({ key, updatedAt: ts || Date.now() });
    aiConfig.key = key;
    persistAiConfig();
    updateAiKeyUI();
    if (key && (!prev || prev.key !== key)) showToast('Подключён общий API-ключ');
    return true;
  }
  function publishSharedAiKey(key) {
    if (!net || typeof net.publishAiKey !== 'function') return;
    try { net.publishAiKey(String(key || '')); } catch (e) {}
  }
  // День квоты Gemini считается по Калифорнии (там сбрасывается дневной лимит).
  function aiQuotaDay(date) {
    const d = date || new Date();
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(d);
      const get = (t) => { const p = parts.find((x) => x.type === t); return p ? p.value : ''; };
      const y = get('year'), m = get('month'), day = get('day');
      if (y && m && day) return y + '-' + m + '-' + day;
    } catch (e) { /* запасной вариант */ }
    return toISODate(d);
  }
  function aiLoadUsage() {
    const today = aiQuotaDay();
    try {
      const raw = localStorage.getItem(AI_USAGE_KEY);
      const obj = raw ? JSON.parse(raw) : null;
      if (obj && obj.day === today) {
        return { day: today, count: clampInt(obj.count, 0, 100000, 0) };
      }
    } catch (e) { /* хранилище недоступно */ }
    return { day: today, count: 0 };
  }
  function aiSaveUsage(usage) {
    try { localStorage.setItem(AI_USAGE_KEY, JSON.stringify(usage)); } catch (e) { /* ignore */ }
  }
  function aiRemaining() {
    return Math.max(0, aiDailyLimit() - aiLoadUsage().count);
  }
  function aiNextResetLabel() {
    try {
      const now = new Date();
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
      }).formatToParts(now);
      const get = (t) => { const p = parts.find((x) => x.type === t); return p ? Number(p.value) : 0; };
      const pacificAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
      const offset = pacificAsUtc - now.getTime();
      const nextMidnightUtc = Date.UTC(get('year'), get('month') - 1, get('day') + 1, 0, 0, 0) - offset;
      return new Date(nextMidnightUtc).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return '';
    }
  }

  const AI_SCHEMA = {
    type: 'OBJECT',
    properties: {
      reply: { type: 'STRING' },
      scheduleName: { type: 'STRING' },
      classes: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            subject: { type: 'STRING' },
            day: { type: 'INTEGER' },
            start: { type: 'STRING' },
            end: { type: 'STRING' },
            room: { type: 'STRING' },
            teacher: { type: 'STRING' },
            parity: { type: 'STRING', enum: ['all', 'even', 'odd'] }
          },
          required: ['subject', 'day', 'start', 'end']
        }
      },
      teachers: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING' },
            room: { type: 'STRING' }
          },
          required: ['name']
        }
      }
    },
    required: ['reply', 'classes']
  };

  const AI_SYSTEM_PROMPT = [
    'Ты — помощник студента по расписанию пар. Отвечай по-русски.',
    'Правила:',
    '- Дни недели: 0 — понедельник, 1 — вторник, 2 — среда, 3 — четверг, 4 — пятница, 5 — суббота, 6 — воскресенье.',
    '- Время только в формате HH:MM (24 часа).',
    '- parity: "all" — каждую неделю, "even" — только чётная неделя, "odd" — только нечётная.',
    '- Если пользователь просит изменить расписание, верни ПОЛНЫЙ итоговый список пар (classes), а не только изменения.',
    '- Если приложен файл с расписанием, извлеки пары из файла. Если в файле несколько групп, выбери группу, указанную в задаче; если группа не указана — выбери первую и напиши об этом в reply.',
    '- Если приложен файл с расписанием, замени текущее расписание данными из файла, если пользователь не попросил объединить.',
    '- Не выдумывай пары, которых нет в файле или запросе. Сохраняй формулировки предметов, кабинеты и ФИО как в источнике.',
    '- Если в источнике несколько групп в одной ячейке — не добавляй чужие пары.',
    '- Если данных не хватает, верни текущее расписание без изменений и объясни в reply, чего не хватает.',
    '- reply — короткое понятное объяснение результата (1–4 предложения).'
  ].join('\n');

  function loadAiConfig() {
    try {
      const raw = localStorage.getItem(AI_STORAGE_KEY);
      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') {
          aiConfig.key = String(obj.key || '').trim();
          const savedModel = String(obj.model || '').trim();
          aiConfig.model = normalizeAiModel(savedModel);
          if (savedModel && savedModel !== aiConfig.model) persistAiConfig();
        }
      }
    } catch (e) { /* хранилище недоступно */ }
    // Общий ключ из сети (added кем-то из пользователей) имеет приоритет.
    const sharedKeyState = loadSharedAiState();
    if (sharedKeyState) aiConfig.key = sharedKeyState.key;
  }
  function persistAiConfig() {
    try {
      localStorage.setItem(AI_STORAGE_KEY, JSON.stringify(aiConfig));
    } catch (e) {
      showToast('Не удалось сохранить ключ в браузере');
    }
  }
  function updateAiKeyUI() {
    const custom = aiStoredKey(); // ключ, добавленный в настройках (свой или полученный из сети)
    const shared = aiUsingShared(); // встроенный ключ из ai-config.js
    const hasKey = !!aiEffectiveKey();
    const limit = aiDailyLimit();
    const remaining = aiRemaining();
    const resetAt = aiNextResetLabel();
    const keyCount = aiKeyCount();
    const sharedCount = aiSharedKeys().length;
    const keyInput = $('aiKeyInput');
    if (keyInput && keyInput.value !== custom) keyInput.value = custom;
    const sel = $('aiModelSelect');
    if (sel) {
      sel.value = aiEffectiveModel();
      sel.disabled = shared;
    }
    const keyLabel = $('aiKeyLabel');
    if (keyLabel) {
      keyLabel.textContent = custom
        ? 'API-ключ Google AI Studio (общий для всех устройств)'
        : 'API-ключ Google AI Studio (общий для всех)';
    }
    const status = $('aiKeyStatus');
    if (status) {
      if (custom) {
        status.textContent = remaining > 0
          ? 'Ключ сохранён, общий для всех устройств. Осталось сегодня: ' + remaining + ' из ' + limit + ' запросов' +
            (resetAt ? ' (сброс в ' + resetAt + ')' : '') + '.'
          : 'Ключ сохранён, общий для всех устройств. Лимит на сегодня исчерпан (' + limit + ' из ' + limit + '). Сброс в ' + (resetAt || 'полночь по Калифорнии') + '.';
        status.className = 'muted small' + (remaining > 0 ? '' : ' native-warn');
      } else if (shared) {
        const sharedTitle = sharedCount > 1
          ? 'Общий пул из ' + sharedCount + ' ключей подключён.'
          : 'Общий ключ подключён.';
        status.textContent = remaining > 0
          ? sharedTitle + ' Осталось сегодня: ' + remaining + ' из ' + limit + ' запросов' +
            (resetAt ? ' (сброс в ' + resetAt + ')' : '') + '.'
          : 'Лимит на сегодня исчерпан (' + limit + ' из ' + limit + '). Сброс в ' + (resetAt || 'полночь по Калифорнии') + '.';
        status.className = 'muted small' + (remaining > 0 ? '' : ' native-warn');
      } else {
        status.textContent = 'Ключ не указан. Без него помощник не работает.';
        status.className = 'muted small native-warn';
      }
    }
    const sharedNote = $('aiSharedNote');
    if (sharedNote) {
      const users = aiPoolUsers();
      const total = aiPoolTotalLimit();
      sharedNote.hidden = !hasKey;
      if (!hasKey) {
        sharedNote.textContent = '';
      } else if (keyCount > 1) {
        sharedNote.textContent = 'Ключей в общем пуле: ' + keyCount + '. Лимит — ' + aiBaseDailyLimit() +
          ' запросов в день на устройство на ключ (всего ' + limit + ', до ' + total + ' в день — на ' + users + ' человек).';
      } else {
        sharedNote.textContent = 'Общий ключ: ' + limit + ' запросов в день на устройство (до ' + total + ' в день — на ' + users + ' человек).';
      }
    }
    const dialogStatus = $('aiStatus');
    if (dialogStatus && !aiBusy) {
      if (custom) {
        dialogStatus.textContent = remaining > 0
          ? 'Ключ Gemini подключён. Осталось сегодня: ' + remaining + ' из ' + limit + '.'
          : 'Лимит на сегодня исчерпан (' + limit + ' из ' + limit + '). Сброс в ' + (resetAt || 'полночь по Калифорнии') + '.';
        dialogStatus.className = 'ai-status ' + (remaining > 0 ? 'ok' : 'warn');
      } else if (shared) {
        const sharedTitle = sharedCount > 1
          ? 'Общий пул Gemini (' + sharedCount + ' ' + aiKeysWord(sharedCount) + ').'
          : 'Общий ключ Gemini.';
        dialogStatus.textContent = remaining > 0
          ? sharedTitle + ' Осталось сегодня: ' + remaining + ' из ' + limit + '.'
          : 'Лимит на сегодня исчерпан (' + limit + ' из ' + limit + '). Сброс в ' + (resetAt || 'полночь по Калифорнии') + '.';
        dialogStatus.className = 'ai-status ' + (remaining > 0 ? 'ok' : 'warn');
      } else {
        dialogStatus.textContent = 'Сначала укажите API-ключ Gemini: Настройки → ИИ-помощник.';
        dialogStatus.className = 'ai-status warn';
      }
    }
    const go = $('aiGoSettingsBtn');
    if (go) go.hidden = hasKey;
  }
  function aiDayLabel(day) {
    return DAY_SHORT[clampInt(day, 0, 6, 0)] || 'Пн';
  }
  function coerceDay(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return clampInt(value, 0, 6, 0);
    const s = norm(value);
    if (/^[0-6]$/.test(s)) return Number(s);
    const map = {
      'понедельник': 0, 'пн': 0, 'monday': 0, 'mon': 0,
      'вторник': 1, 'вт': 1, 'tuesday': 1, 'tue': 1,
      'среда': 2, 'ср': 2, 'wednesday': 2, 'wed': 2,
      'четверг': 3, 'чт': 3, 'thursday': 3, 'thu': 3,
      'пятница': 4, 'пт': 4, 'friday': 4, 'fri': 4,
      'суббота': 5, 'сб': 5, 'saturday': 5, 'sat': 5,
      'воскресенье': 6, 'вс': 6, 'sunday': 6, 'sun': 6
    };
    return Object.prototype.hasOwnProperty.call(map, s) ? map[s] : 0;
  }
  function coerceTime(value) {
    const m = /^(\d{1,2})\s*[:.\- ]\s*(\d{2})$/.exec(String(value == null ? '' : value).trim());
    if (!m) return '';
    const h = Number(m[1]), mm = Number(m[2]);
    if (h < 0 || h > 23 || mm < 0 || mm > 59) return '';
    return pad2(h) + ':' + pad2(mm);
  }
  function coerceParity(value) {
    const s = norm(value);
    if (['odd', 'нечетная', 'нечётная', 'нечет', 'нечёт', 'odd week'].includes(s)) return 'odd';
    if (['even', 'четная', 'чётная', 'чет', 'чёт', 'even week'].includes(s)) return 'even';
    return 'all';
  }
  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  function guessMime(name) {
    const ext = String(name || '').toLowerCase().split('.').pop();
    return {
      pdf: 'application/pdf',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      heic: 'image/heic',
      heif: 'image/heif',
      json: 'application/json',
      txt: 'text/plain',
      csv: 'text/csv',
      md: 'text/markdown'
    }[ext] || '';
  }
  function updateAiFileChip() {
    const chip = $('aiFileChip');
    if (!chip) return;
    chip.hidden = !aiFile;
    const name = $('aiFileName');
    if (name) {
      name.textContent = aiFile
        ? aiFile.name + (aiFile.kind === 'text' ? ' · текст' : ' · ' + (aiFile.mime || 'файл'))
        : '';
    }
  }
  function readAiFile(file) {
    return new Promise((resolve, reject) => {
      if (!file) return resolve(null);
      if (file.size > AI_MAX_FILE) {
        return reject(new Error('Файл больше 14 МБ. Сожмите фото или выберите PDF поменьше.'));
      }
      const name = String(file.name || 'файл');
      const mime = String(file.type || '') || guessMime(name);
      const isText = /^text\//i.test(mime) || /json|csv|markdown/i.test(mime) || /\.(json|txt|csv|md)$/i.test(name);
      if (isText) {
        if (typeof file.text === 'function') {
          file.text()
            .then((text) => resolve({ name, kind: 'text', text: String(text || '') }))
            .catch(() => reject(new Error('Не удалось прочитать файл')));
        } else {
          const reader = new FileReader();
          reader.onload = () => resolve({ name, kind: 'text', text: String(reader.result || '') });
          reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
          reader.readAsText(file);
        }
        return;
      }
      if (!/^(image\/|application\/pdf)/i.test(mime)) {
        return reject(new Error('Поддерживаются PDF, фото, JSON, TXT и CSV'));
      }
      if (typeof file.arrayBuffer === 'function') {
        file.arrayBuffer()
          .then((buf) => resolve({
            name,
            kind: 'inline',
            mime,
            base64: bytesToBase64(new Uint8Array(buf))
          }))
          .catch(() => reject(new Error('Не удалось прочитать файл')));
      } else {
        const reader = new FileReader();
        reader.onload = () => {
          const data = String(reader.result || '');
          resolve({
            name,
            kind: 'inline',
            mime,
            base64: data.includes(',') ? data.slice(data.indexOf(',') + 1) : data
          });
        };
        reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
        reader.readAsDataURL(file);
      }
    });
  }
  function aiChatPush(role, text) {
    const box = $('aiChat');
    if (!box) return;
    const cls = role === 'user' ? 'ai-msg user' : role === 'error' ? 'ai-msg error' : 'ai-msg bot';
    const body = `<div class="ai-msg-text">${esc(text).replace(/\n/g, '<br>')}</div>`;
    // На ответы ИИ — кнопка жалобы (требование Google Play к приложениям с ИИ):
    // жалоба попадает в журнал действий и видна в админ-панели.
    const report = role === 'bot'
      ? '<button type="button" class="ai-report-btn" data-ai-report="1">⚠️ Пожаловаться на ответ</button>'
      : '';
    box.innerHTML += `<div class="${cls}">${body}${report}</div>`;
    box.scrollTop = box.scrollHeight || 0;
  }
  function setAiBusy(busy) {
    aiBusy = busy;
    const btn = $('aiSendBtn');
    if (btn) {
      btn.disabled = busy;
      btn.textContent = busy ? '⏳ Думаю…' : '✨ Отправить';
    }
    const status = $('aiStatus');
    if (status && busy) {
      status.textContent = 'Запрос к Gemini…';
      status.className = 'ai-status busy';
    }
  }
  function aiScheduleContext(classesOverride) {
    const schedule = activeSchedule();
    const classes = Array.isArray(classesOverride)
      ? classesOverride
      : (aiPending && Array.isArray(aiPending.classes)
        ? aiPending.classes
        : (schedule ? schedule.classes : []));
    return {
      scheduleName: schedule ? schedule.name : '',
      classes: classes.map((c) => ({
        subject: c.subject,
        day: c.day,
        start: c.start,
        end: c.end,
        room: c.room || '',
        teacher: c.teacher || '',
        parity: c.parity || 'all'
      }))
    };
  }
  function aiUserPrompt(task, classesOverride) {
    return [
      'Текущее расписание (JSON):',
      JSON.stringify(aiScheduleContext(classesOverride)),
      '',
      'Задача пользователя:',
      String(task || ''),
      '',
      'Верни полный итоговый список пар по схеме. Дни: 0=Пн … 6=Вс. Время HH:MM. Если приложен файл с расписанием, возьми пары из него.'
    ].join('\n');
  }
  function parseAiJson(text) {
    let s = String(text || '').trim();
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try {
      return JSON.parse(s);
    } catch (e) {
      const a = s.indexOf('{'), b = s.lastIndexOf('}');
      if (a >= 0 && b > a) {
        try { return JSON.parse(s.slice(a, b + 1)); } catch (e2) { /* ниже */ }
      }
      throw new Error('Не удалось разобрать JSON от Gemini');
    }
  }
  function aiHttpError(status, data) {
    let detail = '';
    try {
      detail = data && data.error && data.error.message ? String(data.error.message) : '';
    } catch (e) { /* ignore */ }
    let base;
    if (status === 400) base = 'Gemini отклонил запрос (400). Проверьте ключ и файл.';
    else if (status === 401 || status === 403) base = 'Ключ не подошёл или API не включён. Проверьте ключ в Google AI Studio.';
    else if (status === 404) base = 'Модель недоступна для этого ключа. Выберите другую модель в настройках.';
    else if (status === 429) base = 'Лимит бесплатного тарифа исчерпан. Подождите минуту или выберите другую модель.';
    else if (status >= 500) base = 'Сервис Gemini временно недоступен. Попробуйте ещё раз.';
    else base = 'Ошибка Gemini (' + status + ').';
    return detail ? base + ' ' + detail.slice(0, 180) : base;
  }
  async function callGemini(task, file, classesOverride) {
    const parts = [{ text: aiUserPrompt(task, classesOverride) }];
    if (file && file.kind === 'text') {
      parts.push({ text: '\n\n--- Файл: ' + file.name + ' ---\n' + String(file.text || '').slice(0, 300000) });
    } else if (file && file.kind === 'inline') {
      parts.push({ inline_data: { mime_type: file.mime, data: file.base64 } });
    }
    const body = {
      systemInstruction: { parts: [{ text: AI_SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.15,
        maxOutputTokens: 16384,
        responseMimeType: 'application/json',
        responseSchema: AI_SCHEMA
      }
    };
    const model = encodeURIComponent(aiEffectiveModel());
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent';
    const keys = aiCandidateKeys();
    if (!keys.length) throw new Error('Ключ не указан. Укажите API-ключ Gemini в настройках.');
    let lastQuota = false;
    let lastAuth = false;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key
          },
          body: JSON.stringify(body)
        });
      } catch (e) {
        const netErr = new Error('Нет связи с Gemini. Проверьте интернет и попробуйте ещё раз.');
        netErr.network = true;
        throw netErr;
      }
      let data = null;
      try { data = await res.json(); } catch (e) { /* ignore */ }
      if (!res.ok) {
        // 429 — ключ упёрся в лимит, 401/403 — ключ не подошёл: пробуем следующий ключ пула.
        if (res.status === 429 || res.status === 401 || res.status === 403) {
          aiMarkKey(key, res.status, data);
          if (res.status === 429) lastQuota = true; else lastAuth = true;
          continue;
        }
        throw new Error(aiHttpError(res.status, data));
      }
      const cand = data && data.candidates && data.candidates[0];
      if (!cand) {
        const blocked = data && data.promptFeedback && data.promptFeedback.blockReason;
        throw new Error(blocked ? 'Gemini заблокировал запрос: ' + blocked : 'Gemini не вернул ответ');
      }
      if (cand.finishReason && !['STOP', 'MAX_TOKENS'].includes(cand.finishReason)) {
        throw new Error('Gemini остановил ответ: ' + cand.finishReason);
      }
      const text = (cand.content && cand.content.parts ? cand.content.parts : [])
        .map((p) => p.text || '').join('').trim();
      if (!text) throw new Error('Пустой ответ Gemini');
      return parseAiJson(text);
    }
    if (lastQuota) {
      throw new Error('Общий лимит Gemini исчерпан или слишком много запросов в минуту. Попробуйте позже.');
    }
    if (lastAuth) throw new Error(aiHttpError(401, null));
    throw new Error('Gemini не вернул ответ');
  }
  function aiNormalizeResult(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.classes)) return null;
    const classes = [];
    const seen = new Set();
    data.classes.forEach((c) => {
      if (!c || typeof c !== 'object') return;
      const subject = String(c.subject || c.name || '').trim().slice(0, 200);
      const start = coerceTime(c.start);
      if (!subject || !start) return;
      const end = coerceTime(c.end) || minToTime(Math.min(1439, (timeToMin(start) || 0) + 90)) || start;
      const day = coerceDay(c.day);
      const parity = coerceParity(c.parity);
      const room = String(c.room || '').trim().slice(0, 80);
      const teacher = String(c.teacher || '').trim().slice(0, 160);
      const key = [norm(subject), day, start, end, norm(room), norm(teacher), parity].join('|');
      if (seen.has(key)) return;
      seen.add(key);
      classes.push({ id: uid(), subject, day, start, end, room, teacher, parity });
    });
    if (!classes.length && data.classes.length) return null;
    classes.sort((a, b) =>
      a.day - b.day ||
      (timeToMin(a.start) || 0) - (timeToMin(b.start) || 0) ||
      a.subject.localeCompare(b.subject, 'ru')
    );
    const teachers = Array.isArray(data.teachers)
      ? data.teachers.map((t) => ({
        name: String(t && (t.name || t) || '').trim().slice(0, 160),
        room: String(t && t.room || '').trim().slice(0, 80)
      })).filter((t) => t.name)
      : [];
    return {
      reply: String(data.reply || '').trim(),
      scheduleName: String(data.scheduleName || '').trim().slice(0, 80),
      classes,
      teachers
    };
  }
  function aiDiff(oldClasses, newClasses) {
    const keyOf = (c) => [norm(c.subject), c.day, c.start].join('|');
    const oldMap = new Map((oldClasses || []).map((c) => [keyOf(c), c]));
    const newMap = new Map((newClasses || []).map((c) => [keyOf(c), c]));
    const added = [], removed = [], changed = [];
    const pendingNew = [], pendingOld = [];
    newMap.forEach((c, k) => {
      const old = oldMap.get(k);
      if (!old) { pendingNew.push(c); return; }
      if (old.end !== c.end || norm(old.room) !== norm(c.room) ||
          norm(old.teacher) !== norm(c.teacher) || old.parity !== c.parity) {
        changed.push({ before: old, after: c });
      }
    });
    oldMap.forEach((c, k) => { if (!newMap.has(k)) pendingOld.push(c); });
    pendingNew.forEach((c) => {
      const i = pendingOld.findIndex((o) => norm(o.subject) === norm(c.subject) && o.day === c.day);
      if (i >= 0) {
        changed.push({ before: pendingOld[i], after: c });
        pendingOld.splice(i, 1);
      } else {
        added.push(c);
      }
    });
    pendingOld.forEach((c) => removed.push(c));
    return { added, removed, changed };
  }
  function aiChangeSummary(before, after) {
    const parts = [];
    if (before.start !== after.start || before.end !== after.end) {
      parts.push('время: ' + before.start + '–' + before.end + ' → ' + after.start + '–' + after.end);
    }
    if (norm(before.room) !== norm(after.room)) {
      parts.push('каб.: ' + (before.room || '—') + ' → ' + (after.room || '—'));
    }
    if (norm(before.teacher) !== norm(after.teacher)) {
      parts.push('преподаватель: ' + (before.teacher || '—') + ' → ' + (after.teacher || '—'));
    }
    if (before.parity !== after.parity) {
      const label = { all: 'каждую неделю', even: 'чётная', odd: 'нечётная' };
      parts.push('неделя: ' + label[before.parity] + ' → ' + label[after.parity]);
    }
    return parts.join('; ') || 'изменено';
  }
  function renderAiResult() {
    if (!aiPending) return;
    const d = aiPending.diff;
    const changedCount = d.added.length + d.removed.length + d.changed.length;
    const title = $('aiResultTitle');
    if (title) title.textContent = changedCount ? 'Предлагаемые изменения' : 'Расписание без изменений';
    const diffLabel = $('aiResultDiff');
    if (diffLabel) {
      diffLabel.textContent = '+' + d.added.length + ' · −' + d.removed.length +
        ' · изменено ' + d.changed.length + ' · всего ' + aiPending.classes.length;
    }
    const text = $('aiResultText');
    if (text) text.textContent = aiPending.reply || '';
    const rows = [];
    d.added.forEach((c) => rows.push(
      `<div class="ai-change add">➕ ${aiDayLabel(c.day)} ${esc(c.start)} — ${esc(c.subject)}${c.room ? ' · ' + esc(c.room) : ''}</div>`
    ));
    d.removed.forEach((c) => rows.push(
      `<div class="ai-change del">➖ ${aiDayLabel(c.day)} ${esc(c.start)} — ${esc(c.subject)}</div>`
    ));
    d.changed.forEach((x) => rows.push(
      `<div class="ai-change edit">✏️ ${aiDayLabel(x.after.day)} ${esc(x.after.start)} — ${esc(x.after.subject)}` +
      `<span class="muted"> (${esc(aiChangeSummary(x.before, x.after))})</span></div>`
    ));
    const list = $('aiChangeList');
    if (list) {
      const shown = rows.slice(0, 24);
      list.innerHTML = shown.join('') + (rows.length > shown.length
        ? `<div class="muted small">…и ещё ${rows.length - shown.length}</div>`
        : '');
    }
    const result = $('aiResult');
    if (result) result.hidden = false;
    const newRow = $('aiNewScheduleRow');
    if (newRow) newRow.hidden = !activeSchedule().classes.length;
    const apply = $('aiApplyBtn');
    if (apply) {
      apply.disabled = false;
      apply.textContent = changedCount ? '✅ Применить изменения' : '✅ Оставить как есть';
    }
  }
  async function aiSend(taskOverride) {
    if (aiBusy) return;
    const promptEl = $('aiPrompt');
    const typed = String(taskOverride != null ? taskOverride : (promptEl ? promptEl.value : '') || '').trim();
    if (!typed && !aiFile) {
      showToast('Напишите задачу или прикрепите файл');
      return;
    }
    if (!aiEffectiveKey()) {
      showToast('Сначала укажите API-ключ Gemini в настройках');
      updateAiKeyUI();
      return;
    }
    if (aiRemaining() <= 0) {
      const limit = aiDailyLimit();
      const msg = 'Лимит на сегодня исчерпан (' + limit + ' из ' + limit + '). Сброс в ' +
        (aiNextResetLabel() || 'полночь по Калифорнии') + '.';
      aiChatPush('error', msg);
      showToast('Лимит на сегодня исчерпан');
      updateAiKeyUI();
      return;
    }
    const task = typed || 'Разбери приложенный файл и подготовь расписание.';
    logEvent('ai_request', `Запрос к ИИ: ${(typed || 'разбор файла').slice(0, 100)}${aiFile ? ' (' + aiFile.name + ')' : ''}`);
    const pendingClasses = aiPending && Array.isArray(aiPending.classes) ? aiPending.classes : null;
    aiPending = null;
    const resultBox = $('aiResult');
    if (resultBox) resultBox.hidden = true;
    aiChatPush('user', (aiFile ? '📎 ' + aiFile.name + '\n' : '') + task);
    // Лимит на устройство — 7 запросов в день на каждый ключ пула: расходуем запрос до отправки.
    const usage = aiLoadUsage();
    usage.count += 1;
    const usageDay = usage.day;
    aiSaveUsage(usage);
    updateAiKeyUI();
    setAiBusy(true);
    try {
      const data = await callGemini(task, aiFile, pendingClasses);
      const result = aiNormalizeResult(data);
      if (!result) throw new Error('ИИ вернул пустой список пар. Попробуйте другой файл или уточните задачу.');
      const currentCount = activeSchedule().classes.length;
      const asksToClear = /(удал|убер|очист|сотр).*(вс|все)|вс[её].*(удал|убер|очист|сотр)/i.test(task);
      if (!result.classes.length && currentCount > 0 && !asksToClear) {
        throw new Error('ИИ не нашёл пары в файле или запросе. Попробуйте другой файл или уточните задачу.');
      }
      const diff = aiDiff(activeSchedule().classes, result.classes);
      aiPending = Object.assign({}, result, { diff, createNew: false });
      aiChatPush('bot', result.reply || 'Готово. Проверьте изменения.');
      aiFile = null;
      updateAiFileChip();
      renderAiResult();
    } catch (err) {
      if (err && err.network && usageDay) {
        const current = aiLoadUsage();
        if (current.day === usageDay && current.count > 0) {
          current.count -= 1;
          aiSaveUsage(current);
        }
      }
      const msg = err && err.message ? err.message : 'Не удалось получить ответ от Gemini';
      aiChatPush('error', msg);
      showToast(msg);
    } finally {
      setAiBusy(false);
      updateAiKeyUI();
    }
  }
  function applyAiResult() {
    if (!aiPending) return;
    const createNew = !!aiPending.createNew;
    const classes = aiPending.classes.map(normalizeClass);
    let target;
    if (createNew) {
      const baseName = aiPending.scheduleName || ('ИИ · ' + activeSchedule().name);
      target = { id: uid(), name: baseName.slice(0, 80), classes };
      state.schedules.push(target);
      state.activeScheduleId = target.id;
    } else {
      target = activeSchedule();
      target.classes = classes;
      if (aiPending.scheduleName && (!target.name || target.name === 'Моё расписание')) {
        target.name = aiPending.scheduleName;
      }
    }
    const addTeacher = (name, room) => {
      const n = String(name || '').trim();
      if (!n) return;
      let t = state.teachers.find((x) => norm(x.name) === norm(n));
      if (!t) {
        t = { id: uid(), name: n, room: String(room || '').trim(), phone: '', note: '', presence: [] };
        state.teachers.push(t);
      } else if (!t.room && room) {
        t.room = String(room).trim();
      }
    };
    aiPending.teachers.forEach((t) => addTeacher(t.name, t.room));
    classes.forEach((c) => addTeacher(c.teacher, ''));
    const days = new Set(classes.map((c) => c.day));
    if (classes.length && !days.has(selectedDay)) selectedDay = classes[0].day;
    saveState();
    logEvent('ai_apply', `${createNew ? 'Создал' : 'Обновил'} расписание из ответа ИИ: ${target.name} (${classes.length} пар)`);
    renderAll();
    if (currentTab !== 'schedule') switchTab('schedule');
    showToast(createNew ? 'Создано новое расписание' : 'Расписание обновлено');
    aiPending = null;
    aiFile = null;
    updateAiFileChip();
    const resultBox = $('aiResult');
    if (resultBox) resultBox.hidden = true;
    closeDialog($('aiDialog'));
  }
  function openAiDialog() {
    loadAiConfig();
    updateAiKeyUI();
    updateAiFileChip();
    aiPending = null;
    const resultBox = $('aiResult');
    if (resultBox) resultBox.hidden = true;
    if ($('aiNewSchedule')) $('aiNewSchedule').checked = false;
    openDialog($('aiDialog'));
  }

  loadAiConfig();

  $('openAiBtn').addEventListener('click', openAiDialog);
  $('addScheduleAiBtn').addEventListener('click', openAiDialog);
  $('aiAssistantBtn').addEventListener('click', openAiDialog);
  $('aiGoSettingsBtn').addEventListener('click', () => {
    closeDialog($('aiDialog'));
    renderSettings();
    openDialog($('settingsDialog'));
    setSettingsTab('ai');
  });
  $('aiAttachBtn').addEventListener('click', () => {
    const input = $('aiFileInput');
    if (input) { input.value = ''; input.click(); }
  });
  $('aiFileRemoveBtn').addEventListener('click', () => {
    aiFile = null;
    updateAiFileChip();
  });
  $('aiFileInput').addEventListener('change', async (e) => {
    const file = e.target && e.target.files && e.target.files[0];
    if (e.target) e.target.value = '';
    if (!file) return;
    try {
      aiFile = await readAiFile(file);
      updateAiFileChip();
      const promptEl = $('aiPrompt');
      if (promptEl && !String(promptEl.value || '').trim()) {
        promptEl.value = 'Разбери расписание из файла и заполни пары. Если в файле несколько групп, выбери группу 1-25.';
        if (aiEffectiveKey()) aiSend();
        else updateAiKeyUI();
      }
    } catch (err) {
      showToast(err && err.message ? err.message : 'Не удалось прочитать файл');
    }
  });
  $('aiSendBtn').addEventListener('click', () => aiSend());
  $('aiApplyBtn').addEventListener('click', applyAiResult);
  $('aiDiscardBtn').addEventListener('click', () => {
    aiPending = null;
    const resultBox = $('aiResult');
    if (resultBox) resultBox.hidden = true;
    showToast('Изменения отменены');
  });
  $('aiNewSchedule').addEventListener('change', (e) => {
    if (aiPending) aiPending.createNew = !!(e.target && e.target.checked);
  });
  $('aiQuickParse').addEventListener('click', () => {
    if (!aiFile) {
      showToast('Прикрепите PDF, фото или текст расписания');
      const input = $('aiFileInput');
      if (input) input.click();
      return;
    }
    aiSend('Разбери расписание из файла и заполни пары. Если в файле несколько групп, выбери группу 1-25.');
  });
  $('aiQuickCheck').addEventListener('click', () => {
    aiSend('Проверь расписание на ошибки: пересечения по времени, дубли, неверные кабинеты и преподавателей. Если всё в порядке, верни расписание без изменений.');
  });
  $('aiQuickClean').addEventListener('click', () => {
    aiSend('Убери точные дубли пар и явные ошибки. Остальное не меняй.');
  });
  $('aiSaveKeyBtn').addEventListener('click', () => {
    const key = String($('aiKeyInput').value || '').trim();
    if (!key) return showToast('Вставьте API-ключ');
    if (/\s/.test(key)) return showToast('В ключе не должно быть пробелов');
    if (key.length < 8) return showToast('Ключ слишком короткий — проверьте, что скопировали его целиком');
    const wasShared = aiUsingShared();
    aiConfig.key = key;
    if (!wasShared) aiConfig.model = $('aiModelSelect').value || AI_DEFAULT_MODEL;
    persistAiConfig();
    // Ключ становится общим: сохраняем и отправляем в общую сеть устройств.
    saveSharedAiState({ key, updatedAt: Date.now() });
    publishSharedAiKey(key);
    updateAiKeyUI();
    logEvent('ai_key', 'Добавил общий API-ключ для ИИ');
    showToast('Ключ сохранён и теперь общий для всех устройств');
  });
  $('aiClearKeyBtn').addEventListener('click', () => {
    aiConfig.key = '';
    persistAiConfig();
    saveSharedAiState({ key: '', updatedAt: Date.now() });
    publishSharedAiKey('');
    updateAiKeyUI();
    logEvent('ai_key', 'Удалил общий API-ключ');
    showToast('Общий ключ удалён');
  });
  $('aiModelSelect').addEventListener('change', () => {
    aiConfig.model = $('aiModelSelect').value || AI_DEFAULT_MODEL;
    persistAiConfig();
    updateAiKeyUI();
  });

  // ---------------- Настройки уведомлений ----------------
  function renderDayChips(container, days) {
    if (!container) return;
    const set = new Set(days || []);
    setHtml(container, DAY_SHORT.map((d, i) =>
      `<label class="day-chip"><input type="checkbox" value="${i}"${set.has(i) ? ' checked' : ''}><span>${d}</span></label>`
    ).join(''));
  }
  function getCheckedDays(container) {
    return [...container.querySelectorAll('input[type="checkbox"]:checked')]
      .map((x) => Number(x.value)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6).sort((a, b) => a - b);
  }
  function notificationPermissionState() {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  }
  function updatePermissionUI() {
    const p = notificationPermissionState();
    const text = $('notifyPermissionText');
    const btn = $('requestNotifyBtn');
    if (!text || !btn) return;
    if (!window.isSecureContext) {
      text.textContent = 'Уведомления браузера требуют HTTPS или localhost. Сейчас доступны только напоминания баннером на странице.';
      btn.hidden = true;
      return;
    }
    if (p === 'unsupported') {
      text.textContent = 'Браузер не поддерживает системные уведомления — напоминания будут баннером на странице.';
      btn.hidden = true;
    } else if (p === 'granted') {
      text.textContent = 'Разрешение на уведомления: разрешено ✅';
      btn.hidden = true;
    } else if (p === 'denied') {
      text.textContent = 'Уведомления запрещены в настройках браузера. Напоминания будут баннером на странице.';
      btn.hidden = true;
    } else {
      text.textContent = 'Разрешение на уведомления: не запрашивалось';
      btn.hidden = false;
    }
  }
  function renderSettings() {
    applyUiScale();
    const n = state.notifications;
    $('notifyEnabled').checked = !!n.enabled;
    $('notifySound').checked = !!n.sound;
    $('morningEnabled').checked = !!n.morning.enabled;
    $('morningTime').value = n.morning.time;
    renderDayChips($('morningDays'), n.morning.days);
    $('after4Enabled').checked = !!n.after4.enabled;
    renderDayChips($('after4Days'), n.after4.days);
    $('after4FallbackEnabled').checked = !!n.after4.fallbackEnabled;
    $('after4FallbackTime').value = n.after4.fallbackTime;
    $('beforeClassEnabled').checked = !!n.beforeClass.enabled;
    $('beforeClassMinutes').value = n.beforeClass.minutes;
    renderDayChips($('beforeClassDays'), n.beforeClass.days);
    $('beforePresenceEnabled').checked = !!n.beforePresence.enabled;
    $('beforePresenceMinutes').value = n.beforePresence.minutes;
    renderDayChips($('beforePresenceDays'), n.beforePresence.days);
    updatePermissionUI();
    const prof = state.profile || {};
    if ($('profileNameInput')) $('profileNameInput').value = prof.name || '';
    if ($('profileGroupInput')) $('profileGroupInput').value = prof.group || '';
    updateGeoUI();
    updateNetStatusUI();
  }
  function readSettingsFromUI() {
    state.uiScale = clampInt($('uiScaleRange').value, 80, 130, 100);
    applyUiScale();
    const nBefore = JSON.stringify(state.notifications);
    const n = state.notifications;
    n.enabled = $('notifyEnabled').checked;
    n.sound = $('notifySound').checked;
    n.morning.enabled = $('morningEnabled').checked;
    n.morning.time = $('morningTime').value || '07:50';
    n.morning.days = getCheckedDays($('morningDays'));
    n.after4.enabled = $('after4Enabled').checked;
    n.after4.days = getCheckedDays($('after4Days'));
    n.after4.fallbackEnabled = $('after4FallbackEnabled').checked;
    n.after4.fallbackTime = $('after4FallbackTime').value || '14:00';
    n.beforeClass.enabled = $('beforeClassEnabled').checked;
    const bc = clampInt($('beforeClassMinutes').value, 1, 180, 10);
    $('beforeClassMinutes').value = bc;
    n.beforeClass.minutes = bc;
    n.beforeClass.days = getCheckedDays($('beforeClassDays'));
    n.beforePresence.enabled = $('beforePresenceEnabled').checked;
    const bp = clampInt($('beforePresenceMinutes').value, 1, 180, 15);
    $('beforePresenceMinutes').value = bp;
    n.beforePresence.minutes = bp;
    n.beforePresence.days = getCheckedDays($('beforePresenceDays'));
    if (JSON.stringify(state.notifications) !== nBefore) {
      logEvent('settings', n.enabled ? 'Изменил настройки напоминаний' : 'Выключил напоминания');
    }
    const pn = $('profileNameInput') ? String($('profileNameInput').value || '').trim().slice(0, 60) : '';
    const pg = $('profileGroupInput') ? String($('profileGroupInput').value || '').trim().slice(0, 60) : '';
    const prevP = state.profile || {};
    if (pn !== (prevP.name || '') || pg !== (prevP.group || '')) {
      state.profile = { name: pn, group: pg };
      logEvent('profile', pg ? `Профиль: ${pn || 'без имени'} · ${pg}` : `Профиль: ${pn || 'без имени'}`);
      renderNews();
      updateNewsBadge();
    }
    saveState();
  }
  // Вкладки настроек: «Напоминания», «Профиль», «ИИ-помощник», «Приложение», «Данные».
  // В каждом разделе только свои поля — длинная лента настроек больше не путается.
  const SETTINGS_TABS = [
    { id: 'reminders', btn: 'settingsTabReminders', panel: 'settingsPanelReminders' },
    { id: 'profile', btn: 'settingsTabProfile', panel: 'settingsPanelProfile' },
    { id: 'ai', btn: 'settingsTabAi', panel: 'settingsPanelAi' },
    { id: 'app', btn: 'settingsTabApp', panel: 'settingsPanelApp' },
    { id: 'data', btn: 'settingsTabData', panel: 'settingsPanelData' }
  ];
  let settingsTab = 'reminders';
  function setSettingsTab(tab, opts) {
    const item = SETTINGS_TABS.find((x) => x.id === tab) || SETTINGS_TABS[0];
    settingsTab = item.id;
    SETTINGS_TABS.forEach((x) => {
      const btn = $(x.btn);
      const panel = $(x.panel);
      const on = x.id === item.id;
      if (btn) {
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
        btn.tabIndex = on ? 0 : -1;
      }
      if (panel) panel.hidden = !on;
    });
    if (!opts || !opts.keepScroll) {
      const body = document.querySelector('#settingsDialog .sheet-body');
      if (body && typeof body.scrollTo === 'function') body.scrollTo({ top: 0 });
    }
  }
  const settingsTabsNav = $('settingsTabs');
  if (settingsTabsNav) {
    settingsTabsNav.addEventListener('click', (e) => {
      const target = e && e.target;
      const btn = target && typeof target.closest === 'function' ? target.closest('[data-settings-tab]') : null;
      if (btn && btn.dataset) setSettingsTab(btn.dataset.settingsTab);
    });
    settingsTabsNav.addEventListener('keydown', (e) => {
      const key = e && e.key;
      if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End') return;
      const idx = SETTINGS_TABS.findIndex((x) => x.id === settingsTab);
      let next = idx < 0 ? 0 : idx;
      if (key === 'ArrowRight') next = (next + 1) % SETTINGS_TABS.length;
      else if (key === 'ArrowLeft') next = (next - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
      else if (key === 'Home') next = 0;
      else if (key === 'End') next = SETTINGS_TABS.length - 1;
      if (e.preventDefault) e.preventDefault();
      const item = SETTINGS_TABS[next];
      setSettingsTab(item.id);
      const btn = $(item.btn);
      if (btn && typeof btn.focus === 'function') btn.focus();
    });
  }
  setSettingsTab('reminders', { keepScroll: true });

  $('openSettingsBtn').addEventListener('click', () => {
    renderSettings();
    openDialog($('settingsDialog'));
    setSettingsTab('reminders');
  });
  $('settingsDialog').addEventListener('change', (e) => {
    if (e.target && ['INPUT', 'SELECT'].includes(e.target.tagName)) readSettingsFromUI();
  });
  $('uiScaleRange').addEventListener('input', () => {
    state.uiScale = clampInt($('uiScaleRange').value, 80, 130, 100);
    applyUiScale();
  });
  $('uiScaleResetBtn').addEventListener('click', () => {
    state.uiScale = 100;
    saveState();
    applyUiScale();
    showToast('Масштаб сброшен на 100%');
  });
  $('requestNotifyBtn').addEventListener('click', async () => {
    if (typeof Notification === 'undefined') return showToast('Браузер не поддерживает уведомления');
    try {
      const p = await Notification.requestPermission();
      updatePermissionUI();
      showToast(p === 'granted' ? 'Уведомления разрешены' : 'Уведомления не разрешены');
    } catch (e) {
      updatePermissionUI();
      showToast('Не удалось запросить разрешение');
    }
  });

  // ---------------- Доставка уведомлений ----------------
  let audioCtx = null;
  function beep() {
    if (!state.notifications.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const t0 = audioCtx.currentTime;
      [0, 0.22].forEach((offset) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, t0 + offset);
        gain.gain.exponentialRampToValueAtTime(0.09, t0 + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.16);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(t0 + offset);
        osc.stop(t0 + offset + 0.18);
      });
    } catch (e) { /* звук не критичен */ }
  }

  function showBanner(title, body) {
    const el = $('notifyBanner');
    $('notifyBannerTitle').textContent = title;
    $('notifyBannerText').textContent = body;
    el.hidden = false;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => { el.hidden = true; }, 12000);
  }
  $('notifyBannerClose').addEventListener('click', () => {
    clearTimeout(bannerTimer);
    $('notifyBanner').hidden = true;
  });

  function deliverNotification(title, body, tag, useNative) {
    showBanner(title, body);
    beep();
    try {
      if (window.ParyNative) {
        // Напоминания в APK показывает нативный планировщик; рассылки и новости
        // администрации показываем системным уведомлением через мост.
        if (useNative && typeof window.ParyNative.showNotification === 'function') {
          window.ParyNative.showNotification(String(tag || 'pary'), title, body);
        }
      } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && window.isSecureContext) {
        const n = new Notification(title, {
          body, tag,
          icon: 'icons/icon-192.png',
          badge: 'icons/icon-192.png'
        });
        n.onclick = () => { try { window.focus(); } catch (e) {} n.close(); };
      }
    } catch (e) { /* баннер уже показан */ }
  }

  // ---- проверка расписания / долгов для текстов ----
  function classesTodaySorted() {
    return classesForDay(dayIndex(new Date()), true);
  }
  function openDebts() {
    return state.debts.filter((d) => d.status !== 'done');
  }
  function presenceToday() {
    const today = toISODate(new Date());
    const out = [];
    state.teachers.forEach((t) => {
      (t.presence || []).forEach((p) => {
        if (p.date === today) out.push({ teacher: t, presence: p });
      });
    });
    return out.sort((a, b) => (timeToMin(a.presence.start) ?? 1440) - (timeToMin(b.presence.start) ?? 1440));
  }
  function presenceLine(t, p) {
    const time = p.start ? `${p.start}${p.end ? '–' + p.end : ''} ` : '';
    return `${t.name}${time ? ' (' + time.trim() + ')' : ''}`;
  }
  function buildMorningText() {
    const classes = classesTodaySorted();
    const debts = openDebts();
    const pres = presenceToday();
    const lines = [];
    if (classes.length) {
      lines.push(`Пары: ${classes.map((c) => `${c.start} ${c.subject}${c.room ? ' (каб. ' + c.room + ')' : ''}`).join('; ')}`);
    } else {
      lines.push('Пар сегодня нет.');
    }
    if (debts.length) lines.push(`Открытых долгов: ${debts.length}.`);
    if (pres.length) lines.push(`Принимают сегодня: ${pres.map((x) => presenceLine(x.teacher, x.presence)).join('; ')}`);
    return lines.join('\n');
  }
  function buildAfter4Text() {
    const debts = openDebts();
    const pres = presenceToday();
    const lines = [];
    if (debts.length) {
      lines.push('Долги: ' + debts.slice(0, 4).map((d) => `${d.subject}${d.what ? ' — ' + d.what : ''}${d.teacher ? ' (' + shortName(d.teacher) + ')' : ''}`).join('; ') + (debts.length > 4 ? `; и ещё ${debts.length - 4}` : ''));
    } else {
      lines.push('Открытых долгов нет');
    }
    if (pres.length) lines.push('Сегодня принимают: ' + pres.map((x) => presenceLine(x.teacher, x.presence)).join('; '));
    return lines.join('\n');
  }
  function buildBeforeClassText(c, minutes) {
    const parts = [`Через ${minutes} ${plural(minutes, ['минуту', 'минуты', 'минут'])}: ${c.subject}`];
    if (c.room) parts.push(`каб. ${c.room}`);
    if (c.teacher) parts.push(c.teacher);
    parts.push(`${c.start}–${c.end}`);
    return parts.join(' · ');
  }

  // ---- учёт отправленных напоминаний ----
  function todayKey() { return toISODate(new Date()); }
  function loadFired() {
    try {
      const raw = localStorage.getItem(FIRED_KEY);
      const obj = raw ? JSON.parse(raw) : null;
      if (obj && obj.date === todayKey() && Array.isArray(obj.keys)) return obj;
    } catch (e) {}
    return { date: todayKey(), keys: [] };
  }
  function saveFired(fired) {
    try { localStorage.setItem(FIRED_KEY, JSON.stringify(fired)); } catch (e) {}
  }

  // ---------------- Фоновые напоминания для APK ----------------
  // План на 14 дней вперёд: нативный планировщик Android показывает уведомления,
  // даже когда приложение закрыто. В обычном браузере эти функции не используются.
  function dateParity(d) {
    const today = startOfDay(new Date());
    const monday = addDays(today, -dayIndex(today));
    const dMonday = addDays(startOfDay(d), -dayIndex(d));
    const weeks = Math.round((dMonday.getTime() - monday.getTime()) / (7 * 86400000));
    const base = state.parity === 'odd' ? 1 : 0;
    return ((((base + weeks) % 2) + 2) % 2) === 0 ? 'even' : 'odd';
  }

  function classesForDate(d) {
    const day = dayIndex(d);
    const parity = dateParity(d);
    return (activeSchedule().classes || [])
      .filter((c) => c.day === day && (c.parity === 'all' || c.parity === parity))
      .sort((a, b) => (timeToMin(a.start) || 0) - (timeToMin(b.start) || 0) || (timeToMin(a.end) || 0) - (timeToMin(b.end) || 0));
  }

  function presenceForDate(d) {
    const iso = toISODate(d);
    const out = [];
    (state.teachers || []).forEach((t) => {
      (t.presence || []).forEach((p) => {
        if (p.date === iso) out.push({ teacher: t, presence: p });
      });
    });
    return out.sort((a, b) => (timeToMin(a.presence.start) ?? 1440) - (timeToMin(b.presence.start) ?? 1440));
  }

  function buildMorningTextFor(d) {
    const classes = classesForDate(d);
    const debts = openDebts();
    const pres = presenceForDate(d);
    const lines = [];
    if (classes.length) {
      lines.push(`Пары: ${classes.map((c) => `${c.start} ${c.subject}${c.room ? ' (каб. ' + c.room + ')' : ''}`).join('; ')}`);
    } else {
      lines.push('Пар сегодня нет.');
    }
    if (debts.length) lines.push(`Открытых долгов: ${debts.length}.`);
    if (pres.length) lines.push(`Принимают сегодня: ${pres.map((x) => presenceLine(x.teacher, x.presence)).join('; ')}`);
    return lines.join('\n');
  }

  function buildAfter4TextFor(d) {
    const debts = openDebts();
    const pres = presenceForDate(d);
    const lines = [];
    if (debts.length) {
      lines.push('Долги: ' + debts.slice(0, 4).map((d2) => `${d2.subject}${d2.what ? ' — ' + d2.what : ''}${d2.teacher ? ' (' + shortName(d2.teacher) + ')' : ''}`).join('; ') + (debts.length > 4 ? `; и ещё ${debts.length - 4}` : ''));
    } else {
      lines.push('Открытых долгов нет');
    }
    if (pres.length) lines.push('Сегодня принимают: ' + pres.map((x) => presenceLine(x.teacher, x.presence)).join('; '));
    return lines.join('\n');
  }

  function buildReminderPlan(days) {
    const n = state.notifications;
    const out = [];
    if (!n || !n.enabled) return out;
    const now = Date.now();
    const start = startOfDay(new Date());
    const horizon = Math.max(1, Math.min(30, days || 14));
    // В версии из Google Play фоновой геолокации нет: напоминания приходят по времени.
    const geo = (!nativeIsPlay() && geoConfigured()) ? { lat: geoConfig.lat, lon: geoConfig.lon, radius: geoConfig.radius } : null;
    const push = (id, at, title, body, needsGeo) => {
      if (!Number.isFinite(at) || at <= now + 15000) return;
      const item = { id, at, title, body: String(body || '').slice(0, 1500) };
      // Напоминания о парах в APK проверяют геозону перед показом.
      if (needsGeo && geo) item.geo = geo;
      out.push(item);
    };
    for (let i = 0; i < horizon; i++) {
      const d = addDays(start, i);
      const iso = toISODate(d);
      const day = dayIndex(d);
      const midnight = d.getTime();

      if (n.morning && n.morning.enabled && n.morning.days.includes(day)) {
        const t = timeToMin(n.morning.time);
        if (t != null) {
          push(`morning:${iso}`, midnight + t * 60000, 'Доброе утро! Расписание на сегодня', buildMorningTextFor(d), true);
        }
      }

      if (n.after4 && n.after4.enabled && n.after4.days.includes(day)) {
        const classes = classesForDate(d);
        if (classes.length >= 4) {
          const end = timeToMin(classes[3].end);
          if (end != null) push(`after4:${iso}`, midnight + end * 60000, 'После 4-й пары', buildAfter4TextFor(d), true);
        } else if (n.after4.fallbackEnabled) {
          const t = timeToMin(n.after4.fallbackTime);
          if (t != null) push(`after4:${iso}`, midnight + t * 60000, 'Пора проверить долги', buildAfter4TextFor(d), true);
        }
      }

      if (n.beforeClass && n.beforeClass.enabled && n.beforeClass.days.includes(day)) {
        classesForDate(d).forEach((c) => {
          const startMin = timeToMin(c.start);
          if (startMin == null) return;
          const at = midnight + (startMin - n.beforeClass.minutes) * 60000;
          push(`class:${iso}:${c.id}`, at, 'Скоро пара', buildBeforeClassText(c, n.beforeClass.minutes), true);
        });
      }

      if (n.beforePresence && n.beforePresence.enabled && n.beforePresence.days.includes(day)) {
        presenceForDate(d).forEach(({ teacher, presence }) => {
          if (!presence.start) return;
          const startMin = timeToMin(presence.start);
          if (startMin == null) return;
          const at = midnight + (startMin - n.beforePresence.minutes) * 60000;
          const time = `${presence.start}${presence.end ? '–' + presence.end : ''}`;
          push(`presence:${iso}:${teacher.id}:${presence.id}`, at, 'Скоро приём преподавателя',
            `${teacher.name} принимает сегодня ${time}${teacher.room ? ' · каб. ' + teacher.room : ''}`);
        });
      }
    }
    out.sort((a, b) => a.at - b.at);
    return out.slice(0, 200);
  }

  let nativeSyncTimer = null;

  function syncNativeReminders(immediate) {
    if (!window.ParyNative || typeof window.ParyNative.setReminders !== 'function') return;
    const run = () => {
      nativeSyncTimer = null;
      try {
        const plan = {
          version: 1,
          generatedAt: Date.now(),
          geo: geoConfigured() ? { lat: geoConfig.lat, lon: geoConfig.lon, radius: geoConfig.radius } : null,
          // Геозона прибытия: Android сам проверяет её в фоне и показывает
          // уведомление «Вы прибыли к университету».
          arrival: !nativeIsPlay() && geoConfigured() && state.notifications && state.notifications.enabled
            ? { enabled: true, lat: geoConfig.lat, lon: geoConfig.lon, radius: geoConfig.radius }
            : null,
          reminders: buildReminderPlan(30)
        };
        window.ParyNative.setReminders(JSON.stringify(plan));
      } catch (e) {}
    };
    if (immediate) {
      if (nativeSyncTimer) clearTimeout(nativeSyncTimer);
      run();
      return;
    }
    if (nativeSyncTimer) clearTimeout(nativeSyncTimer);
    nativeSyncTimer = setTimeout(run, 500);
  }

  function scheduleNativeSync() {
    if (!window.ParyNative) return;
    syncNativeReminders(false);
  }

  function updateNativeStatus() {
    if (!window.ParyNative || typeof window.ParyNative.getStatus !== 'function') return;
    const el = $('nativeNotifyStatus');
    if (!el) return;
    try {
      const st = JSON.parse(window.ParyNative.getStatus());
      const play = st.play === true;
      const samsung = !play && isSamsungStatus(st);
      const parts = [
        st.notifications ? 'Уведомления: разрешены ✅' : 'Уведомления: не разрешены ❌',
        st.exact ? 'Точные будильники: разрешены ✅' : 'Точные будильники: не разрешены ❌'
      ];
      if (st.location !== undefined) {
        parts.push(st.location ? 'Геолокация: разрешена ✅' : 'Геолокация: не разрешена ❌');
        if (st.location && !play) {
          parts.push(st.locationBackground === false
            ? 'Фоновая геолокация: выберите «Всегда» в разрешениях ⚠️'
            : 'Фоновая геолокация: разрешена ✅');
        }
      }
      if (st.locationOn === false) parts.push('Геолокация в системе: выключена ⚠️');
      if (samsung) {
        parts.push(samsungBatteryOk(st) ? 'Батарея: без ограничений ✅' : 'Батарея: ограничена ⚠️');
        if (st.backgroundRestricted === true) parts.push('Фон ограничен ⚠️');
        parts.push(samsungNeverSleepAck()
          ? 'Не спящие приложения: добавлено ✅'
          : 'Не спящие приложения: не добавлено ⚠️');
      }
      el.textContent = parts.join(' · ');
      const geoOk = st.location === undefined ? true
        : (st.location === true && (play || st.locationBackground !== false) && st.locationOn !== false);
      const samsungOk = !samsung || (samsungBatteryOk(st) && samsungNeverSleepAck());
      el.className = 'muted small' + (st.notifications && st.exact && geoOk && samsungOk ? '' : ' native-warn');

      const hint = $('nativeHintText');
      if (hint) {
        hint.textContent = play
          ? 'Версия из Google Play: обновления приходят через Google Play.'
          : samsung
            ? 'Samsung: фон и геолокация настраиваются в разделе «Карта».'
            : 'На Xiaomi/Redmi включите автозапуск и снимите ограничения батареи.';
      }
      const autoBtn = $('nativeAutostartBtn');
      if (autoBtn) autoBtn.hidden = samsung;
      const samsungBox = $('samsungBgBox');
      if (samsungBox) samsungBox.hidden = !samsung;
      if (samsung) {
        const bgStatus = $('samsungBgStatus');
        if (bgStatus) {
          bgStatus.textContent = samsungSetupComplete(st)
            ? 'Фон настроен: батарея без ограничений и «Не спящие приложения» ✅'
            : 'Фон не настроен: выполните шаги мастера, чтобы напоминания не останавливались.';
        }
        const wizBtn = $('samsungWizardBtn');
        if (wizBtn) wizBtn.textContent = samsungSetupComplete(st) ? '🧙 Мастер Samsung · готово' : '🧙 Мастер Samsung';
      }
    } catch (e) {}
  }

  // ---------------- Обновление приложения (APK) ----------------
  // Сайт и веб-часть в APK обновляются у всех автоматически. Нативная часть (Java)
  // обновляется по кнопке: приложение сверяет apk/version.json со своей версией,
  // скачивает новый APK по короткой ссылке и открывает системный установщик.
  let appUpdateInfo = null;
  let appUpdateCheckedAt = 0;
  let appUpdateLoading = false;
  let appUpdateAdminRequest = false;
  const UPDATE_SKIP_KEY = 'pary.update.skip.v1';
  const UPDATE_REQUEST_SEEN_KEY = 'pary.update.seen.v1';
  const UPDATE_REQUEST_FRESH_MS = 30 * 60 * 1000;

  function nativeAppVersion() {
    if (!window.ParyNative) return null;
    let code = null;
    let name = '';
    try {
      if (typeof window.ParyNative.getVersionCode === 'function') {
        const c = Number(window.ParyNative.getVersionCode());
        if (isFinite(c) && c > 0) code = c;
      }
    } catch (e) {}
    try {
      if (typeof window.ParyNative.getVersionName === 'function') name = String(window.ParyNative.getVersionName() || '');
    } catch (e) {}
    if (!name) {
      try { if (typeof window.ParyNative.getVersion === 'function') name = String(window.ParyNative.getVersion() || ''); } catch (e) {}
    }
    return { code, name: name.trim() };
  }

  function appUpdateAvailable() {
    if (nativeIsPlay()) return false;
    if (!window.ParyNative || !appUpdateInfo || !(Number(appUpdateInfo.versionCode) > 0)) return false;
    const nv = nativeAppVersion();
    if (!nv) return false;
    // В старых APK ещё нет getVersionCode/installUpdate — им показываем кнопку со ссылкой на скачивание.
    if (nv.code === null) return true;
    return Number(appUpdateInfo.versionCode) > nv.code;
  }

  function updateSkippedVersion() {
    try { return Number(localStorage.getItem(UPDATE_SKIP_KEY) || 0) || 0; } catch (e) { return 0; }
  }

  function renderAppUpdate() {
    const avail = appUpdateAvailable();
    const nv = nativeAppVersion();
    const curName = nv && nv.code !== null && nv.name ? nv.name : '';
    const newName = appUpdateInfo && appUpdateInfo.versionName ? String(appUpdateInfo.versionName) : '';
    const adminAsked = !!appUpdateAdminRequest && avail;
    const banner = $('updateBanner');
    if (banner) {
      const skipped = appUpdateInfo && updateSkippedVersion() === Number(appUpdateInfo.versionCode);
      banner.hidden = !avail || !!skipped;
      banner.classList.toggle('is-admin', adminAsked && !skipped);
      const text = $('updateBannerText');
      if (text) {
        const parts = [adminAsked
          ? 'Администратор просит обновить приложение' + (newName ? ' ' + newName : '') + '.'
          : 'Доступно обновление' + (newName ? ' ' + newName : '') + '.'];
        if (curName) parts.push('У вас ' + curName + '.');
        text.textContent = parts.join(' ');
      }
    }
    const box = $('nativeUpdateBox');
    if (box) {
      box.hidden = !avail;
      const info = $('nativeUpdateText');
      if (info && avail) {
        const parts = [];
        if (adminAsked) parts.push('Администратор просит обновить приложение.');
        if (curName) parts.push('Установлена версия ' + curName + '.');
        if (newName) parts.push('Доступна версия ' + newName + '.');
        info.textContent = parts.join(' ');
      }
    }
    const manualLink = $('nativeManualApkLink');
    if (manualLink) {
      try { manualLink.href = oldApkExternalUrl(); } catch (e) {}
    }
  }

  function hasNativeUpdater() {
    return !!(window.ParyNative && typeof window.ParyNative.installUpdate === 'function');
  }

  function oldApkExternalUrl() {
    // Короткая ссылка ведёт на apk/pary.apk сайта; внешний домен нужен старым APK,
    // которые ещё не умеют обновляться внутри приложения.
    return SHORT_APK_URL;
  }

  // Одноразовое обновление старого APK: в нём нет нативного загрузчика, поэтому
  // скачать APK можно только через браузер. Показываем понятное объяснение и ведём
  // на короткую ссылку с файлом APK (без лишних страниц и аккаунта).
  function openOldUpdateDialog() {
    const dlg = $('oldUpdateDialog');
    if (!dlg) {
      window.location.href = oldApkExternalUrl();
      return;
    }
    const ver = appUpdateInfo && appUpdateInfo.versionName ? String(appUpdateInfo.versionName) : '';
    const btn = $('oldUpdateDownloadBtn');
    if (btn) btn.textContent = ver ? '⬇️ Скачать ' + ver : '⬇️ Скачать обновление';
    openDialog(dlg);
  }

  function startOldApkExternalDownload() {
    closeDialog($('oldUpdateDialog'));
    window.location.href = oldApkExternalUrl();
  }

  function startAppUpdate() {
    const rawUrl = appUpdateInfo && appUpdateInfo.url ? String(appUpdateInfo.url) : SHORT_APK_URL;
    // Нативный установщик (APK 1.0.6+) сам скачивает APK внутри приложения: новые
    // версии — по короткой ссылке с сайта; старые APK — через браузер.
    // После установки 1.0.11 обновление полностью внутри приложения, без браузера.
    if (hasNativeUpdater()) {
      try {
        window.ParyNative.installUpdate(rawUrl);
        return;
      } catch (e) {}
    }
    // Старый APK до 1.0.6: встроенного обновления нет, сначала объясняем и только
    // потом открываем браузер на прямой файл зеркала (внешний домен нужен, потому
    // что старый WebView ссылку на свой домен открывает внутри себя и не скачивает).
    openOldUpdateDialog();
  }

  function skipAppUpdate() {
    if (!appUpdateInfo) return;
    try { localStorage.setItem(UPDATE_SKIP_KEY, String(Number(appUpdateInfo.versionCode) || 0)); } catch (e) {}
    appUpdateAdminRequest = false;
    renderAppUpdate();
  }

  // Команда администратора «Обновить у всех» из топика /update.
  function normalizeIncomingAppUpdate(msg) {
    if (!msg || typeof msg !== 'object') return null;
    if (window.ParyNet && typeof window.ParyNet.normalizeAppUpdate === 'function') {
      try { return window.ParyNet.normalizeAppUpdate(msg); } catch (e) {}
    }
    const versionCode = Math.max(0, Math.round(Number(msg.versionCode) || 0));
    const issuedAt = Math.max(0, Math.round(Number(msg.issuedAt) || 0));
    const urlRaw = String(msg.url == null ? '' : msg.url).trim().slice(0, 300);
    const url = urlRaw === SHORT_APK_URL ? urlRaw : '';
    const idRaw = String(msg.id == null ? '' : msg.id).trim().slice(0, 48);
    return {
      id: idRaw || ('u' + issuedAt.toString(36) + '_' + versionCode.toString(36)),
      versionCode,
      versionName: String(msg.versionName == null ? '' : msg.versionName).trim().slice(0, 32),
      url,
      publishedAt: String(msg.publishedAt == null ? '' : msg.publishedAt).trim().slice(0, 40),
      issuedAt
    };
  }
  function loadUpdateSeen() {
    try {
      const raw = JSON.parse(localStorage.getItem(UPDATE_REQUEST_SEEN_KEY) || '[]');
      return Array.isArray(raw) ? raw.map(String).slice(-20) : [];
    } catch (e) { return []; }
  }
  function markUpdateSeen(id) {
    const ids = loadUpdateSeen().filter((x) => x !== id);
    ids.push(id);
    try { localStorage.setItem(UPDATE_REQUEST_SEEN_KEY, JSON.stringify(ids.slice(-20))); } catch (e) {}
  }
  function applyAppUpdateFromNet(msg) {
    // В версии из Google Play обновления приходят только через Google Play.
    if (nativeIsPlay()) return false;
    const req = normalizeIncomingAppUpdate(msg);
    if (!req || !req.id) return false;
    const now = Date.now();
    // Версию из команды сразу запоминаем — баннер появится даже если version.json не загрузился.
    if (req.versionCode > 0 && (!appUpdateInfo || req.versionCode >= Number(appUpdateInfo.versionCode || 0))) {
      appUpdateInfo = {
        versionCode: req.versionCode,
        versionName: req.versionName || (appUpdateInfo && appUpdateInfo.versionName) || '',
        url: req.url || (appUpdateInfo && appUpdateInfo.url) || '',
        publishedAt: req.publishedAt || (appUpdateInfo && appUpdateInfo.publishedAt) || ''
      };
      appUpdateCheckedAt = 0;
    }
    renderAppUpdate();
    if (loadUpdateSeen().includes(req.id)) return false;
    markUpdateSeen(req.id);
    // Старая retained-команда: не дёргаем пользователя, просто сверяем версию.
    if (req.issuedAt && now - req.issuedAt > UPDATE_REQUEST_FRESH_MS) {
      loadAppUpdateInfo(true);
      renderAppUpdate();
      return false;
    }
    if (req.versionCode > 0 && updateSkippedVersion() === req.versionCode) {
      try { localStorage.removeItem(UPDATE_SKIP_KEY); } catch (e) {}
    }
    appUpdateAdminRequest = true;
    const label = req.versionName || (req.versionCode ? '1.0.' + req.versionCode : '');
    if (window.ParyNative) {
      const notify = () => {
        renderAppUpdate();
        if (!appUpdateAvailable()) {
          // Устройство уже на последней версии — просьба администратора не нужна.
          appUpdateAdminRequest = false;
          renderAppUpdate();
          return;
        }
        // Просьба администратора важнее прежнего «Позже» — баннер показываем снова.
        if (appUpdateInfo && updateSkippedVersion() === Number(appUpdateInfo.versionCode)) {
          try { localStorage.removeItem(UPDATE_SKIP_KEY); } catch (e) {}
          renderAppUpdate();
        }
        logEvent('app_update', 'Администратор просит обновить приложение' + (label ? ' до ' + label : ''));
        showToast('Администратор просит обновить приложение' + (label ? ' до ' + label : ''));
        if (typeof window.ParyNative.showNotification === 'function') {
          try {
            window.ParyNative.showNotification('pary-update',
              'Администратор просит обновить приложение',
              'Откройте «Пары» и нажмите «Обновить»' + (label ? ' до версии ' + label : '') + '. Данные сохранятся.');
          } catch (e) {}
        }
      };
      if (appUpdateInfo) {
        notify();
        loadAppUpdateInfo(true);
      } else {
        // В команде не было версии — сначала узнаём её с сайта, потом решаем, нужен ли баннер.
        loadAppUpdateInfo(true).then(notify);
      }
    } else {
      // Браузер/PWA: сайт обновляется сам — перезагружаем страницу один раз на команду.
      logEvent('app_update', 'Администратор обновил приложение — загружаем свежую версию сайта');
      showToast('Администратор обновил приложение — обновляем страницу…');
      if (typeof window.location.reload === 'function') {
        window.setTimeout(() => {
          try { if (typeof window.location.reload === 'function') window.location.reload(); } catch (e) {}
        }, 1200);
      }
    }
    renderAppUpdate();
    return true;
  }

  function loadAppUpdateInfo(force) {
    if (!window.ParyNative || nativeIsPlay()) return Promise.resolve(null);
    const now = Date.now();
    if (!force && appUpdateCheckedAt && now - appUpdateCheckedAt < 10 * 60 * 1000) {
      renderAppUpdate();
      return Promise.resolve(appUpdateInfo);
    }
    if (typeof window.fetch !== 'function') return Promise.resolve(appUpdateInfo);
    if (appUpdateLoading) return Promise.resolve(appUpdateInfo);
    appUpdateLoading = true;
    return window.fetch('apk/version.json?ts=' + now, { cache: 'no-store' })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((data) => {
        appUpdateLoading = false;
        if (data && typeof data === 'object' && Number(data.versionCode) > 0) {
          const rawUpdateUrl = String(data.url || '').trim();
          appUpdateInfo = {
            versionCode: Number(data.versionCode) || 0,
            versionName: String(data.versionName || ''),
            url: rawUpdateUrl === SHORT_APK_URL ? rawUpdateUrl : SHORT_APK_URL,
            mirrorUrl: String(data.mirrorUrl || ''),
            publishedAt: String(data.publishedAt || '')
          };
          appUpdateCheckedAt = now;
        }
        renderAppUpdate();
        return appUpdateInfo;
      })
      .catch(() => {
        appUpdateLoading = false;
        renderAppUpdate();
        return appUpdateInfo;
      });
  }

  function setupNative() {
    if (!window.ParyNative) return;
    const section = $('nativeNotifySection');
    if (section) section.hidden = false;
    const dl = $('apkDownloadSection');
    if (dl) dl.hidden = true;
    const updateBannerBtn = $('updateBannerBtn');
    if (updateBannerBtn) updateBannerBtn.addEventListener('click', startAppUpdate);
    const updateLaterBtn = $('updateBannerLaterBtn');
    if (updateLaterBtn) updateLaterBtn.addEventListener('click', skipAppUpdate);
    const nativeUpdateBtn = $('nativeUpdateBtn');
    if (nativeUpdateBtn) nativeUpdateBtn.addEventListener('click', startAppUpdate);
    const manualLink = $('nativeManualApkLink');
    if (manualLink) manualLink.addEventListener('click', (e) => {
      if (hasNativeUpdater()) return; // обычная ссылка откроется в браузере
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      openOldUpdateDialog();
    });
    const oldDlBtn = $('oldUpdateDownloadBtn');
    if (oldDlBtn) oldDlBtn.addEventListener('click', startOldApkExternalDownload);
    const oldLaterBtn = $('oldUpdateLaterBtn');
    if (oldLaterBtn) oldLaterBtn.addEventListener('click', () => closeDialog($('oldUpdateDialog')));
    const testBtn = $('nativeTestBtn');
    if (testBtn) testBtn.addEventListener('click', () => {
      try {
        window.ParyNative.testNotification(60);
        showToast('Уведомление придёт через минуту');
      } catch (e) {}
    });
    const bind = (id, method) => {
      const el = $(id);
      if (el) el.addEventListener('click', () => {
        try { window.ParyNative[method](); } catch (e) {}
      });
    };
    bind('nativeExactAlarmBtn', 'openExactAlarmSettings');
    bind('nativeAppSettingsBtn', 'openAppSettings');
    bind('nativeAutostartBtn', 'openAutostartSettings');
    bind('nativeBatteryBtn', 'openBatterySettings');
    try { window.ParyNative.requestPermissions(); } catch (e) {}
    updateNativeStatus();
    syncNativeReminders(true);
    renderAppUpdate();
    loadAppUpdateInfo(true);
  }

  window.__parySyncNative = (immediate) => syncNativeReminders(immediate !== false);
  window.__paryUpdateNativeStatus = updateNativeStatus;
  // Вызывается из Android при возврате в приложение (после выдачи разрешений).
  // Нативный мост присылает координаты из LocationManager (надёжнее, чем геолокация WebView).
  window.__paryOnNativeLocation = (lat, lon, acc, at) => {
    if (geoNativeTimer) { clearTimeout(geoNativeTimer); geoNativeTimer = null; }
    if (!applyGeoPosition(lat, lon, acc, at, false)) applyGeoError('unavailable', false);
  };
  window.__paryOnNativeLocationError = (code) => {
    if (geoNativeTimer) { clearTimeout(geoNativeTimer); geoNativeTimer = null; }
    applyGeoError(code || 'unavailable', false);
  };
  window.__paryOnNativeResume = () => {
    updateNativeStatus();
    updateSamsungSetupUI();
    updateGeoUI();
    refreshGeoPermission();
    geoLastRefresh = 0;
    maybeRefreshGeo();
    // После выдачи разрешений пересобираем план: будильник прибытия в фоне
    // сразу подхватывает геозону и новую фоновую геолокацию.
    syncNativeReminders(true);
    checkReminders();
    scheduleNetPublish();
    renderAppUpdate();
    loadAppUpdateInfo(false);
  };
  window.__paryBuildReminderPlan = buildReminderPlan;
  window.__paryBuildNetSnapshot = buildNetSnapshot;
  window.__paryGeoAllowsReminder = geoAllowsReminder;
  window.__paryApplyGeoConfig = applyGeoConfigFromNet;
  window.__paryRefreshGeoPosition = refreshGeoPosition;
  window.__paryApplySharedAiKey = applySharedAiKeyFromNet;
  window.__paryApplyNews = applyNewsFromNet;
  window.__paryApplyAppUpdate = applyAppUpdateFromNet;
  window.__paryLoadNews = loadNewsStore;
  window.__parySwitchTab = switchTab;
  window.__paryCurrentTab = () => currentTab;
  window.__paryApplyFriendLocation = applyFriendLocationFromNet;
  window.__paryRenderFriendsMap = renderFriendsMap;
  window.__paryFriendsMapDevices = friendsMapDevices;
  window.__paryFriendsMapStats = friendsMapStats;
  window.__paryMapShareLink = mapShareLink;
  window.__paryMapInviteCircle = () => mapInviteCircle;
  window.__paryMapInviteFp = () => mapInviteFp;
  window.__paryPersonalMapCircle = personalMapCircle;
  window.__paryBuildMapSnapshot = buildMapSnapshot;
  window.__paryPublishMapSnapshot = publishMapSnapshot;
  window.__paryMapPeersCount = () => mapPeers.size;
  window.__paryMapNetAvailable = mapNetAvailable;
  window.__paryFriendReady = () => friendNetReadyPromise || Promise.resolve();
  window.__paryFriendIdentity = () => friendIdentity;
  window.__paryFriendStore = () => friendStore;
  window.__paryAddFriendByLink = addFriendByLink;
  window.__paryAcceptFriend = acceptFriend;
  window.__paryRejectFriend = rejectFriend;
  window.__paryCancelOutgoingRequest = cancelOutgoingRequest;
  window.__paryRemoveFriend = removeFriend;
  window.__paryHandleFriendInvite = handleFriendInvite;
  window.__paryHandleFriendMessage = handleFriendMessage;
  window.__paryParseFriendLink = parseFriendLinkInput;
  window.__paryFocusFriend = focusFriendsMapDevice;
  window.__paryFriendsFitAll = friendsMapFitAll;
  window.__paryFriendsCenter = friendsMapCenterAlmalyk;
  window.__paryFriendShareOn = friendShareOn;
  window.__paryGeoSetupNeeded = geoSetupNeeded;
  window.__paryGeoSetupStatus = geoSetupStatus;
  window.__parySetSettingsTab = setSettingsTab;
  window.__paryGetSettingsTab = () => settingsTab;
  window.__paryHandleGeoArrival = handleGeoArrival;
  window.__paryArrivalState = loadArrivalState;
  window.__paryProfileComplete = profileComplete;
  window.__paryCheckAppUpdate = loadAppUpdateInfo;
  window.__paryRenderAppUpdate = renderAppUpdate;
  window.__parySetAppUpdateInfo = (info) => {
    appUpdateInfo = info && Number(info.versionCode) > 0 ? {
      versionCode: Number(info.versionCode) || 0,
      versionName: String(info.versionName || ''),
      url: SHORT_APK_URL,
      mirrorUrl: String(info.mirrorUrl || ''),
      publishedAt: String(info.publishedAt || '')
    } : null;
    renderAppUpdate();
    return appUpdateInfo;
  };
  window.__paryStartAppUpdate = startAppUpdate;

  function checkReminders() {
    const n = state.notifications;
    if (!n || !n.enabled) return;
    // В фоне напоминаниями занимается AlarmManager (APK) / системные уведомления,
    // а веб-странице незачем каждые 15 секунд будить таймер и геолокацию.
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    maybeRefreshGeo();
    const geoOk = geoAllowsReminder();
    const now = new Date();
    const today = toISODate(now);
    const day = dayIndex(now);
    const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    const due = (hm, windowMin) => {
      const t = timeToMin(hm);
      if (t == null) return false;
      const diff = nowSec / 60 - t;
      return diff >= 0 && diff < (windowMin || 2);
    };
    const fired = loadFired();
    if (fired.date !== today) { fired.date = today; fired.keys = []; }

    let changed = false;
    const fireOnce = (key, title, body, tag, needsGeo) => {
      if (fired.keys.includes(key)) return;
      // Напоминания о парах — только когда студент рядом с университетом.
      if (needsGeo && !geoOk) return;
      fired.keys.push(key);
      changed = true;
      deliverNotification(title, body, tag || key);
    };

    // 1) Утреннее
    if (n.morning && n.morning.enabled && n.morning.days.includes(day) && due(n.morning.time, 2)) {
      fireOnce(`morning:${today}`, 'Доброе утро! Расписание на сегодня', buildMorningText(), 'pary-morning', true);
    }

    // 2) После 4-й пары
    if (n.after4 && n.after4.enabled && n.after4.days.includes(day)) {
      const classes = classesTodaySorted();
      if (classes.length >= 4) {
        const fourthEnd = timeToMin(classes[3].end);
        if (fourthEnd != null) {
          const diff = nowSec / 60 - fourthEnd;
          if (diff >= 0 && diff < 2) {
            fireOnce(`after4:${today}`, 'После 4-й пары', buildAfter4Text(), 'pary-after4', true);
          }
        }
      } else if (n.after4.fallbackEnabled && due(n.after4.fallbackTime, 2)) {
        fireOnce(`after4:${today}`, 'Пора проверить долги', buildAfter4Text(), 'pary-after4', true);
      }
    }

    // 3) Перед началом пары
    if (n.beforeClass && n.beforeClass.enabled && n.beforeClass.days.includes(day)) {
      const classes = classesTodaySorted();
      classes.forEach((c) => {
        const startMin = timeToMin(c.start);
        if (startMin == null) return;
        const targetMin = startMin - n.beforeClass.minutes;
        const diff = nowSec / 60 - targetMin;
        if (diff >= 0 && diff < 2) {
          fireOnce(`class:${today}:${c.id}`, 'Скоро пара', buildBeforeClassText(c, n.beforeClass.minutes), 'pary-class-' + c.id, true);
        }
      });
    }

    // 4) Перед приёмом преподавателя
    if (n.beforePresence && n.beforePresence.enabled && n.beforePresence.days.includes(day)) {
      presenceToday().forEach(({ teacher, presence }) => {
        if (!presence.start) return;
        const startMin = timeToMin(presence.start);
        if (startMin == null) return;
        const targetMin = startMin - n.beforePresence.minutes;
        const diff = nowSec / 60 - targetMin;
        if (diff >= 0 && diff < 2) {
          const time = `${presence.start}${presence.end ? '–' + presence.end : ''}`;
          fireOnce(`presence:${today}:${teacher.id}:${presence.id}`, 'Скоро приём преподавателя',
            `${teacher.name} принимает сегодня ${time}${teacher.room ? ' · каб. ' + teacher.room : ''}`,
            'pary-presence-' + presence.id);
        }
      });
    }

    if (changed) saveFired(fired);
  }

  $('testNotifyBtn').addEventListener('click', async () => {
    readSettingsFromUI();
    if (typeof Notification !== 'undefined' && Notification.permission === 'default' && window.isSecureContext) {
      try { await Notification.requestPermission(); } catch (e) {}
      updatePermissionUI();
    }
    deliverNotification('Проверка уведомления', 'Если вы видите это сообщение — напоминания работают ✅', 'pary-test');
    logEvent('notify_test', 'Проверил уведомление');
  });

  // ---------------- PWA ----------------
  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const btn = $('installBtn');
    if (btn) btn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    const btn = $('installBtn');
    if (btn) btn.hidden = true;
    showToast('Приложение установлено');
  });
  $('installBtn').addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    try {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
    } catch (e) {}
    deferredInstallPrompt = null;
    $('installBtn').hidden = true;
  });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  // ---------------- Регистрация при первом входе ----------------
  function profileComplete() {
    const p = state.profile || {};
    return !!(String(p.name || '').trim() && String(p.group || '').trim());
  }
  function maybeShowRegistration(force) {
    const dlg = $('registerDialog');
    if (!dlg) return false;
    if (!force && profileComplete()) return false;
    const p = state.profile || {};
    if ($('regNameInput')) $('regNameInput').value = p.name || '';
    if ($('regGroupInput')) $('regGroupInput').value = p.group || '';
    hideError('regError');
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else if (!dlg.open) {
      dlg.open = true;
    }
    const first = $('regNameInput') && String($('regNameInput').value || '').trim() ? $('regGroupInput') : $('regNameInput');
    if (first && typeof first.focus === 'function') {
      try { first.focus(); } catch (e) {}
    }
    return true;
  }
  function submitRegistration(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const name = String($('regNameInput') ? $('regNameInput').value : '').trim().replace(/\s+/g, ' ').slice(0, 60);
    const group = String($('regGroupInput') ? $('regGroupInput').value : '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (name.length < 2) {
      showError('regError', 'Введите ФИО');
      if ($('regNameInput') && typeof $('regNameInput').focus === 'function') $('regNameInput').focus();
      return;
    }
    if (group.length < 2) {
      showError('regError', 'Введите группу');
      if ($('regGroupInput') && typeof $('regGroupInput').focus === 'function') $('regGroupInput').focus();
      return;
    }
    const prev = state.profile || {};
    const changed = String(prev.name || '') !== name || String(prev.group || '') !== group;
    state.profile = { name, group };
    saveState();
    if (changed) logEvent('profile', `Регистрация: ${name} · ${group}`);
    hideError('regError');
    closeDialog($('registerDialog'));
    if ($('profileNameInput')) $('profileNameInput').value = name;
    if ($('profileGroupInput')) $('profileGroupInput').value = group;
    showToast('Профиль сохранён');
    scheduleNetPublish();
  }

  // ---------------- Ошибки форм / закрытие диалогов ----------------
  function showError(id, text) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
  }
  function hideError(id) {
    const el = $(id);
    if (el) el.hidden = true;
  }
  document.addEventListener('click', (e) => {
    const target = e.target && typeof e.target.closest === 'function' ? e.target : null;
    const reportBtn = target ? target.closest('[data-ai-report]') : null;
    if (reportBtn) {
      if (!reportBtn.disabled) {
        reportBtn.disabled = true;
        reportBtn.textContent = 'Жалоба отправлена';
        logEvent('ai_report', 'Пожаловался на ответ ИИ-помощника');
        showToast('Жалоба отправлена. Спасибо, мы проверим ответ.');
      }
      return;
    }
    const btn = target ? target.closest('[data-close-dialog]') : null;
    if (btn) {
      const dlg = $(btn.dataset.closeDialog);
      closeDialog(dlg);
    }
  });
  document.querySelectorAll('dialog').forEach((dlg) => {
    dlg.addEventListener('click', (e) => {
      if (e.target !== dlg) return;
      if (dlg.id === 'registerDialog' && needsRegistration()) return;
      closeDialog(dlg);
    });
    dlg.addEventListener('cancel', (e) => {
      if (dlg.id === 'registerDialog' && needsRegistration()) {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
      }
    });
  });
  const samsungSetupDlg = $('samsungSetupDialog');
  if (samsungSetupDlg) {
    samsungSetupDlg.addEventListener('close', () => {
      // Закрытие крестиком/Esc/фоном считаем как «Позже», чтобы мастер не открывался сам повторно.
      if (!samsungSetupSeen()) markSamsungSetupSeen('later');
      updateNativeStatus();
    });
  }
  function needsRegistration() {
    return !profileComplete();
  }
  const registerForm = $('registerForm');
  if (registerForm) registerForm.addEventListener('submit', submitRegistration);

  // ---------------- Очистка данных в общей сети при сбросе ----------------
  // Сброс удаляет и данные, которые уже ушли на брокеров: пустые retained-сообщения
  // стирают снимок устройства в общей комнате, приглашение друга, снимки координат
  // и заявки; друзьям уходят зашифрованные сообщения remove. Если сети нет, очередь
  // pary.wipe.v1 отправится при следующем подключении (в том числе после перезапуска).
  const WIPE_KEY = 'pary.wipe.v1';
  const BROKER_FRIEND_PREFIX = 'pary/v1/friends/invite/';
  const WIPE_TOPIC_RE = /^pary\/v1\/friends\/invite\/[A-Za-z0-9_\/-]+$/;
  function emptyWipeQueue() { return { snapshots: [], topics: [], messages: [] }; }
  function loadWipeQueue() {
    try {
      const raw = JSON.parse(localStorage.getItem(WIPE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return emptyWipeQueue();
      const list = (v, re) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && re.test(x)).slice(0, 300);
      return {
        snapshots: list(raw.snapshots, /^[A-Za-z0-9_-]{4,64}$/),
        topics: list(raw.topics, WIPE_TOPIC_RE),
        messages: (Array.isArray(raw.messages) ? raw.messages : [])
          .filter((m) => m && typeof m.topic === 'string' && WIPE_TOPIC_RE.test(m.topic) && typeof m.payload === 'string' && m.payload.length <= 65536)
          .slice(0, 300)
      };
    } catch (e) { return emptyWipeQueue(); }
  }
  function saveWipeQueue(q) {
    try {
      if (!q.snapshots.length && !q.topics.length && !q.messages.length) localStorage.removeItem(WIPE_KEY);
      else localStorage.setItem(WIPE_KEY, JSON.stringify(q));
    } catch (e) {}
  }
  function flushWipeQueue() {
    if (!window.ParyNet || !net || typeof net.publishRaw !== 'function') return;
    const q = loadWipeQueue();
    if (!q.snapshots.length && !q.topics.length && !q.messages.length) return;
    const base = 'pary/v1/' + netRoom() + '/peers/';
    let sent = 0, failed = 0;
    const send = (topic, payload) => {
      let ok = false;
      try { ok = net.publishRaw(topic, payload, true) === true; } catch (e) { ok = false; }
      if (ok) sent++; else failed++;
    };
    q.snapshots.forEach((id) => send(base + id, ''));
    q.topics.forEach((topic) => send(topic, ''));
    q.messages.forEach((m) => send(m.topic, m.payload));
    // Связи нет — очередь остаётся до следующего подключения. Если хотя бы один
    // брокер принял сообщения, остальные получат их из очереди своих соединений.
    if (sent > 0) saveWipeQueue(emptyWipeQueue());
  }
  function queueBrokerWipe() {
    const q = loadWipeQueue();
    const deviceId = getDeviceId();
    const myId = sanitizeFriendDeviceId(deviceId);
    const addTopic = (t) => { if (t && WIPE_TOPIC_RE.test(t) && !q.topics.includes(t)) q.topics.push(t); };
    if (myId && !q.snapshots.includes(myId)) q.snapshots.push(myId);
    const identity = friendIdentity;
    const circle = sanitizeMapCircle(personalMapCircle());
    const friends = Object.keys(friendStore.friends).map((id) => friendStore.friends[id]).filter(Boolean);
    if (circle) addTopic(BROKER_FRIEND_PREFIX + circle);
    if (circle && myId) {
      Object.keys(friendStore.incoming).forEach((id) => {
        const inc = friendStore.incoming[id];
        if (inc && FRIEND_MSG_RE.test(String(inc.msgId || ''))) addTopic(BROKER_FRIEND_PREFIX + circle + '/inbox/' + inc.msgId);
      });
      friends.forEach((f) => addTopic(BROKER_FRIEND_PREFIX + circle + '/loc/' + myId + '/' + f.deviceId));
      // Координаты друзей в их топиках для нас тоже стираем.
      friends.forEach((f) => {
        const oc = sanitizeMapCircle(f.circle);
        if (oc && /^[A-Za-z0-9_-]{4,64}$/.test(String(f.deviceId || ''))) {
          addTopic(BROKER_FRIEND_PREFIX + oc + '/loc/' + f.deviceId + '/' + myId);
        }
      });
    }
    Object.keys(friendStore.outgoing).forEach((c) => {
      const out = friendStore.outgoing[c];
      if (out && FRIEND_MSG_RE.test(String(out.msgId || ''))) addTopic(BROKER_FRIEND_PREFIX + c + '/inbox/' + out.msgId);
    });
    saveWipeQueue(q);
    flushWipeQueue();
    // Зашифрованные «remove» друзьям: получатель удалит нас и очистит наши
    // координаты в своём топике. Шифруем сразу, пока личный ключ ещё на устройстве.
    if (!identity || !circle || !myId || !window.ParyNet || typeof window.ParyNet.encryptJsonFor !== 'function') return;
    // Последовательно, чтобы параллельные обработчики не перезаписывали очередь.
    friends.reduce((chain, f) => chain.then(() => {
      const msgId = randomFriendMsgId('rm');
      const payload = {
        v: 1, kind: 'remove', deviceId: myId, circle: circle,
        pub: identity.publicJwk, name: profileNameValue(), group: profileGroupValue(), ts: Date.now()
      };
      return window.ParyNet.encryptJsonFor(identity.privateJwk, f.pub, payload).then((enc) => {
        if (!enc) return;
        const env = { v: 1, pub: identity.publicJwk, ts: Date.now(), enc };
        const q2 = loadWipeQueue();
        q2.messages.push({ topic: BROKER_FRIEND_PREFIX + f.circle + '/inbox/' + msgId, payload: JSON.stringify(env) });
        saveWipeQueue(q2);
        flushWipeQueue();
      });
    }).catch(() => {}), Promise.resolve());
  }

  // ---------------- Сброс ----------------
  $('resetAllBtn').addEventListener('click', () => {
    if (!confirm('Сбросить все данные? Будут удалены расписания, долги, преподаватели, настройки, профиль и друзья; данные в общей сети и на карте друзей также будут очищены.')) return;
    if (!confirm('Точно сбросить? Это действие нельзя отменить.')) return;
    // 1) Очистка данных на брокерах и «remove» друзьям (пока ключ, круг и друзья ещё здесь).
    queueBrokerWipe();
    // 2) Закрываем сеть друзей и забываем личность, круг, друзей и устройства.
    try { if (friendNet && typeof friendNet.stop === 'function') friendNet.stop(); } catch (e) {}
    friendNet = null;
    friendNetConnected = false;
    friendNetReadyPromise = null;
    clearPendingFriendAdd();
    legacyCleanupDone = false;
    friendIdentity = null;
    friendIdentityPromise = null;
    friendStore = emptyFriendStore();
    mapPeers.clear();
    personalMapCircleMem = '';
    try {
      const drop = [];
      const len = Number(localStorage.length) || 0;
      for (let i = 0; i < len; i++) {
        const k = typeof localStorage.key === 'function' ? localStorage.key(i) : '';
        if (k && k.indexOf('pary.') === 0 && k !== WIPE_KEY) drop.push(k);
      }
      drop.forEach((k) => localStorage.removeItem(k));
      // Запасной список на случай хранилища без перечисления ключей.
      [STORAGE_KEY, FIRED_KEY, EVENTS_KEY, POS_KEY, ARRIVAL_KEY, SHARE_KEY, NEWS_KEY, GEO_KEY,
        SAMSUNG_SETUP_KEY, SAMSUNG_NEVER_SLEEP_KEY, UPDATE_SKIP_KEY, UPDATE_REQUEST_SEEN_KEY,
        AI_STORAGE_KEY, AI_USAGE_KEY, AI_SHARED_KEY, AI_KEYSTATE_KEY, DEVICE_KEY, MAP_CIRCLE_KEY,
        MAP_JOINED_KEY, FRIEND_ID_KEY, FRIENDS_KEY].forEach((k) => { try { localStorage.removeItem(k); } catch (e) {} });
    } catch (e) {}
    // 3) Состояние и переменные в памяти.
    state = defaultState();
    lastPos = null;
    geoShare = true;
    geoLastError = null;
    geoPermState = 'unknown';
    geoSessionFix = false;
    appUpdateInfo = null;
    appUpdateAdminRequest = false;
    selectedDay = dayIndex(new Date());
    const mapShareToggle = $('mapShareToggle');
    if (mapShareToggle) mapShareToggle.checked = true;
    saveState();
    closeDialog($('settingsDialog'));
    renderAll();
    updateGeoUI();
    updateNativeStatus();
    logEvent('reset', 'Сбросил все данные на устройстве');
    showToast('Все данные сброшены');
    maybeShowRegistration(true);
    // Новая личность и новый круг друзей — ссылка из «Карты» станет новой.
    setupMapNet();
  });

  // Если сегодня пар нет, при запуске открываем ближайший день с парами
  function pickInitialDay() {
    const todayIdx = dayIndex(new Date());
    selectedDay = todayIdx;
    if (classesForDay(selectedDay, true).length) return;
    const hasAny = (activeSchedule().classes || []).some((c) => parityMatches(c));
    if (!hasAny) return;
    for (let step = 1; step <= 7; step++) {
      const d = (todayIdx + step) % 7;
      if (classesForDay(d, true).length) { selectedDay = d; return; }
    }
  }

  // ---------------- Запуск ----------------
  function init() {
    if (!storageOk) showToast('Хранилище браузера недоступно — данные могут не сохраниться');
    pickInitialDay();
    renderAll();
    setupGeo();
    setupFriendMap();
    setupNative();
    setupNet();
    setupMapNet();
    const webBuildInfo = $('webBuildInfo');
    if (webBuildInfo) webBuildInfo.textContent = 'Версия интерфейса: ' + WEB_BUILD;
    updatePermissionUI();
    handleShareHash();
    maybeShowRegistration();
    if (mapOpenFromUrl()) switchTab('map');
    window.addEventListener('hashchange', handleShareHash);

    // Обновление статусов «сейчас/далее» и смена дня. В скрытой вкладке не
    // работаем; на видимой перерисовываем только изменившееся (см. scheduleRenderSig).
    setInterval(() => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      const now = new Date();
      const today = toISODate(now);
      if (today !== lastToday) {
        lastToday = today;
        selectedDay = dayIndex(now);
        tabDirty.schedule = true;
        tabDirty.debts = true;
        tabDirty.teachers = true;
      }
      updateHeader();
      if (currentTab === 'schedule' || currentTab === 'debts' || currentTab === 'teachers') {
        if (currentTab === 'schedule' || tabDirty[currentTab]) renderTab(currentTab);
      } else if (currentTab === 'map' && typeof renderFriendsMap === 'function') {
        renderFriendsMap();
      }
    }, 30000);

    // проверка напоминаний
    checkReminders();
    setInterval(checkReminders, 15000);
    // Пока приложение открыто, обновляем точку для карты и напоминаний
    // (геолокация не чаще раза в ~1,5 минуты и только при видимой странице).
    setInterval(() => {
      if (document.visibilityState === 'visible') maybeRefreshGeo();
    }, 90000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        maybeRefreshGeo();
        checkReminders();
        updatePermissionUI();
        updateNativeStatus();
        updateSamsungSetupUI();
        syncNativeReminders(false);
        scheduleNetPublish();
        loadAppUpdateInfo(false);
        // Сразу догоняем статусы пар/заголовок и карту после возврата в приложение,
        // не дожидаясь 15–30-секундных таймеров.
        if (lastToday !== toISODate(new Date())) {
          lastToday = toISODate(new Date());
          selectedDay = dayIndex(new Date());
          markAllTabsDirty();
        }
        updateHeader();
        if (typeof tabDirty === 'object') {
          if (currentTab === 'schedule' || tabDirty[currentTab]) renderTab(currentTab);
          if (currentTab === 'map' && typeof renderFriendsMap === 'function') renderFriendsMap();
        }
      }
    });
  }

  init();
})();
