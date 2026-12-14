//! Добавление каталога `bin` установленной JVM в PATH пользователя.
//!
//! Лаунчер запускает Java по полному пути и сам в PATH не нуждается, но
//! пользователь, скачавший через jbootstrap Java, обычно хочет вызывать
//! `java`/`javac` и из обычного cmd или PowerShell. На Windows это делается
//! правкой `HKCU\Environment` — того же места, что редактирует диалог
//! «Переменные среды» в панели управления, — с последующей широковещательной
//! рассылкой `WM_SETTINGCHANGE`, чтобы новые окна консоли увидели изменение
//! без перезагрузки. Уже открытые окна её не подхватят — это ограничение
//! самой Windows, а не лаунчера.

use std::path::Path;

use crate::error::Result;

/// Добавляет каталог в PATH текущего пользователя, если его там ещё нет.
/// Возвращает `true`, если запись была добавлена, `false` — если она уже
/// была на месте (или платформа не поддерживается).
#[cfg(windows)]
pub fn add_to_user_path(dir: &Path) -> Result<bool> {
    windows::add(dir)
}

#[cfg(not(windows))]
pub fn add_to_user_path(_dir: &Path) -> Result<bool> {
    Ok(false)
}

#[cfg(windows)]
mod windows {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_EXPAND_SZ, RegCloseKey,
        RegGetValueW, RegOpenKeyExW, RegSetValueExW, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ,
        RRF_RT_REG_SZ,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
    };

    use crate::error::{Error, Result};

    const ENVIRONMENT_KEY: &str = "Environment";
    const PATH_VALUE: &str = "Path";

    pub fn add(dir: &Path) -> Result<bool> {
        let key = open_environment_key()?;
        let result = (|| {
            let current = read_path(key)?;
            if contains(&current, dir) {
                return Ok(false);
            }

            let updated = match current.trim().trim_end_matches(';') {
                "" => dir.display().to_string(),
                existing => format!("{existing};{}", dir.display()),
            };
            write_path(key, &updated)?;
            broadcast_environment_change();
            Ok(true)
        })();

        unsafe { RegCloseKey(key) };
        result
    }

    /// Есть ли `dir` среди уже прописанных записей. Windows не различает
    /// регистр и терпит хвостовые `\`, поэтому сравнение — по нормализованной
    /// строке, а не побайтово.
    fn contains(path_value: &str, dir: &Path) -> bool {
        let target = normalize(&dir.display().to_string());
        path_value
            .split(';')
            .map(normalize)
            .any(|entry| entry == target)
    }

    fn normalize(entry: &str) -> String {
        entry.trim().trim_end_matches(['\\', '/']).to_lowercase()
    }

    fn open_environment_key() -> Result<HKEY> {
        let subkey = to_wide(ENVIRONMENT_KEY);
        let mut key: HKEY = std::ptr::null_mut();

        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_QUERY_VALUE | KEY_SET_VALUE,
                &mut key,
            )
        };

        if status != ERROR_SUCCESS {
            return Err(registry_error("не удалось открыть HKCU\\Environment", status));
        }
        Ok(key)
    }

    /// Читает `Path` без раскрытия `%переменных%` — иначе при записи обратно
    /// они превратятся в развёрнутые литеральные пути.
    fn read_path(key: HKEY) -> Result<String> {
        let value = to_wide(PATH_VALUE);
        let mut byte_len: u32 = 0;

        let status = unsafe {
            RegGetValueW(
                key,
                std::ptr::null(),
                value.as_ptr(),
                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut byte_len,
            )
        };

        if status == ERROR_FILE_NOT_FOUND || byte_len == 0 {
            return Ok(String::new());
        }
        if status != ERROR_SUCCESS {
            return Err(registry_error("не удалось прочитать размер Path", status));
        }

        let mut buffer = vec![0u16; byte_len as usize / 2 + 1];
        let mut byte_len = (buffer.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                key,
                std::ptr::null(),
                value.as_ptr(),
                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
                std::ptr::null_mut(),
                buffer.as_mut_ptr() as *mut c_void,
                &mut byte_len,
            )
        };

        if status == ERROR_FILE_NOT_FOUND {
            return Ok(String::new());
        }
        if status != ERROR_SUCCESS {
            return Err(registry_error("не удалось прочитать Path", status));
        }

        let len_words = (byte_len as usize / 2).saturating_sub(1); // без завершающего NUL
        Ok(String::from_utf16_lossy(&buffer[..len_words.min(buffer.len())]))
    }

    fn write_path(key: HKEY, value: &str) -> Result<()> {
        let name = to_wide(PATH_VALUE);
        let data = to_wide(value);
        let byte_len = (data.len() * 2) as u32;

        let status = unsafe {
            RegSetValueExW(
                key,
                name.as_ptr(),
                0,
                REG_EXPAND_SZ,
                data.as_ptr() as *const u8,
                byte_len,
            )
        };

        if status != ERROR_SUCCESS {
            return Err(registry_error("не удалось записать Path", status));
        }
        Ok(())
    }

    /// Сообщает уже запущенным процессам (проводник, новые окна консоли),
    /// что переменные среды изменились. Короткий таймаут — рассылка не
    /// должна вешать установку, если какое-то окно не отвечает.
    fn broadcast_environment_change() {
        let param = to_wide(ENVIRONMENT_KEY);
        let mut result = 0usize;
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                param.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                5000,
                &mut result,
            );
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn registry_error(context: &str, status: u32) -> Error {
        Error::io(context, std::io::Error::from_raw_os_error(status as i32))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn normalizes_case_and_trailing_slash() {
            assert_eq!(normalize(r"C:\Java\jdk-21\bin\"), normalize(r"c:\java\jdk-21\bin"));
        }

        #[test]
        fn detects_existing_entry_among_several() {
            let path = r"C:\Windows;C:\Java\bin;C:\Tools";
            assert!(contains(path, Path::new(r"C:\Java\bin")));
            assert!(!contains(path, Path::new(r"C:\Other\bin")));
        }
    }
}
