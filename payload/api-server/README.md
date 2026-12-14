# jbootstrap API Server (Java)

Вшит в `jbootstrap.exe`. Отдельно запускать jar не нужно:

```powershell
jbootstrap.exe serve
jbootstrap.exe serve --port 9090
```

Исходники здесь — для правки логики приёмника. Протокол:
[docs/API.md](../../docs/API.md).

## Локальная отладка без exe

```powershell
.\build.ps1
.\run.ps1
```
