# Git: разработка → сервер

Репозиторий — корень **RustNative** (панель, payload, codec, integrations).

## 1. Первый раз на вашем ПК (разработка)

```powershell
cd C:\Users\konon\Desktop\RustNative

git init -b main   # уже сделано, если есть .git

git add -A
git status         # убедитесь: нет .env, data/, target/, node_modules/

git commit -m "Initial commit"
```

На сервере структура должна быть такой (важно для `@rdk/*`):

```
C:\jbootstrap\
  cloudflare\    ← панель (npm install здесь)
  codec\         ← соседняя папка, НЕ C:\codec
```

`package.json` ссылается на `file:../codec/packages/...` (один уровень вверх).

Создайте **приватный** репозиторий на GitHub / GitLab / Gitea / своём сервере.  
Пример GitHub:

```powershell
git remote add origin https://github.com/YOU/RustNative.git
git push -u origin main
```

SSH (если настроен ключ):

```powershell
git remote add origin git@github.com:YOU/RustNative.git
git push -u origin main
```

---

## 2. Первый раз на Windows Server

Нужны: **Git for Windows**, **Node.js 20+**, **JDK 17+**, **Rust** (если My Build exe на сервере).

```powershell
mkdir C:\jbootstrap
cd C:\jbootstrap

git clone https://github.com/YOU/RustNative.git
cd RustNative

# секреты панели — только на сервере, в git не лежат
copy cloudflare\.env.example cloudflare\.env
notepad cloudflare\.env
```

В `.env` обязательно:

- `JB_REPO_ROOT=C:\jbootstrap\RustNative` (или ваш путь к clone)
- `HOST=0.0.0.0`, `RDK_TOKEN`, `ADMIN_PASSWORD`

Установка и сборка панели:

```powershell
cd codec
npm install
cd ..\cloudflare
npm install
npm run build
npm start
```

RDK zip для агентов (после обновлений integrations):

```powershell
cd C:\jbootstrap\RustNative
.\scripts\sync-rdk-agent.ps1
Compress-Archive -Path "$env:LOCALAPPDATA\jbootstrap\rdk\*" -DestinationPath ".\cloudflare\public\rdk\rdk-agent.zip" -Force
```

---

## 3. Обычное обновление на сервере

Из корня репо:

```powershell
.\scripts\server-update.ps1
```

Или вручную:

```powershell
git pull
cd codec; npm install; cd ..
cd cloudflare; npm install; npm run build
# перезапустить службу / npm start
```

На **ПК разработки** после изменений:

```powershell
git add -A
git commit -m "описание"
git push
```

На **сервере**: `git pull` + `server-update.ps1`.

### `git pull` ругается на `cloudflare/public/totalcontrol.js`

На сервере после `npm run build` этот файл часто **локально отличается** от того, что в remote. Для деплоя это не важно — панель всё равно пересобирается.

Быстро:

```powershell
git restore cloudflare/public/totalcontrol.js
git pull
.\scripts\server-update.ps1 -SkipPull
```

Или одной командой (скрипт сам сбросит собранные `public/*` и сделает pull):

```powershell
.\scripts\server-update.ps1
```

Если блокируют **другие** файлы (например свой `.env` — он в gitignore и не мешает):

```powershell
git stash push -u -m "server-pre-pull"
git pull
.\scripts\server-update.ps1 -SkipPull
```

---

## 4. Подключить свой remote к уже существующему clone на сервере

Если папка `C:\Users\admin\Desktop\hvnc` уже есть без git:

```powershell
cd C:\Users\admin\Desktop\hvnc
git init -b main
git remote add origin https://github.com/YOU/RustNative.git
git fetch origin
git branch -M main
git reset --hard origin/main   # ОСТОРОЖНО: перезапишет локальные файлы
```

Безопаснее: бэкап `.env` и `cloudflare\data`, затем clone в новую папку и перенести `.env`.

Проверка:

```powershell
git remote -v
git status
```

---

## 5. Что не попадает в git (см. .gitignore)

- `cloudflare/.env` — пароли и `RDK_TOKEN`
- `cloudflare/data/` — база панели
- `target/`, `node_modules/`, собранные `*.jar`
- локальные JDK в `import/jdk-21/`

После каждого clone на сервере **создайте `.env` заново** или скопируйте с бэкапа.