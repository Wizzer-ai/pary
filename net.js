/* ============================================================
   Пары — децентрализованная сеть устройств (без своего сервера).
   Каждое устройство само публикует свой снимок (профиль, расписание,
   события, геозону) в общую комнату через публичные MQTT-брокеры.
   Админ-панель подписана на комнату и собирает снимки всех устройств.

   Реализован минимальный MQTT 3.1.1 поверх WebSocket (QoS 0),
   без внешних библиотек. Работает в браузере, WebView и Node.js 22+.
   ============================================================ */
(function (root) {
  'use strict';

  const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const dec = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

  // ---------------- Кодирование/декодирование MQTT ----------------
  function utf8Bytes(str) {
    if (enc) return enc.encode(String(str));
    throw new Error('TextEncoder is not available');
  }
  function utf8String(bytes) {
    if (dec) return dec.decode(bytes);
    throw new Error('TextDecoder is not available');
  }
  function concatBytes(parts) {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }
  function encodeRemainingLength(len) {
    const out = [];
    let x = Math.max(0, len | 0);
    do {
      let b = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) b |= 128;
      out.push(b);
    } while (x > 0);
    return Uint8Array.from(out);
  }
  function decodeRemainingLength(buf, offset) {
    let multiplier = 1, value = 0, i = offset;
    while (i < buf.length) {
      const b = buf[i++];
      value += (b & 127) * multiplier;
      if ((b & 128) === 0) return { value, bytes: i - offset };
      multiplier *= 128;
      if (multiplier > 128 * 128 * 128) return null;
    }
    return null;
  }
  function encodeString(str) {
    const b = utf8Bytes(str);
    if (b.length > 65535) throw new Error('MQTT string too long');
    const out = new Uint8Array(2 + b.length);
    out[0] = (b.length >> 8) & 255;
    out[1] = b.length & 255;
    out.set(b, 2);
    return out;
  }
  function packet(typeFlags, bodyParts) {
    const body = concatBytes(bodyParts);
    return concatBytes([Uint8Array.of(typeFlags), encodeRemainingLength(body.length), body]);
  }
  function buildConnect(clientId, keepAlive) {
    const vh = Uint8Array.of(0, 4, 0x4d, 0x51, 0x54, 0x54, 4, 0x02, ((keepAlive || 60) >> 8) & 255, (keepAlive || 60) & 255);
    return packet(0x10, [vh, encodeString(clientId)]);
  }
  function buildSubscribe(packetId, topic) {
    const id = Uint8Array.of((packetId >> 8) & 255, packetId & 255);
    return packet(0x82, [id, encodeString(topic), Uint8Array.of(0)]);
  }
  function buildUnsubscribe(packetId, topic) {
    const id = Uint8Array.of((packetId >> 8) & 255, packetId & 255);
    return packet(0xa2, [id, encodeString(topic)]);
  }
  function buildPublish(topic, payload, retain) {
    return packet(retain ? 0x31 : 0x30, [encodeString(topic), utf8Bytes(payload)]);
  }
  function buildPingreq() { return Uint8Array.of(0xc0, 0x00); }
  function buildDisconnect() { return Uint8Array.of(0xe0, 0x00); }

  function parsePublish(payload) {
    if (payload.length < 2) return null;
    const tlen = (payload[0] << 8) | payload[1];
    if (payload.length < 2 + tlen) return null;
    const topic = utf8String(payload.subarray(2, 2 + tlen));
    const body = payload.subarray(2 + tlen);
    return { topic, payload: utf8String(body) };
  }

  // ---------------- MQTT-соединение поверх WebSocket ----------------
  class MqttConnection {
    constructor(url, opts) {
      opts = opts || {};
      this.url = url;
      this.clientId = String(opts.clientId || ('pary_' + Math.random().toString(16).slice(2, 10))).slice(0, 40);
      this.keepAlive = Math.max(15, Number(opts.keepAlive) || 45);
      this.onPublish = opts.onPublish || function () {};
      this.onStatus = opts.onStatus || function () {};
      this.onConnect = opts.onConnect || function () {};
      this.topics = new Set();
      this.queue = new Map();
      this.ws = null;
      this.connected = false;
      this.closed = false;
      this.buf = new Uint8Array(0);
      this.packetId = 1;
      this.retry = 0;
      this.pingTimer = null;
      this.retryTimer = null;
      this.WebSocketImpl = opts.WebSocket || root.WebSocket || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    }

    _setTimer(fn, ms) {
      const t = (root.setTimeout || setTimeout)(fn, ms);
      return t;
    }
    _clearTimer(t) {
      if (!t) return;
      (root.clearTimeout || clearTimeout)(t);
    }

    connect() {
      if (this.closed) return;
      const WS = this.WebSocketImpl;
      if (!WS) { this.onStatus(false, 'no-websocket'); return; }
      let ws;
      try {
        ws = new WS(this.url, 'mqtt');
      } catch (e) {
        this._scheduleReconnect();
        return;
      }
      this.ws = ws;
      try { ws.binaryType = 'arraybuffer'; } catch (e) {}
      ws.onopen = () => {
        if (this.ws !== ws) return;
        try { ws.send(buildConnect(this.clientId, this.keepAlive)); } catch (e) {}
      };
      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        const data = ev.data;
        if (!data) return;
        let bytes;
        if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
        else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        else return;
        this._feed(bytes);
      };
      ws.onerror = () => {
        if (this.ws !== ws) return;
        try { ws.close(); } catch (e) {}
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this._onDown();
      };
    }

    _onDown() {
      const was = this.connected;
      this.connected = false;
      if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
      this.onStatus(false, was ? 'disconnected' : 'unreachable');
      if (!this.closed) this._scheduleReconnect();
    }

    _scheduleReconnect() {
      if (this.closed || this.retryTimer) return;
      const delay = Math.min(30000, 2000 * Math.pow(2, Math.min(4, this.retry++)));
      this.retryTimer = this._setTimer(() => {
        this.retryTimer = null;
        this.connect();
      }, delay);
    }

    _feed(chunk) {
      this.buf = this.buf.length ? concatBytes([this.buf, chunk]) : chunk.slice();
      for (;;) {
        if (this.buf.length < 2) return;
        const header = this.buf[0];
        const type = header >> 4;
        const flags = header & 15;
        const rl = decodeRemainingLength(this.buf, 1);
        if (!rl) return;
        const total = 1 + rl.bytes + rl.value;
        if (this.buf.length < total) return;
        const body = this.buf.subarray(1 + rl.bytes, total);
        this.buf = this.buf.subarray(total);
        this._handlePacket(type, flags, body);
      }
    }

    _handlePacket(type, flags, body) {
      if (type === 2) { // CONNACK
        if (body.length >= 2 && body[1] === 0) {
          this.connected = true;
          this.retry = 0;
          for (const t of this.topics) this._sendSubscribe(t);
          for (const [topic, item] of this.queue) this._sendPublish(topic, item.payload, item.retain);
          this.queue.clear();
          if (this.pingTimer) clearInterval(this.pingTimer);
          this.pingTimer = setInterval(() => {
            if (this.connected) { try { this.ws && this.ws.send(buildPingreq()); } catch (e) {} }
          }, Math.max(10000, (this.keepAlive - 10) * 1000));
          this.onStatus(true, 'connected');
          this.onConnect();
        } else {
          // Сервер не принял подключение (например, плохой clientId) — пробуем ещё раз.
          try { this.ws && this.ws.close(); } catch (e) {}
        }
        return;
      }
      if (type === 3) { // PUBLISH (QoS 0)
        const qos = (flags >> 1) & 3;
        const parsed = parsePublish(body);
        if (!parsed) return;
        if (qos > 0) return; // мы подписываемся только на QoS 0
        try { this.onPublish(parsed.topic, parsed.payload); } catch (e) {}
        return;
      }
      // SUBACK (9), PINGRESP (13), UNSUBACK (11) — ничего не делаем
    }

    _sendSubscribe(topic) {
      if (!this.ws || !this.connected) return;
      const id = this.packetId = (this.packetId % 65000) + 1;
      try { this.ws.send(buildSubscribe(id, topic)); } catch (e) {}
    }
    _sendPublish(topic, payload, retain) {
      if (!this.ws || !this.connected) return false;
      try { this.ws.send(buildPublish(topic, payload, !!retain)); return true; } catch (e) { return false; }
    }

    subscribe(topic) {
      this.topics.add(topic);
      if (this.connected) this._sendSubscribe(topic);
    }
    unsubscribe(topic) {
      this.topics.delete(topic);
      if (!this.connected || !this.ws) return;
      const id = this.packetId = (this.packetId % 65000) + 1;
      try { this.ws.send(buildUnsubscribe(id, topic)); } catch (e) {}
    }
    publish(topic, payload, retain) {
      if (typeof payload !== 'string') payload = JSON.stringify(payload);
      if (!this._sendPublish(topic, payload, retain)) {
        this.queue.set(topic, { payload, retain: !!retain });
        return false;
      }
      return true;
    }
    close() {
      this.closed = true;
      if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
      this._clearTimer(this.retryTimer);
      this.retryTimer = null;
      const ws = this.ws;
      this.ws = null;
      this.connected = false;
      if (ws) {
        try { ws.readyState === 1 && ws.send(buildDisconnect()); } catch (e) {}
        try { ws.close(); } catch (e) {}
      }
    }
  }

  // ---------------- География ----------------
  function distanceMeters(lat1, lon1, lat2, lon2) {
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
  function normalizeGeo(geo) {
    const g = geo && typeof geo === 'object' ? geo : {};
    const lat = Number(g.lat), lon = Number(g.lon);
    const hasCoords = g.lat !== null && g.lat !== undefined && g.lat !== '' && Number.isFinite(lat)
      && g.lon !== null && g.lon !== undefined && g.lon !== '' && Number.isFinite(lon)
      && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
    const radius = Number.isFinite(Number(g.radius)) ? Math.min(5000, Math.max(50, Math.round(Number(g.radius)))) : 300;
    return {
      enabled: g.enabled !== false,
      lat: hasCoords ? Math.round(lat * 1e6) / 1e6 : null,
      lon: hasCoords ? Math.round(lon * 1e6) / 1e6 : null,
      radius,
      updatedAt: Number(g.updatedAt) || 0
    };
  }
  function geoConfigured(geo) {
    const g = normalizeGeo(geo);
    return !!(g.enabled && g.lat !== null && g.lon !== null);
  }
  function insideGeo(point, geo) {
    if (!point || !geoConfigured(geo)) return null;
    const d = distanceMeters(point.lat, point.lon, normalizeGeo(geo).lat, normalizeGeo(geo).lon);
    return d !== null && d <= normalizeGeo(geo).radius;
  }

  // ---------------- Сообщения, новости и рассылки администрации ----------------
  // Список последних сообщений хранится retained-сообщением в топике /news:
  // новое устройство сразу получает актуальные новости, а уже виденные
  // сообщения не показываются повторно (дедупликация по id).
  const NEWS_KINDS = ['news', 'message', 'important'];
  const NEWS_MAX_ITEMS = 30;
  function newsHash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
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
  function normalizeNews(items) {
    if (!Array.isArray(items)) return [];
    const map = new Map();
    for (const it of items) {
      const n = normalizeNewsItem(it);
      if (n) map.set(n.id, n);
    }
    return [...map.values()]
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
      .slice(0, NEWS_MAX_ITEMS);
  }

  // ---------------- Обновление приложений у всех ----------------
  // Админ-панель публикует retained-команду в топик /update. Устройства сразу
  // проверяют apk/version.json и показывают баннер обновления (Android) или
  // перезагружают сайт (браузер). Молча установить APK Android не позволяет —
  // пользователь подтверждает установку в системном установщике.
  // APK раздаётся по короткой ссылке (редирект на apk/pary.apk сайта) — без лишних страниц и аккаунта.
  const APP_UPDATE_URL_RE = /^https:\/\/is\.gd\/pary25apk$/;
  function normalizeAppUpdate(src) {
    if (!src || typeof src !== 'object') return null;
    const versionCode = Math.min(999999999, Math.max(0, Math.round(Number(src.versionCode) || 0)));
    const issuedAt = Math.max(0, Math.round(Number(src.issuedAt) || 0));
    const idRaw = String(src.id == null ? '' : src.id).trim().slice(0, 48);
    const id = idRaw || ('u' + issuedAt.toString(36) + '_' + versionCode.toString(36));
    const urlRaw = String(src.url == null ? '' : src.url).trim().slice(0, 300);
    const url = APP_UPDATE_URL_RE.test(urlRaw) ? urlRaw : '';
    return {
      id,
      versionCode,
      versionName: String(src.versionName == null ? '' : src.versionName).trim().slice(0, 32),
      url,
      publishedAt: String(src.publishedAt == null ? '' : src.publishedAt).trim().slice(0, 40),
      issuedAt
    };
  }

  // ---------------- Сводка для админ-панели ----------------
  function scheduleSignature(schedule) {
    const cls = Array.isArray(schedule && schedule.classes) ? schedule.classes : [];
    return cls.map((c) => [c.day, c.start, c.end, c.subject, c.room || '', c.parity || 'all'].join('|')).sort().join(';');
  }
  function latestPeers(peers) {
    const map = new Map();
    (peers || []).forEach((p) => {
      if (!p || typeof p !== 'object') return;
      const id = String(p.deviceId || '').slice(0, 64);
      if (!id) return;
      const prev = map.get(id);
      if (!prev || (Number(p.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) map.set(id, p);
    });
    return [...map.values()].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }
  function summarizePeers(peers, now) {
    const ts = Number(now) || Date.now();
    const list = latestPeers(peers).map((p) => {
      const updatedAt = Number(p.updatedAt) || 0;
      return Object.assign({}, p, {
        online: ts - updatedAt < 3 * 60 * 1000,
        lastSeenAgo: updatedAt ? Math.max(0, Math.round((ts - updatedAt) / 1000)) : null
      });
    });
    const groupsMap = new Map();
    const signatures = new Map();
    list.forEach((p) => {
      const gname = String(p.group || '').trim() || 'Без группы';
      if (!groupsMap.has(gname)) groupsMap.set(gname, { name: gname, devices: [], schedules: [] });
      const g = groupsMap.get(gname);
      g.devices.push(p);
      const seen = new Set();
      (Array.isArray(p.schedules) ? p.schedules : []).forEach((s) => {
        const sig = scheduleSignature(s);
        if (seen.has(sig)) return;
        seen.add(sig);
        let entry = g.schedules.find((x) => x.sig === sig);
        if (!entry) {
          entry = { sig, name: s.name || 'Расписание', classes: Array.isArray(s.classes) ? s.classes : [], devices: [] };
          g.schedules.push(entry);
        }
        entry.devices.push(p.deviceId);
      });
    });
    const groups = [...groupsMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    groups.forEach((g) => {
      g.schedules.forEach((s) => { signatures.set(s.sig, (signatures.get(s.sig) || 0) + 1); });
    });
    const events = [];
    list.forEach((p) => {
      (Array.isArray(p.events) ? p.events : []).forEach((e) => {
        if (!e || typeof e !== 'object') return;
        events.push({
          t: Number(e.t) || 0,
          type: String(e.type || ''),
          text: String(e.text || ''),
          deviceId: p.deviceId,
          name: String(p.name || '').trim(),
          group: String(p.group || '').trim()
        });
      });
    });
    events.sort((a, b) => b.t - a.t);
    return {
      devices: list,
      groups,
      events: events.slice(0, 200),
      stats: {
        total: list.length,
        online: list.filter((p) => p.online).length,
        groups: groups.length,
        schedules: new Set(list.flatMap((p) => (Array.isArray(p.schedules) ? p.schedules : []).map(scheduleSignature))).size
      }
    };
  }

  // ---------------- Сеть: несколько брокеров одновременно ----------------
  // Каждое устройство подключается ко всем брокерам из списка и публикует
  // снимок во все. Достаточно, чтобы хотя бы один брокер был доступен.
  function connect(opts) {
    opts = opts || {};
    const room = String(opts.room || '').trim();
    const brokers = Array.isArray(opts.brokers) ? opts.brokers.filter(Boolean) : [];
    const handlers = {
      onPeer: opts.onPeer || function () {},
      onConfig: opts.onConfig || function () {},
      onAiKey: opts.onAiKey || function () {},
      onNews: opts.onNews || function () {},
      onUpdate: opts.onUpdate || function () {},
      onPing: opts.onPing || function () {},
      onStatus: opts.onStatus || function () {}
    };
    const base = 'pary/v1/' + room;
    const topicConfig = base + '/config';
    const topicPeers = base + '/peers/';
    const topicAiKey = base + '/ai';
    const topicNews = base + '/news';
    const topicUpdate = base + '/update';
    const topicPing = base + '/ping';
    const clientId = String(opts.clientId || ('pary_' + Math.random().toString(16).slice(2, 10))).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20) || 'pary_client';
    const conns = [];
    const status = new Map();
    let lastSnapshot = null;
    let stopped = false;

    function emitStatus() {
      const connected = [...status.entries()].filter(([, v]) => v).map(([k]) => k);
      handlers.onStatus({ connected: connected.length > 0, connectedBrokers: connected, total: conns.length });
    }

    if (!room || !brokers.length) {
      handlers.onStatus({ connected: false, connectedBrokers: [], total: 0, disabled: true });
      return { publishSnapshot() {}, publishConfig() {}, publishAiKey() {}, publishNews() {}, publishUpdate() {}, ping() {}, stop() {}, isConnected: () => false, room, base };
    }

    brokers.forEach((url, idx) => {
      const conn = new MqttConnection(url, {
        clientId: (clientId + '_' + idx).slice(0, 23),
        WebSocket: opts.WebSocket,
        onStatus: (up) => {
          status.set(url, up);
          emitStatus();
        },
        onConnect: () => {
          conn.subscribe(topicConfig);
          conn.subscribe(topicAiKey);
          conn.subscribe(topicNews);
          conn.subscribe(topicUpdate);
          conn.subscribe(topicPeers + '+');
          conn.subscribe(topicPing);
          if (lastSnapshot) conn.publish(topicPeers + lastSnapshot.deviceId, lastSnapshot, true);
        },
        onPublish: (topic, payload) => {
          let data;
          try { data = JSON.parse(payload); } catch (e) { return; }
          if (!data || typeof data !== 'object') return;
          if (topic === topicConfig) {
            if (String(data.room || room) !== room) return;
            handlers.onConfig(data, url);
          } else if (topic === topicAiKey) {
            if (String(data.room || room) !== room) return;
            handlers.onAiKey(data, url);
          } else if (topic === topicNews) {
            if (String(data.room || room) !== room) return;
            handlers.onNews(data, url);
          } else if (topic === topicUpdate) {
            if (String(data.room || room) !== room) return;
            handlers.onUpdate(data, url);
          } else if (topic.startsWith(topicPeers)) {
            if (data.v !== 1 || !data.deviceId) return;
            handlers.onPeer(data, url);
          } else if (topic === topicPing) {
            if (!data.nonce || data.from === clientId) return;
            handlers.onPing(data, url);
          }
        }
      });
      conns.push(conn);
      conn.connect();
    });

    return {
      room,
      base,
      isConnected() { return [...status.values()].some(Boolean); },
      publishSnapshot(snapshot) {
        if (stopped || !snapshot || !snapshot.deviceId) return;
        lastSnapshot = snapshot;
        conns.forEach((c) => c.publish(topicPeers + snapshot.deviceId, snapshot, true));
      },
      publishConfig(cfg) {
        if (stopped) return;
        const body = Object.assign({ v: 1, room, updatedAt: Date.now() }, cfg || {});
        conns.forEach((c) => c.publish(topicConfig, body, true));
      },
      // Сообщения, новости и рассылки администрации: retained-снимок списка.
      publishNews(items) {
        if (stopped) return;
        const body = { v: 1, room, items: normalizeNews(items), updatedAt: Date.now() };
        conns.forEach((c) => c.publish(topicNews, body, true));
      },
      // Команда администратора «Обновить у всех»: retained-сообщение в комнате.
      publishUpdate(info) {
        if (stopped) return;
        const src = Object.assign({}, info && typeof info === 'object' ? info : {});
        src.issuedAt = Number(src.issuedAt) || Date.now();
        const n = normalizeAppUpdate(src);
        const body = Object.assign({ v: 1, room }, n);
        conns.forEach((c) => c.publish(topicUpdate, body, true));
      },
      // Общий API-ключ ИИ: retained-сообщение в комнате, ключ видят все устройства.
      publishAiKey(key) {
        if (stopped) return;
        const body = { v: 1, room, key: String(key || '').trim(), updatedAt: Date.now() };
        conns.forEach((c) => c.publish(topicAiKey, body, true));
      },
      ping() {
        if (stopped) return;
        const msg = { nonce: clientId + ':' + Date.now().toString(36), from: clientId, ts: Date.now() };
        conns.forEach((c) => c.publish(topicPing, msg, false));
      },
      stop() {
        stopped = true;
        conns.forEach((c) => c.close());
      }
    };
  }

  // ---------------- Карта друзей: личные круги по ссылкам ----------------
  // Круг — случайный идентификатор из личной ссылки #map=<circle>. Устройство
  // подписывается только на свои круги (личный и те, по чьим ссылкам перешло)
  // и публикует в них только мини-снимок для карты (имя, группа, статус и
  // точка) в топик pary/v1/map/<circle>/peers/<deviceId> — без расписания,
  // долгов, заметок и журнала действий. Участники одного круга видят друг
  // друга, устройства из общей комнаты и чужих кругов на карту не попадают.
  const MAP_TOPIC_PREFIX = 'pary/v1/map/';
  const MAP_CIRCLE_RE = /^[A-Za-z0-9_-]{6,64}$/;
  function validMapCircle(value) {
    const v = String(value == null ? '' : value).trim();
    return MAP_CIRCLE_RE.test(v) ? v : '';
  }
  function connectMap(opts) {
    opts = opts || {};
    const brokers = Array.isArray(opts.brokers) ? opts.brokers.filter(Boolean) : [];
    const handlers = {
      onPeer: opts.onPeer || function () {},
      onStatus: opts.onStatus || function () {}
    };
    const clientId = String(opts.clientId || ('pary_' + Math.random().toString(16).slice(2, 10))).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20) || 'pary_client';
    const conns = [];
    const status = new Map();
    let circles = [];
    let lastSnapshot = null;
    let stopped = false;

    function emitStatus() {
      const connected = [...status.entries()].filter(([, v]) => v).map(([k]) => k);
      handlers.onStatus({ connected: connected.length > 0, connectedBrokers: connected, total: conns.length });
    }
    function topicFor(circle) {
      return MAP_TOPIC_PREFIX + circle + '/peers/+';
    }
    function publishTo(conn, snapshot, circle, retain) {
      const topic = MAP_TOPIC_PREFIX + circle + '/peers/' + snapshot.deviceId;
      conn.publish(topic, Object.assign({}, snapshot, { circle }), retain);
    }
    function publishCleared(conn, circle, deviceId) {
      if (!deviceId) return;
      const topic = MAP_TOPIC_PREFIX + circle + '/peers/' + deviceId;
      conn.publish(topic, { v: 1, circle, deviceId, cleared: true, updatedAt: Date.now() }, true);
    }

    if (!brokers.length) {
      handlers.onStatus({ connected: false, connectedBrokers: [], total: 0, disabled: true });
    } else {
      brokers.forEach((url, idx) => {
        const conn = new MqttConnection(url, {
          clientId: (clientId + '_m' + idx).slice(0, 23),
          WebSocket: opts.WebSocket,
          onStatus: (up) => {
            status.set(url, up);
            emitStatus();
          },
          onConnect: () => {
            circles.forEach((c) => conn.subscribe(topicFor(c)));
            if (lastSnapshot && lastSnapshot.deviceId) {
              circles.forEach((c) => publishTo(conn, lastSnapshot, c, true));
            }
          },
          onPublish: (topic, payload) => {
            if (!topic.startsWith(MAP_TOPIC_PREFIX)) return;
            const rest = topic.slice(MAP_TOPIC_PREFIX.length);
            const parts = rest.split('/');
            if (parts.length !== 3 || parts[1] !== 'peers' || !parts[2]) return;
            const circle = validMapCircle(parts[0]);
            if (!circle || !circles.includes(circle)) return;
            let data;
            try { data = JSON.parse(payload); } catch (e) { return; }
            if (!data || typeof data !== 'object' || data.v !== 1 || !data.deviceId) return;
            const devId = String(data.deviceId).slice(0, 64);
            if (devId !== parts[2]) return;
            if (data.circle !== undefined && String(data.circle) !== circle) return;
            handlers.onPeer(data, circle);
          }
        });
        conns.push(conn);
        conn.connect();
      });
    }

    return {
      isConnected() { return [...status.values()].some(Boolean); },
      circles() { return circles.slice(); },
      setCircles(list) {
        if (stopped) return;
        const next = [];
        (Array.isArray(list) ? list : []).forEach((raw) => {
          const c = validMapCircle(raw);
          if (c && !next.includes(c)) next.push(c);
        });
        const added = next.filter((c) => !circles.includes(c));
        const removed = circles.filter((c) => !next.includes(c));
        circles = next;
        conns.forEach((conn) => {
          added.forEach((c) => conn.subscribe(topicFor(c)));
          if (lastSnapshot && lastSnapshot.deviceId) {
            added.forEach((c) => publishTo(conn, lastSnapshot, c, true));
          }
          removed.forEach((c) => {
            conn.unsubscribe(topicFor(c));
            publishCleared(conn, c, lastSnapshot && lastSnapshot.deviceId);
          });
        });
      },
      publishMap(snapshot) {
        if (stopped || !snapshot || !snapshot.deviceId) return;
        lastSnapshot = snapshot;
        conns.forEach((conn) => {
          circles.forEach((c) => publishTo(conn, snapshot, c, true));
        });
      },
      stop() {
        stopped = true;
        conns.forEach((c) => c.close());
      }
    };
  }

  // SHA-256 в hex (для PIN админ-панели)
  async function sha256Hex(text) {
    const data = utf8Bytes(text);
    if (root.crypto && root.crypto.subtle && typeof root.crypto.subtle.digest === 'function') {
      const hash = await root.crypto.subtle.digest('SHA-256', data);
      return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    // запасной вариант для Node.js без WebCrypto
    const nodeCrypto = (typeof require === 'function') ? require('crypto') : null;
    if (nodeCrypto) return nodeCrypto.createHash('sha256').update(data).digest('hex');
    throw new Error('crypto is not available');
  }

  const ParyNet = {
    version: 1,
    connect,
    connectMap,
    validMapCircle,
    MAP_TOPIC_PREFIX,
    MqttConnection,
    distanceMeters,
    normalizeGeo,
    geoConfigured,
    insideGeo,
    scheduleSignature,
    normalizeNewsItem,
    normalizeNews,
    normalizeAppUpdate,
    latestPeers,
    summarizePeers,
    sha256Hex,
    __test: {
      encodeRemainingLength, decodeRemainingLength, encodeString,
      buildConnect, buildSubscribe, buildUnsubscribe, buildPublish, buildPingreq, buildDisconnect, parsePublish
    }
  };

  root.ParyNet = ParyNet;
  if (typeof module !== 'undefined' && module.exports) module.exports = ParyNet;
})(typeof window !== 'undefined' ? window : globalThis);
