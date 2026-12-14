# RDK — Remote Desktop Kit

Модульный стек «удалённый рабочий стол в браузере»: захват экрана и ввод на Windows-агенте, реле на Node.js, просмотр в браузере. Заточен под работу **через интернет** (WAN): бинарный протокол поверх одного WebSocket, политика «всегда последний кадр», адаптивный битрейт, H.264 low-latency или JPEG-тайлы.

## Пакеты

| Пакет | Назначение | Где работает |
|---|---|---|
| `@rdk/protocol` | Бинарные пакеты: video / meta / stats / control | Node + зеркало в viewer |
| `@rdk/relay` | Маршрутизация agent↔viewers, очереди, auth, HTTP fallback | Node |
| `@rdk/codec-core` | Кодеки: JPEG-тайлы (sharp), H.264 через FFmpeg (libx264/NVENC/QSV/AMF) | Node (агент) |
| `@rdk/agent` | Capture loop, адаптация, **сериализованный** инжект ввода | Node на управляемой машине |
| `@rdk/agent-bridge` | Loopback IPC: внешний платформенный процесс (Java/C++/Python) пушит кадры и получает control-батчи | Node ↔ внешний процесс |
| `@rdk/viewer` | WebCodecs/ImageBitmap рендер в `<canvas>`, ввод с нормализацией координат | браузер, ESM, без зависимостей |

## Быстрый старт (демо)

```bash
npm install
npm test
npm run demo        # http://localhost:8080/
npm run demo-bridge # http://localhost:8081/?clientId=bridge-machine
```

Демо поднимает реле и симулятор удалённой машины (анимированный «рабочий стол»). Клики по canvas уходят через весь путь «браузер → реле → агент» и рисуются агентом обратно в картинку — так проверяются оба канала.

`demo-bridge` воспроизводит разрезанную архитектуру «Node + внешний платформенный процесс»: агент получает кадры и шлёт ввод через `@rdk/agent-bridge`, а встроенный «Java-peer» эмулирует задержки capture (80 мс) и inject (60 мс). Клики и клавиши остаются упорядоченными — это и есть регрессионный сценарий для async-инжектора. Переменные: `RDK_CAPTURE_DELAY`, `RDK_INJECT_DELAY`, `RDK_BRIDGE_PORT`, `PORT`.

Переменные окружения демо: `PORT`, `RDK_TOKEN`, `RDK_ENCODER=auto|jpeg|h264`, `RDK_FPS`.

## Архитектура

```
 agent (захват+encode)        relay              viewer (браузер)
 ┌──────────────────┐   WS   ┌────────┐   WS   ┌────────────────────┐
 │ capturer → codec │ ─────► │ latest │ ─────► │ WebCodecs / canvas │
 │ SendInput ←───── │ ◄───── │ -frame │ ◄───── │ mouse/keyboard     │
 └──────────────────┘        └────────┘        └────────────────────┘
   video: 0x01, meta: 0x02     stats: 0x03       control: 0x10
```

Два логических потока в одном WS с разной политикой очередей:

- **Видео** (agent→viewer): кадры можно терять. Агент не кодирует, пока сокет перегружен; реле не ставит кадры в очередь отставшему зрителю.
- **Ввод** (viewer→agent): терять нельзя, порядок важен. Очередь с лимитом, склейка только подряд идущих `mousemove`.

### Протокол (binary, big-endian)

```
Video   0x01: u8 codec, u8 flags, u16 w, u16 h, u32 seq, u32 ts, payload
              codec 0 = JPEG кадр, 1 = JPEG-тайлы (u16 tileSize, u16 n, [x,y,w,h,len,jpeg]…),
              2 = H.264 Annex-B access unit (SPS/PPS в meta + повторяются in-band)
Meta    0x02: JSON {codec,width,height,sps?,pps?,fps?}
Stats   0x03: JSON — обратная связь реле→агенту для адаптации
Control 0x10: u16 n, затем [u8 type, u32 ts, u16 len, JSON]…
              1 move, 2 down, 3 up, 4 wheel, 5 keydown, 6 keyup, 7 text,
              8 keyframe-request, 9 set-quality
```

## Подключение к своему проекту

### Реле

```js
import { RelayServer } from '@rdk/relay';

const relay = new RelayServer({
  port: 8080,
  tokens: ['secret'],                       // или verifyToken: async ({role, clientId, token}) => …
  // staticDir: 'public',                   // опционально отдать свою страницу
});
await relay.listen();
```

HTTP fallback (только для JPEG-режима): `GET /api/frame/:clientId`, `POST /api/input/:clientId`, `GET /api/clients`.

### Агент

```js
import { Agent } from '@rdk/agent';

const agent = new Agent({
  relayUrl: 'https://relay.example.com',
  clientId: 'machine-42',
  token: 'secret',
  encoder: 'auto',        // h264 если есть ffmpeg, иначе jpeg-тайлы
  fps: 25,
});
await agent.start();
```

**Захват.** По умолчанию — `ScreenshotDesktopCapturer` (нужен `npm i screenshot-desktop`, dev-вариант). Для продакшена реализуйте интерфейс и передайте свой:

```js
capturer: {
  async start() {},                                  // SetThreadDesktop() на потоке захвата
  async capture() { return { data, width, height }; } // RGBA raw: BitBlt / PrintWindow(PW_RENDERFULLCONTENT) / DXGI
  async stop() {},
}
```

**Ввод.** По умолчанию `NullInjector` (лог). Windows-инжект: `npm i koffi` и `injector: new SendInputInjector()` (SendInput, абсолютные координаты 0..65535, маппинг `KeyboardEvent.code` → VK). Для скрытого/второго Win32-десктопа инжектор должен работать на потоке с `SetThreadDesktop(target)` — точка расширения описана в `packages/agent/src/input.js`.

**H.264.** Нужен `ffmpeg` в PATH. Железные энкодеры: `encoderOpts: { encoder: 'h264_nvenc' | 'h264_qsv' | 'h264_amf', bitrateKbps: 4000 }`. Профиль интерактива: `tune=zerolatency`, без B-frames, GOP 60, repeat-headers.

### Контракт ввода: строгий порядок

`@rdk/agent` **сериализует** `injector.inject()`: следующий батч уходит только после `await` предыдущего (`injectConcurrency = 1`, зафиксировано в контракте). Поэтому инжектор может быть полностью асинхронным (HTTP/JNI/pipe) без риска, что `mousedown` обгонит `mouseup`. Падение инжектора не ломает очередь — ошибка считается в `stats.injectErrors`, очередь продолжается. Метрики: `injectQueueDepth`, `injectErrors`, `lastInjectMs`; `await agent.drainInput()` ждёт опустошения очереди (удобно в тестах и отладке потерь).

### Внешняя платформа (Java/C++/Python): `@rdk/agent-bridge`

Когда захват и ОС-ввод живут вне Node (Java GDI/PrintWindow на скрытом Win32 desktop, нативный модуль и т.п.), не нужен свой HTTP+JSON мост — есть официальный loopback-протокол:

```js
import { BridgeServer, BridgeCapturer, BridgeInjector } from '@rdk/agent-bridge';

const bridge = new BridgeServer({ port: 0 });          // только 127.0.0.1
const { port } = await bridge.listen();

const agent = new Agent({
  relayUrl, clientId, token,
  capturer: new BridgeCapturer(bridge),   // кадры peer ПУШИТ, без поллинга
  injector: new BridgeInjector(bridge),   // control-батчи, строго по порядку
});
```

Протокол пира (WebSocket на `127.0.0.1`):

```
peer → node  hello JSON {role:'platform', version:1, desktopId?, pixelFormat:'RGBA'|'BGRA'}
peer → node  0x01 frame: u32 seq, u16 w, u16 h, u8 format, payload w*h*4   (push, только новее seq)
peer → node  0x02 injectAck: u32 batchSeq                                   (метрика отставания ackLag)
node → peer  JSON hello-ack / capture-size {width, height}                  (маппинг координат)
node → peer  0x10 control: u32 batchSeq + стандартный бинарный control-пакет @rdk/protocol
```

Ключевые свойства:

- **Push-capture**: `capture({minSeq})` — long-poll до строго более нового кадра (таймаут возвращает последний). Нет HTTP-опросов и гонок «pending frame».
- **Один парсер**: control — тот же бинарный формат, что ходят viewer↔relay; peer не переводит JSON в свои события.
- **BGRA → RGBA** конвертируется на стороне Node; формат объявляется в hello.
- **batchSeq + injectAck**: `bridge.ackLag` показывает, на сколько батчей peer отстаёт, без блокировки очереди.
- Референс-реализация пира — `packages/demo/start-bridge.js` и тест `packages/agent-bridge/test/bridge.test.js` (slow-acking peer сохраняет порядок событий).

### Реле: переполнение очереди ввода без половинчатых жестов

При overflow входной очереди реле сначала склеивает подряд идущие `mousemove`, затем режет с головы через `trimControlQueue`: если старейшее оставшееся событие — `Up`, чей `Down` отрезан, `Up` тоже отбрасывается (жест отменяется целиком, а не «отпускает» никогда не нажатую кнопку). Счётчик `controlDropped` экспортируется в `/api/clients` и в stats агенту.

### Вьюер

```html
<script type="module">
  import { RemoteViewer } from './remote-viewer.js'; // packages/viewer/src — чистый ESM
  const viewer = new RemoteViewer({
    url: 'https://relay.example.com',
    clientId: 'machine-42',
    token: 'secret',
    canvas: document.querySelector('canvas'),
    onStats: (s) => console.log(s.fps, s.kbps, s.codec),
  });
  viewer.connect();
</script>
```

Координаты мыши нормализуются (0..1) относительно canvas и пересчитываются в пиксели захвата на агенте — CSS-масштаб canvas не влияет.

## Адаптация под WAN

- Реле каждые 2 с шлёт агенту `Stats {maxBuffered, drops}` → агент ступенчато снижает FPS, затем JPEG quality (и восстанавливает при здоровом канале).
- Вьюер может явно попросить: `viewer.setQuality({fps: 10, quality: 40, maxWidth: 960})`.
- Лимиты: `maxViewerBuffer` (реле), `maxBufferedBytes` (агент), `maxPacketBytes` (ws).

## Безопасность

- `tokens` или `verifyToken` на реле; без них — dev-режим с предупреждением.
- Снаружи ставьте TLS-терминацию (nginx/Caddy) → `wss://` подхватывается автоматически из `https://` URL.
- `maxPacketBytes`, лимит очереди ввода, клэмпы координат/параметров в `normalizeEvent`.

## Что осознанно оставлено точками расширения

- Нативный захват (DXGI duplication / GDI по второму десктопу) — интерфейс `Capturer` (pull или push через `@rdk/agent-bridge`).
- Профиль ввода для скрытого Win32 desktop: `SendInputInjector` работает с обычным столом (SendInput, VK-маппинг, Unicode-текст через `KEYEVENTF_UNICODE`); для второго desktop нужен поток с `SetThreadDesktop` — помечено в `packages/agent/src/input.js`. Спека событий для `PostMessage`-профиля — та же, что у `@rdk/protocol` control events.
- Тайловый HTTP fallback для не-JPEG кодеков (503 by design — WS основной режим).
```
