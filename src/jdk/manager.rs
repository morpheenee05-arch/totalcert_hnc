//! Установка и переиспользование JVM.
//!
//! Инвариант: каталог установки появляется целиком или не появляется вовсе.
//! Распаковка идёт во временный каталог-сосед, и только после записи файла-
//! маркера каталог переезжает на финальное имя. Поэтому прерванная установка
//! не оставляет «полуживой» JVM, которую следующий запуск примет за готовую.

use std::path::{Path, PathBuf};

use crate::archive;
use crate::error::{Error, IoResultExt, Result};
use crate::fsx;
use crate::jdk::local;
use crate::jdk::pathenv;
use crate::jdk::provider::JdkProvider;
use crate::jdk::runtime::{JavaRuntime, RuntimeSource};
use crate::jdk::spec::{JdkSpec, Platform, parse_feature_version};
use crate::layout::Layout;
use crate::net::HttpClient;
use crate::progress::ProgressReporter;

/// Имя файла-маркера завершённой установки; содержит версию сборки.
const MARKER: &str = ".jbootstrap-release";

pub struct JdkManager {
    layout: Layout,
    http: HttpClient,
    provider: Box<dyn JdkProvider>,
    /// Разрешено ли брать уже установленную в системе Java.
    use_system_java: bool,
}

impl JdkManager {
    pub fn new(layout: Layout, http: HttpClient, provider: Box<dyn JdkProvider>) -> Self {
        Self {
            layout,
            http,
            provider,
            use_system_java: true,
        }
    }

    pub fn use_system_java(mut self, enabled: bool) -> Self {
        self.use_system_java = enabled;
        self
    }

    /// Гарантирует наличие подходящей JVM и возвращает её.
    ///
    /// Порядок проверок: системная Java -> ранее установленная нами -> скачать.
    pub async fn ensure(
        &self,
        spec: &JdkSpec,
        progress: &dyn ProgressReporter,
    ) -> Result<JavaRuntime> {
        if self.use_system_java
            && let Some(runtime) = local::discover(spec)
        {
            progress.info(&format!("Используется системная Java {}", runtime.version));
            return Ok(runtime);
        }

        let install_dir = self.layout.jdks().join(spec.install_key());
        if let Some(runtime) = self.load_installed(&install_dir) {
            progress.info(&format!("Java {} уже установлена", runtime.version));
            self.ensure_on_path(&runtime, progress);
            return Ok(runtime);
        }

        let runtime = self.install(spec, &install_dir, progress).await?;
        self.ensure_on_path(&runtime, progress);
        Ok(runtime)
    }

    /// Дописывает `bin` установленной нами JVM в PATH пользователя, чтобы
    /// `java`/`javac` заработали и из обычного cmd, не только через лаунчер.
    /// Сбой здесь не должен ронять запуск — это удобство, а не необходимость.
    fn ensure_on_path(&self, runtime: &JavaRuntime, progress: &dyn ProgressReporter) {
        let Some(bin) = runtime.executable.parent() else {
            return;
        };

        match pathenv::add_to_user_path(bin) {
            Ok(true) => progress.info(&format!(
                "Добавлено в PATH: {} (новые окна cmd/PowerShell увидят java)",
                bin.display()
            )),
            Ok(false) => {}
            Err(e) => progress.warn(&format!("не удалось добавить {} в PATH: {e}", bin.display())),
        }
    }

    /// Проверяет ранее установленную JVM: маркер на месте и `bin/java` существует.
    fn load_installed(&self, install_dir: &Path) -> Option<JavaRuntime> {
        let version = std::fs::read_to_string(install_dir.join(MARKER)).ok()?;
        let version = version.trim().to_string();
        let home = archive::find_java_home(install_dir)?;
        let executable = archive::java_executable_in(&home)?;
        let feature_version = parse_feature_version(&version)?;

        Some(JavaRuntime {
            home,
            executable,
            version,
            feature_version,
            source: RuntimeSource::Cached,
        })
    }

    async fn install(
        &self,
        spec: &JdkSpec,
        install_dir: &Path,
        progress: &dyn ProgressReporter,
    ) -> Result<JavaRuntime> {
        let platform = Platform::current()?;
        let release = self.provider.resolve(spec, &platform).await?;

        progress.info(&format!(
            "{} {} для {platform}",
            self.provider.id(),
            release.version
        ));
        if release.checksum.is_none() {
            progress.warn(&format!(
                "{} не публикует контрольную сумму — целостность архива не проверяется",
                self.provider.id()
            ));
        }

        // Архив кладём в staging: он нужен один раз и переживает только распаковку.
        let archive_path = self.layout.staging().join(&release.file_name);
        let task = progress.task(&release.file_name, release.size);
        self.http
            .download(
                &release.url,
                &archive_path,
                release.checksum.as_ref(),
                Some(task.as_ref()),
            )
            .await?;
        task.finish(&release.file_name);

        let unpack_task = progress.task(&format!("распаковка {}", release.version), None);
        let result = self
            .unpack(&archive_path, install_dir, &release.version)
            .await;
        fsx::cleanup(&archive_path);
        let home = result?;
        unpack_task.finish(&format!("Java {} установлена", release.version));

        let executable = archive::java_executable_in(&home).ok_or_else(|| Error::JdkNotFound {
            spec: spec.to_string(),
            platform: platform.to_string(),
        })?;

        Ok(JavaRuntime {
            home,
            executable,
            feature_version: parse_feature_version(&release.version)
                .unwrap_or(spec.feature_version),
            version: release.version,
            source: RuntimeSource::Downloaded,
        })
    }

    /// Распаковывает архив во временный каталог и атомарно переносит на место.
    async fn unpack(
        &self,
        archive_path: &Path,
        install_dir: &Path,
        version: &str,
    ) -> Result<PathBuf> {
        let staging = fsx::temp_sibling(install_dir);
        let archive_path = archive_path.to_path_buf();
        let staging_for_task = staging.clone();

        // Распаковка — блокирующий I/O и CPU: уводим в отдельный пул.
        let unpacked = tokio::task::spawn_blocking(move || {
            archive::extract(&archive_path, &staging_for_task, 1)
        })
        .await
        .map_err(|e| Error::Launch(format!("сбой фоновой задачи распаковки: {e}")))?;

        if let Err(e) = unpacked {
            fsx::cleanup(&staging);
            return Err(e);
        }

        // Маркер пишем до переноса — иначе гонка: каталог уже виден, а маркера нет.
        let marker = staging.join(MARKER);
        if let Err(e) = std::fs::write(&marker, version).ctx("не удалось записать маркер", &marker)
        {
            fsx::cleanup(&staging);
            return Err(e);
        }

        fsx::promote(&staging, install_dir)?;

        archive::find_java_home(install_dir).ok_or_else(|| Error::Archive {
            archive: install_dir.display().to_string(),
            reason: "в распакованном дистрибутиве нет bin/java".into(),
        })
    }
}
