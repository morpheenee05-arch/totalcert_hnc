//! Запуск JVM.
//!
//! Две неочевидные вещи, ради которых существует этот модуль:
//!
//! 1. **Classpath уезжает в argfile.** Сотня зависимостей — это десятки тысяч
//!    символов, а командная строка Windows ограничена 32767. Java 9+ понимает
//!    синтаксис `@файл`, поэтому длинный classpath передаётся файлом.
//! 2. **`-jar` не используется.** Он игнорирует `-classpath`, а нам нужно и то
//!    и другое, поэтому `Main-Class` читается из манифеста jar-а вручную.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::error::{Error, IoResultExt, Result};

/// Начиная с этой версии Java понимает `@argfile`.
const MIN_ARGFILE_JAVA: u32 = 9;

#[derive(Debug, Clone)]
pub enum Entry {
    MainClass(String),
    /// Исполняемый jar: класс берётся из его `META-INF/MANIFEST.MF`.
    ExecutableJar(PathBuf),
}

#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub java: PathBuf,
    pub java_feature_version: u32,
    pub jvm_args: Vec<String>,
    pub classpath: Vec<PathBuf>,
    pub entry: Entry,
    pub program_args: Vec<String>,
    /// Каталог для argfile. Файл переживает запуск — по нему удобно
    /// диагностировать проблемы с classpath.
    pub work_dir: PathBuf,
    /// Не создавать окно CMD для JVM (Windows, фоновый режим).
    pub hide_window: bool,
}

/// Собирает команду запуска, но не выполняет её.
pub fn build_command(spec: &LaunchSpec) -> Result<Command> {
    let main_class = match &spec.entry {
        Entry::MainClass(class) => class.clone(),
        Entry::ExecutableJar(jar) => read_main_class(jar)?.ok_or_else(|| {
            Error::Launch(format!(
                "в {} нет атрибута Main-Class — укажите main_class в манифесте",
                jar.display()
            ))
        })?,
    };

    let mut command = Command::new(&spec.java);
    command.args(&spec.jvm_args);

    #[cfg(windows)]
    if spec.hide_window {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    if !spec.classpath.is_empty() {
        let classpath = join_classpath(&spec.classpath);

        if spec.java_feature_version >= MIN_ARGFILE_JAVA {
            let argfile = write_argfile(&spec.work_dir, &classpath)?;
            command.arg(format!("@{}", argfile.display()));
        } else {
            command.arg("-classpath").arg(classpath);
        }
    }

    command.arg(main_class);
    command.args(&spec.program_args);

    Ok(command)
}

/// Запускает JVM, отдавая ей stdin/stdout/stderr, и возвращает её код возврата.
pub fn run(spec: &LaunchSpec) -> Result<i32> {
    let mut command = build_command(spec)?;
    tracing::debug!(?command, "запуск JVM");

    let status = command
        .status()
        .map_err(|e| Error::Launch(format!("{}: {e}", spec.java.display())))?;

    // Убитый сигналом процесс кода возврата не имеет — отдаём общепринятые 130.
    Ok(status.code().unwrap_or(130))
}

fn join_classpath(entries: &[PathBuf]) -> String {
    let separator = if cfg!(windows) { ';' } else { ':' };
    entries
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join(&separator.to_string())
}

/// Записывает argfile с опцией `-classpath`.
fn write_argfile(work_dir: &Path, classpath: &str) -> Result<PathBuf> {
    std::fs::create_dir_all(work_dir).ctx("не удалось создать каталог", work_dir)?;
    let path = work_dir.join("classpath.args");

    let content = format!("-classpath {}\n", quote_argfile_value(classpath));
    std::fs::write(&path, content).ctx("не удалось записать", &path)?;

    Ok(path)
}

/// Экранирует значение по правилам argfile: внутри кавычек обратный слэш
/// является escape-символом, поэтому windows-пути пришлось бы удваивать.
/// Вместо этого слэши разворачиваются в прямые — Java понимает их на всех
/// платформах и значение остаётся читаемым.
fn quote_argfile_value(value: &str) -> String {
    let normalized = value.replace('\\', "/");
    format!("\"{}\"", normalized.replace('"', "\\\""))
}

/// Читает `Main-Class` из `META-INF/MANIFEST.MF` внутри jar.
pub fn read_main_class(jar: &Path) -> Result<Option<String>> {
    let file = std::fs::File::open(jar).ctx("не удалось открыть", jar)?;
    let mut archive =
        zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|e| Error::Archive {
            archive: jar.display().to_string(),
            reason: e.to_string(),
        })?;

    let mut entry = match archive.by_name("META-INF/MANIFEST.MF") {
        Ok(entry) => entry,
        Err(_) => return Ok(None),
    };

    let mut text = String::new();
    entry
        .read_to_string(&mut text)
        .ctx("не удалось прочитать MANIFEST.MF из", jar)?;

    Ok(parse_manifest_attribute(&text, "Main-Class"))
}

/// Разбирает атрибут манифеста jar.
///
/// Формат переносит длинные значения на следующую строку, начиная её с
/// пробела, — без склейки такие значения молча обрезаются.
fn parse_manifest_attribute(manifest: &str, attribute: &str) -> Option<String> {
    let prefix = format!("{attribute}:");
    let mut lines = manifest.lines();

    let first = lines.find(|line| line.starts_with(&prefix))?;
    let mut value = first[prefix.len()..].trim().to_string();

    for line in lines {
        match line.strip_prefix(' ') {
            Some(continuation) => value.push_str(continuation.trim_end_matches('\r')),
            None => break,
        }
    }

    let value = value.trim().to_string();
    (!value.is_empty()).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_simple_attribute() {
        let manifest = "Manifest-Version: 1.0\r\nMain-Class: org.example.Main\r\n";
        assert_eq!(
            parse_manifest_attribute(manifest, "Main-Class").as_deref(),
            Some("org.example.Main")
        );
    }

    #[test]
    fn joins_continuation_lines() {
        let manifest = "Manifest-Version: 1.0\r\nMain-Class: org.example.very.long.package\r\n .MainClass\r\nBuild: 1\r\n";
        assert_eq!(
            parse_manifest_attribute(manifest, "Main-Class").as_deref(),
            Some("org.example.very.long.package.MainClass")
        );
    }

    #[test]
    fn returns_none_when_absent() {
        assert_eq!(
            parse_manifest_attribute("Manifest-Version: 1.0\n", "Main-Class"),
            None
        );
        assert_eq!(
            parse_manifest_attribute("Main-Class: \n", "Main-Class"),
            None
        );
    }

    #[test]
    fn quotes_and_normalizes_windows_paths() {
        let quoted = quote_argfile_value(r"C:\repo\a.jar;C:\repo\b.jar");
        assert_eq!(quoted, "\"C:/repo/a.jar;C:/repo/b.jar\"");
    }

    #[test]
    fn joins_classpath_with_platform_separator() {
        let joined = join_classpath(&[PathBuf::from("a.jar"), PathBuf::from("b.jar")]);
        let expected = if cfg!(windows) {
            "a.jar;b.jar"
        } else {
            "a.jar:b.jar"
        };
        assert_eq!(joined, expected);
    }
}
