# Восстановление после случайного удаления

Дата: 2025-11-24

## Что сделано автоматически

1. **Чат Cursor** (`agent-transcripts/...jsonl`) — скрипт `restore-from-transcript.mjs`
   — восстановил файлы из операций Write/StrReplace.

2. **Локальная история Cursor** (`%APPDATA%\Cursor\User\History`) —
   `restore-from-cursor-history.mjs` — последняя версия каждого открывавшегося файла.

Повторный запуск:

```powershell
node .\restore-from-transcript.mjs
node .\restore-from-cursor-history.mjs
```

## Что ещё проверить вручную

- **Корзина Windows** — папку `RustNative` целиком.
- **Свойства папки → Предыдущие версии** (Теневое копирование / File History).
- **OneDrive / облако**, если рабочий стол синхронизировался.
- Старый **собранный exe** или копия на другом ПК / у билдера.

## Рекомендуется

```powershell
git init -b main
git add -A
git commit -m "Recovered from Cursor history"
```

Или сохранить проект в Cursor Repo (skill **share**), чтобы так больше не потерять.

## Известные пробелы после восстановления

Базовые Rust-модули, которые **редко редактировались в чате** и **не попали в History**,
могут отсутствовать: `src/error.rs`, `src/fsx.rs`, `src/archive.rs`, `src/checksum.rs`,
`src/progress.rs`, `src/maven/*`, часть `src/jdk/*`.

Панель: `cloudflare/node_modules`, `public/totalcontrol.js` — пересобрать `npm install && npm run build`.

Сгенерированные артефакты: `open-roaming.jar`, `target/`, встроенные native DLL — пересобрать.