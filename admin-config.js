/* Общая сеть устройств «Пары» и доступ к админ-панели.
   Отдельного сервера нет: устройства обмениваются данными через публичные
   MQTT-брокеры в комнате room. При публикации сайта GitHub Actions
   подставляет сюда секреты PARY_NET_ROOM и PARY_ADMIN_PIN_HASH.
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
