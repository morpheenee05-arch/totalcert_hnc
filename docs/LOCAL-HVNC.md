# Локальный прогон HVNC (smoke test)

## Что уже готово

- **`payload/open-roaming/open-roaming.jar`** — собирается (`payload/open-roaming/build.ps1`). Native DLL без компилятора не критичны для HVNC.
- Панель: **`cloudflare/`**, порт **9090** (`config.ts`).

## 1. Панель (терминал 1)

```powershell
cd c:\Users\konon\Desktop\RustNative\cloudflare
npm install
npm run dev
```

Если `build:client` ругается на отсутствие `challenge.ts` / `admin.ts` — в дереве не хватает файлов старого `Desktop\cloudflare`. Докачай с сервера (когда SSH доступен):

```powershell
$H = "root@45.153.126.146:/opt/cloudflare/cloudflare"
scp -r "${H}/src/server/auth.ts" "${H}/src/server/constants.ts" `
  "${H}/src/server/turnstile.ts" "${H}/src/server/device.ts" `
  "${H}/src/server/geo.ts" "${H}/src/server/validate.ts" `
  "${H}/src/server/ratelimit.ts" "${H}/src/server/captcha.ts" `
  c:\Users\konon\Desktop\RustNative\cloudflare\src\server\
scp "${H}/src/server/store/pages.ts" "${H}/src/server/store/visitors.ts" `
  c:\Users\konon\Desktop\RustNative\cloudflare\src\server\store\
scp "${H}/src/client/challenge.ts" "${H}/src/client/admin.ts" `
  "${H}/src/client/track-page.ts" "${H}/src/client/captcha-challenge.ts" `
  c:\Users\konon\Desktop\RustNative\cloudflare\src\client\
```

Минимум для HVNC-вкладки: сервер стартует + **`public/totalcontrol.js`** (сборка `totalcontrol.ts`).

После старта в логе:

- TotalControl: `http://127.0.0.1:9090/total-control/login`

Логин: username **admin** (или пусто) + пароль из `ADMIN_PASSWORD` в `.env` или дефолт в `src/server/config.ts`.

## 2. Агент (терминал 2, на этой же Windows)

```powershell
$jar = "c:\Users\konon\Desktop\RustNative\payload\open-roaming\open-roaming.jar"
java `
  -Djbootstrap.baseUrl=http://127.0.0.1:9090 `
  -Djbootstrap.ownerId=JB_OWNER_ID_PLACEHOLDER_00000001 `
  -Djbootstrap.stateDir=$env:TEMP\jbootstrap-local `
  -jar $jar
```

`baseUrl` **обязателен** (в jar зашит placeholder `JB_BASE_URL_PLACEHOLDER`).  
Super-сессия в TotalControl видит всех клиентов — owner можно не трогать для теста.

## 3. Проверка HVNC

1. Открой TotalControl → машина должна стать **online** (~2 с heartbeat).
2. Выбери клиента → вкладка **HVNC** → **Start**.
3. Должен пойти JPEG в canvas; мышь/клавиатура — через WS `/api/v1/hvnc/ws`.

Если клиента нет: смотри консоль `java` (register/heartbeat) и лог панели (`[agent] register`).

## Скрипт

```powershell
.\scripts\run-local-hvnc.ps1
```

Откроет два окна PowerShell (панель + агент). Флаги: `-PanelOnly`, `-AgentOnly`.

## После успешного прогона

Сделай `git init` + commit — иначе снова потеряешь половину `cloudflare/`.