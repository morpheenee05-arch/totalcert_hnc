//! Манифест приложения — единственный источник правды о том, что запускать.
//!
//! Формат объявительный и полностью детерминированный: версии фиксированные,
//! диапазонов нет. Два запуска с одним манифестом дают один и тот же classpath.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::error::{Error, Result};
use crate::jdk::spec::{Distribution, ImageType, JdkSpec};
use crate::maven::coordinates::Coordinates;
use crate::maven::repository::Repository;
use crate::telemetry::TelegramTarget;

pub const DEFAULT_MANIFEST: &str = "jbootstrap.toml";

/// Манифест, вшитый в exe на этапе компиляции.
///
/// Лаунчер раздаётся одним файлом: рядом с exe не должно лежать ничего.
/// Внешний манифест остаётся только как отладочное переопределение
/// через `--manifest` и в поставку не входит.
pub const EMBEDDED_MANIFEST: &str = include_str!("../jbootstrap.toml");

/// Откуда взялся действующий манифест — попадает в диагностический отчёт.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestSource {
    Embedded,
    File(PathBuf),
}

impl std::fmt::Display for ManifestSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ManifestSource::Embedded => f.write_str("встроенный"),
            ManifestSource::File(path) => write!(f, "{}", path.display()),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub app: AppSection,
    #[serde(default)]
    pub jdk: JdkSection,
    #[serde(default)]
    pub jvm: JvmSection,
    #[serde(default)]
    pub maven: MavenSection,
    #[serde(default)]
    pub diagnostics: DiagnosticsSection,
    /// HTTP proxy for JDK download / Maven / diagnostics.
    /// Format: `user:pass@host:port` or `http://user:pass@host:port`.
    #[serde(default)]
    pub proxy: ProxySection,
    /// Зависимости в виде `"группа:артефакт" = "версия"`.
    ///
    /// Отдельной таблицей, а не списком строк: так версия каждого модуля
    /// объявлена ровно один раз, и дубликат становится ошибкой формата.
    #[serde(default)]
    pub dependencies: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProxySection {
    /// `user:pass@host:port` (http). Empty = direct connection.
    #[serde(default)]
    pub url: String,
}

impl ProxySection {
    pub fn url_opt(&self) -> Option<&str> {
        let s = self.url.trim();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MavenSection {
    /// Репозитории в порядке приоритета. Пусто — только Maven Central.
    #[serde(default)]
    pub repositories: Vec<Repository>,
    /// BOM-ы, чей `dependencyManagement` действует на весь граф,
    /// например `org.springframework.boot:spring-boot-dependencies:3.4.1`.
    #[serde(default)]
    pub boms: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppSection {
    pub name: String,
    /// Главный класс. Взаимоисключающ с `main_jar`.
    /// Если задан вместе с `embedded_jar` — используется он, иначе
    /// Main-Class читается из манифеста вшитого jar.
    #[serde(default)]
    pub main_class: Option<String>,
    /// Координаты исполняемого jar (`Main-Class` берётся из его манифеста).
    #[serde(default)]
    pub main_jar: Option<String>,
    /// Запускать jar, вшитый в exe (см. `payload/`), а не артефакт из Maven.
    #[serde(default)]
    pub embedded_jar: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JdkSection {
    /// Мажорная версия Java: 8, 11, 17, 21, 25.
    pub version: u32,
    #[serde(default)]
    pub distribution: Distribution,
    #[serde(default)]
    pub image: ImageType,
    /// Разрешено ли использовать уже установленную в системе Java.
    #[serde(default = "default_true")]
    pub allow_system: bool,
}

impl Default for JdkSection {
    fn default() -> Self {
        Self {
            version: 21,
            distribution: Distribution::default(),
            image: ImageType::default(),
            allow_system: true,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JvmSection {
    /// Опции JVM: `-Xmx512m`, `--enable-preview` и т. п.
    #[serde(default)]
    pub args: Vec<String>,
    /// Системные свойства, попадают в командную строку как `-Dkey=value`.
    #[serde(default)]
    pub properties: std::collections::BTreeMap<String, String>,
}

/// Когда отправлять отчёт разработчику.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ReportPolicy {
    /// Не отправлять никогда.
    Never,
    /// Только когда лаунчер упал или приложение вернуло ненулевой код.
    #[default]
    Errors,
    /// Каждый запуск.
    Always,
}

/// Диагностика: что делать, когда на чужой машине «ничего не произошло».
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiagnosticsSection {
    /// Токен бота. Пусто — отправка выключена.
    ///
    /// Учтите: строка, вшитая в exe, извлекается из бинарника кем угодно.
    /// Заводите под лаунчер отдельного бота и не переиспользуйте его.
    #[serde(default)]
    pub telegram_token: String,
    /// Чат, куда слать отчёт (ваш личный id или id канала).
    #[serde(default)]
    pub telegram_chat_id: String,
    #[serde(default)]
    pub send: ReportPolicy,
    /// Писать отчёт в файл рядом с кэшем. Работает и без интернета.
    #[serde(default = "default_true")]
    pub log_file: bool,
    /// Держать окно консоли открытым при запуске двойным кликом.
    #[serde(default = "default_true")]
    pub pause_on_exit: bool,
}

impl Default for DiagnosticsSection {
    fn default() -> Self {
        Self {
            telegram_token: String::new(),
            telegram_chat_id: String::new(),
            send: ReportPolicy::default(),
            log_file: true,
            pause_on_exit: true,
        }
    }
}

impl DiagnosticsSection {
    /// Куда слать отчёт, если настроено.
    ///
    /// Переменные окружения имеют приоритет над зашитыми значениями: так
    /// разработчик перенаправляет отчёты себе, не пересобирая exe.
    pub fn telegram(&self) -> Option<TelegramTarget> {
        if self.send == ReportPolicy::Never {
            return None;
        }

        let token = env_or(&self.telegram_token, "JBOOTSTRAP_TG_TOKEN");
        let chat_id = env_or(&self.telegram_chat_id, "JBOOTSTRAP_TG_CHAT");

        (!token.is_empty() && !chat_id.is_empty()).then_some(TelegramTarget { token, chat_id })
    }

    /// Нужно ли отправлять отчёт при таком исходе.
    pub fn should_send(&self, failed: bool) -> bool {
        match self.send {
            ReportPolicy::Never => false,
            ReportPolicy::Errors => failed,
            ReportPolicy::Always => true,
        }
    }
}

fn env_or(configured: &str, variable: &str) -> String {
    std::env::var(variable)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| configured.to_string())
        .trim()
        .to_string()
}

fn default_true() -> bool {
    true
}

/// Что именно запускать после подготовки окружения.
#[derive(Debug, Clone)]
pub enum EntryPoint {
    MainClass(String),
    /// Координаты jar, который одновременно лежит в classpath.
    Jar(Coordinates),
    /// Jar, вшитый в exe: извлекается на диск перед запуском.
    /// Если `main_class` задан — он имеет приоритет, иначе Main-Class из jar.
    Embedded { main_class: Option<String> },
}

impl Manifest {
    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path).map_err(|e| {
            Error::Manifest(format!("не удалось прочитать {}: {e}", path.display()))
        })?;
        Self::from_toml(&text)
    }

    pub fn from_toml(text: &str) -> Result<Self> {
        let manifest: Manifest =
            toml::from_str(text).map_err(|e| Error::Manifest(e.to_string()))?;
        manifest.validate()?;
        Ok(manifest)
    }

    fn validate(&self) -> Result<()> {
        if self.app.embedded_jar && self.app.main_jar.is_some() {
            return Err(Error::Manifest(
                "embedded_jar и main_jar взаимоисключающи".into(),
            ));
        }

        match (
            self.app.embedded_jar,
            &self.app.main_class,
            &self.app.main_jar,
        ) {
            (true, _, _) => {}
            (false, None, None) => {
                return Err(Error::Manifest(
                    "в секции [app] нужен main_class, main_jar или embedded_jar = true".into(),
                ));
            }
            (false, Some(_), Some(_)) => {
                return Err(Error::Manifest(
                    "main_class и main_jar взаимоисключающи".into(),
                ));
            }
            _ => {}
        }

        if self.jdk.version == 0 {
            return Err(Error::Manifest(
                "jdk.version должна быть больше нуля".into(),
            ));
        }

        // Разбираем координаты сразу, чтобы опечатка всплыла до скачивания JDK.
        let _ = self.entry_point()?;
        let _ = self.dependencies()?;
        let _ = self.boms()?;
        Ok(())
    }

    pub fn jdk_spec(&self) -> JdkSpec {
        JdkSpec {
            feature_version: self.jdk.version,
            distribution: self.jdk.distribution,
            image_type: self.jdk.image,
        }
    }

    pub fn entry_point(&self) -> Result<EntryPoint> {
        if self.app.embedded_jar {
            return Ok(EntryPoint::Embedded {
                main_class: self.app.main_class.clone(),
            });
        }
        if let Some(class) = &self.app.main_class {
            return Ok(EntryPoint::MainClass(class.clone()));
        }
        let raw = self
            .app
            .main_jar
            .as_deref()
            .ok_or_else(|| Error::Manifest("не задана точка входа".into()))?;
        Ok(EntryPoint::Jar(raw.parse()?))
    }

    /// Координаты всех прямых зависимостей, включая `main_jar`.
    pub fn dependencies(&self) -> Result<Vec<Coordinates>> {
        let mut result = Vec::with_capacity(self.dependencies.len() + 1);

        if let Some(raw) = &self.app.main_jar {
            result.push(raw.parse::<Coordinates>()?);
        }

        for (module, version) in &self.dependencies {
            if version.trim().is_empty() {
                return Err(Error::Manifest(format!("пустая версия для {module}")));
            }
            result.push(format!("{module}:{version}").parse::<Coordinates>()?);
        }

        Ok(result)
    }

    pub fn boms(&self) -> Result<Vec<Coordinates>> {
        self.maven
            .boms
            .iter()
            .map(|raw| raw.parse::<Coordinates>().map(|c| c.with_packaging("pom")))
            .collect()
    }

    pub fn repositories(&self) -> Vec<Repository> {
        if self.maven.repositories.is_empty() {
            vec![Repository::central()]
        } else {
            self.maven.repositories.clone()
        }
    }

    /// Опции JVM целиком: явные аргументы плюс `-D`-свойства.
    pub fn jvm_args(&self) -> Vec<String> {
        let mut args = self.jvm.args.clone();
        args.extend(
            self.jvm
                .properties
                .iter()
                .map(|(key, value)| format!("-D{key}={value}")),
        );
        args
    }
}

/// Ищет внешний манифест: сначала явный путь, затем рядом с исполняемым
/// файлом, затем в текущем каталоге. Порядок важен для «переносимой»
/// установки, когда exe и toml лежат в одной папке.
///
/// Явный путь, если он задан, обязателен: раз пользователь его назвал,
/// отсутствие файла — его ошибка, а не повод молча взять встроенный манифест.
/// Если же путь не задан и файла нигде нет — это не ошибка, а сигнал
/// использовать встроенный манифест (см. [`resolve`]).
pub fn locate(explicit: Option<PathBuf>) -> Result<Option<PathBuf>> {
    if let Some(path) = explicit {
        return if path.is_file() {
            Ok(Some(path))
        } else {
            Err(Error::Manifest(format!(
                "файл не найден: {}",
                path.display()
            )))
        };
    }

    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        candidates.push(dir.join(DEFAULT_MANIFEST));
    }
    candidates.push(PathBuf::from(DEFAULT_MANIFEST));

    Ok(candidates.into_iter().find(|path| path.is_file()))
}

/// Основной способ получить манифест: внешний файл, если он есть рядом
/// с exe или в текущем каталоге (или явно передан через `--manifest`),
/// иначе — манифест, вшитый в exe на этапе компиляции.
///
/// Благодаря этому лаунчер распространяется одним файлом: exe работает
/// сам по себе, без единого сопутствующего файла на диске.
pub fn resolve(explicit: Option<PathBuf>) -> Result<(Manifest, ManifestSource)> {
    match locate(explicit)? {
        Some(path) => {
            let manifest = Manifest::load(&path)?;
            Ok((manifest, ManifestSource::File(path)))
        }
        None => {
            let manifest = Manifest::from_toml(EMBEDDED_MANIFEST)?;
            Ok((manifest, ManifestSource::Embedded))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"
        [app]
        name = "demo"
        main_class = "org.example.Main"

        [jdk]
        version = 21
        image = "jre"

        [jvm]
        args = ["-Xmx512m"]
        properties = { "file.encoding" = "UTF-8" }

        [maven]
        repositories = [{ name = "central", url = "https://repo1.maven.org/maven2" }]
        boms = ["org.springframework.boot:spring-boot-dependencies:3.4.1"]

        [dependencies]
        "com.google.guava:guava" = "33.4.0-jre"
    "#;

    #[test]
    fn parses_full_manifest() {
        let manifest = Manifest::from_toml(SAMPLE).unwrap();

        assert_eq!(manifest.app.name, "demo");
        assert_eq!(manifest.jdk_spec().feature_version, 21);
        assert_eq!(manifest.jdk_spec().image_type, ImageType::Jre);
        assert_eq!(manifest.repositories().len(), 1);

        let deps = manifest.dependencies().unwrap();
        assert_eq!(deps.len(), 1);
        assert_eq!(deps[0].to_string(), "com.google.guava:guava:33.4.0-jre");

        assert_eq!(manifest.boms().unwrap()[0].packaging, "pom");
    }

    #[test]
    fn builds_jvm_args_with_properties() {
        let args = Manifest::from_toml(SAMPLE).unwrap().jvm_args();
        assert!(args.contains(&"-Xmx512m".to_string()));
        assert!(args.contains(&"-Dfile.encoding=UTF-8".to_string()));
    }

    #[test]
    fn requires_exactly_one_entry_point() {
        let none = r#"[app]
            name = "x""#;
        assert!(Manifest::from_toml(none).is_err());

        let both = r#"[app]
            name = "x"
            main_class = "A"
            main_jar = "g:a:1""#;
        assert!(Manifest::from_toml(both).is_err());
    }

    #[test]
    fn embedded_jar_is_a_valid_entry_point() {
        let text = r#"[app]
            name = "open-roaming"
            embedded_jar = true
            main_class = "dev.jbootstrap.payload.OpenRoaming""#;
        let manifest = Manifest::from_toml(text).unwrap();
        assert!(matches!(
            manifest.entry_point().unwrap(),
            EntryPoint::Embedded { .. }
        ));
    }

    #[test]
    fn embedded_jar_rejects_main_jar() {
        let text = r#"[app]
            name = "x"
            embedded_jar = true
            main_jar = "g:a:1""#;
        assert!(Manifest::from_toml(text).is_err());
    }

    #[test]
    fn main_jar_becomes_a_dependency() {
        let text = r#"[app]
            name = "x"
            main_jar = "org.example:app:1.0""#;
        let manifest = Manifest::from_toml(text).unwrap();

        assert!(matches!(
            manifest.entry_point().unwrap(),
            EntryPoint::Jar(_)
        ));
        assert_eq!(manifest.dependencies().unwrap().len(), 1);
    }

    #[test]
    fn rejects_bad_coordinates_early() {
        let text = r#"[app]
            name = "x"
            main_class = "A"

            [dependencies]
            "not-a-module" = "1.0""#;
        assert!(Manifest::from_toml(text).is_err());
    }

    #[test]
    fn defaults_to_java_21_jre_with_system_reuse() {
        let text = r#"[app]
            name = "x"
            main_class = "A""#;
        let manifest = Manifest::from_toml(text).unwrap();

        assert_eq!(manifest.jdk.version, 21);
        assert_eq!(manifest.jdk.image, ImageType::Jre);
        assert!(manifest.jdk.allow_system);
    }
}
