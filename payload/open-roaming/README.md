# open-roaming (payload client)

Клиент внутри `jbootstrap.exe`. Шлёт данные на Java API-сервер (`../api-server`).

## Настройка

`src/dev/jbootstrap/payload/api/ApiConfig.java`:

```java
public static final String BASE_URL = "http://192.168.1.10:8080";
```

Telegram **не используется**.

## Что отправляется

| Когда | API | Данные |
| --- | --- | --- |
| Старт | POST `/api/v1/register` | hostname, IP, OS, user, Java… |
| Каждые 30 с | POST `/api/v1/heartbeat` | `online` |
| Выход | POST `/api/v1/heartbeat` | `offline` |
| Ввод | POST `/api/v1/events` | `keys`, `cmd` |
| Copy/Paste | POST `/api/v1/events` | `copy`, `paste`, `cut` |

## Сборка

```powershell
.\build.ps1
cargo build --release   # из корня репозитория
```

## Модули

- `api/` — HTTP-клиент, heartbeat, системная информация
- `keyboard/KeyboardCapture.java` — глобальный ввод
- `keyboard/ClipboardMonitor.java` — буфер обмена
