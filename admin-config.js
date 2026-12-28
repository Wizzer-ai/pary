/* Общая сеть устройств «Пары» и доступ к админ-панели.
   Отдельного сервера нет: устройства обмениваются данными через публичные
   MQTT-брокеры в комнате room. При публикации сайта сборочный workflow
   подставляет сюда секреты PARY_NET_ROOM и PARY_ADMIN_PIN_HASH.
   pinHash — хеш пароля администратора: pbkdf2$sha256$<итерации>$<соль base64>$<хеш hex>
   (старый формат — 64 hex-символа SHA-256 — тоже принимается).
   Пустая комната = общая сеть выключена (локальная работа). */
window.PARY_NET_CONFIG = {
  room: '',
  pinHash: '',
  brokers: [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ],
  geo: {
    enabled: true,
    lat: null,
    lon: null,
    radius: 300
  }
};
