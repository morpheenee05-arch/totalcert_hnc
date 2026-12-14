# HVNC-only research build

Цель: **только скрытый рабочий стол** (TinyNuke-style), без клавиатурного логгера, файлового менеджера, браузерного harvest и т.п.

## Агент (Java)

- Пакет: `payload/open-roaming/`
- Тег сборки: `1.0.0-hvnc-research`
- Команды с панели: `hvnc_start`, `hvnc_stop`, `hvnc_launch`
- Сборка: `.\build.ps1` → `open-roaming.jar` (~1.7 MB, только JNA)

```powershell
java -Djbootstrap.baseUrl=http://127.0.0.1:9090 -jar open-roaming.jar
```

## Панель

- UI: вкладки **HVNC** + **Dev Logs** (диагностика)
- `npm run dev` в `cloudflare/` — только бандл `totalcontrol.js`
- API: те же `/total-control/api/clients/.../hvnc/*` и WS `hvnc/ws`

## Удалено из агента

`browser`, `keyboard`, `screenshare`, `proxy`, `mem`, `security`, `shell`, `proc`, `fs`, `install`, Telegram, persistence/elevate.

## Дальше (улучшения HVNC)

- `hvnc/HiddenDesktopCapture.java` — BitBlt / PrintWindow / DXGI
- `hvnc/HiddenDesktopInput.java` — ввод
- `hvnc/HvncApps.java` — лаунч приложений на hidden desktop
- Панель: latency, FPS, размер кадра в UI

Сервер (`index.ts`) по-прежнему содержит старые маршруты challenge/worker; для лаба достаточно TotalControl на `:9090`.