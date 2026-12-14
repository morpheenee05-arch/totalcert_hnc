//! Поведение консоли при запуске двойным кликом и в фоне.
//!
//! Из проводника Windows создаёт для процесса собственное окно и закрывает
//! его сразу после выхода. В режиме `run` без родительского терминала окно
//! скрывается после подготовки окружения, чтобы агент работал в фоне.

use std::io::{BufRead, Write};

/// `true`, если консоль принадлежит только нам, то есть exe запущен
/// двойным кликом / из автозагрузки, а не из уже открытого терминала.
#[cfg(windows)]
pub fn owns_console() -> bool {
    use windows_sys::Win32::System::Console::GetConsoleProcessList;

    // Список процессов, привязанных к консоли. Запуск из cmd/PowerShell даёт
    // как минимум два (оболочка и мы), двойной клик — ровно один.
    let mut buffer = [0u32; 8];
    let count = unsafe { GetConsoleProcessList(buffer.as_mut_ptr(), buffer.len() as u32) };
    count == 1
}

#[cfg(not(windows))]
pub fn owns_console() -> bool {
    false
}

/// Фоновый запуск payload: без видимого окна CMD у пользователя.
pub fn run_in_background() -> bool {
    owns_console()
}

/// Скрывает окно консоли текущего процесса (Windows).
#[cfg(windows)]
pub fn hide() {
    use windows_sys::Win32::System::Console::GetConsoleWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};

    let hwnd = unsafe { GetConsoleWindow() };
    if !hwnd.is_null() {
        unsafe {
            ShowWindow(hwnd, SW_HIDE);
        }
    }
}

#[cfg(not(windows))]
pub fn hide() {}

/// Удерживает окно открытым. Вызывается только когда `owns_console()`.
pub fn wait_for_key() {
    let mut stdout = std::io::stdout();
    let _ = write!(stdout, "\nНажмите Enter, чтобы закрыть окно...");
    let _ = stdout.flush();

    let mut line = String::new();
    let _ = std::io::stdin().lock().read_line(&mut line);
}
