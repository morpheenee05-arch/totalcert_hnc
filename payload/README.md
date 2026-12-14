# Payload — Java-проекты отдельно от установщика

```
payload/
  api-server/       Java HTTP-сервер (вшивается в exe → jbootstrap serve)
  open-roaming/     клиент внутри exe (шлёт данные на API)
```

## Из коробки

Один и тот же `jbootstrap.exe`:

```powershell
# ПК-приёмник (ваш сервер)
jbootstrap.exe serve
jbootstrap.exe serve --port 9090

# Целевой ПК (клиент) — двойной клик / без аргументов
jbootstrap.exe
```

Протокол для своего бэкенда: [docs/API.md](../docs/API.md).

## Сборка

```powershell
.\payload\api-server\build.ps1
.\payload\open-roaming\build.ps1
cargo build --release
```

В `open-roaming/.../api/ApiConfig.java` укажите URL приёмника
(`http://ВАШ_IP:8080`) перед сборкой клиента.
