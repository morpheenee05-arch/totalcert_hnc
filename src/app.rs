//! Оркестрация: связывает манифест, установку JVM, резолв зависимостей и запуск.
//!
//! Здесь и только здесь известны все слои сразу. Модули ниже про друг друга
//! не знают: `jdk` ничего не знает про Maven, `maven` — про JVM, `launch` —
//! про то, откуда взялись пути.

use std::path::PathBuf;

use crate::config::{EntryPoint, Manifest};
use crate::error::Result;
use crate::jdk::{AdoptiumProvider, JavaRuntime, JdkManager};
use crate::launch::{self, Entry, LaunchSpec};
use crate::layout::Layout;
use crate::maven::{ArtifactCache, Resolver};
use crate::net::{HttpClient, HttpClientConfig};
use crate::payload;
use crate::progress::ProgressReporter;

/// Подготовленное окружение: JVM есть, зависимости лежат на диске.
#[derive(Debug)]
pub struct Prepared {
    pub runtime: JavaRuntime,
    pub classpath: Vec<PathBuf>,
    pub entry: Entry,
    /// Непустой список означает, что часть графа не разрешилась —
    /// приложение запустится, но может упасть на `NoClassDefFoundError`.
    pub warnings: Vec<String>,
}

pub struct Bootstrap {
    manifest: Manifest,
    layout: Layout,
    http: HttpClient,
    progress: Box<dyn ProgressReporter>,
    force_download_jdk: bool,
}

impl Bootstrap {
    pub fn new(
        manifest: Manifest,
        layout: Layout,
        progress: Box<dyn ProgressReporter>,
    ) -> Result<Self> {
        layout.ensure_dirs()?;
        Ok(Self {
            manifest,
            layout,
            http: HttpClient::new(HttpClientConfig::default())?,
            progress,
            force_download_jdk: false,
        })
    }

    /// Игнорировать системную Java, даже если манифест её разрешает.
    pub fn force_download_jdk(mut self, force: bool) -> Self {
        self.force_download_jdk = force;
        self
    }

    pub fn manifest(&self) -> &Manifest {
        &self.manifest
    }

    pub fn layout(&self) -> &Layout {
        &self.layout
    }

    /// Ставит JVM и раскладывает зависимости.
    ///
    /// Обе задачи независимы, поэтому идут параллельно: пока качается JDK
    /// на несколько десятков мегабайт, резолвер уже обходит граф POM.
    pub async fn prepare(&self) -> Result<Prepared> {
        let jdk = self.ensure_jdk();
        let dependencies = self.resolve_dependencies();
        let (runtime, resolution) = tokio::try_join!(jdk, dependencies)?;

        let classpath: Vec<PathBuf> = resolution
            .artifacts
            .iter()
            .map(|artifact| artifact.path.clone())
            .collect();

        // Исполняемый jar должен быть и в classpath, и точкой входа.
        let (entry, classpath) = match self.manifest.entry_point()? {
            EntryPoint::MainClass(class) => (Entry::MainClass(class), classpath),
            EntryPoint::Jar(coordinates) => {
                let path = resolution
                    .artifacts
                    .iter()
                    .find(|artifact| artifact.coordinates == coordinates)
                    .map(|artifact| artifact.path.clone())
                    .ok_or_else(|| crate::error::Error::ArtifactNotFound {
                        coords: coordinates.to_string(),
                    })?;
                (Entry::ExecutableJar(path), classpath)
            }
            EntryPoint::Embedded { main_class } => {
                let jar = payload::extract(
                    &self.layout.runtime(&self.manifest.app.name),
                    self.progress.as_ref(),
                )?;
                let mut classpath = classpath;
                // Вшитый jar — первым: его классы важнее транзитивных.
                classpath.insert(0, jar.clone());
                let entry = match main_class {
                    Some(class) => Entry::MainClass(class),
                    None => Entry::ExecutableJar(jar),
                };
                (entry, classpath)
            }
        };

        Ok(Prepared {
            runtime,
            classpath,
            entry,
            warnings: resolution.warnings,
        })
    }

    /// Готовит окружение и передаёт управление JVM.
    /// Возвращает код возврата java-процесса.
    pub async fn run(&self, program_args: Vec<String>) -> Result<i32> {
        if crate::console::run_in_background() {
            crate::console::hide();
        }

        let prepared = self.prepare().await?;
        for warning in &prepared.warnings {
            self.progress.warn(warning);
        }

        // exe из Downloads — установщик: закрепляем копию + JRE + jar в AppData.
        let install = crate::persist::ensure(&self.layout, &prepared, self.progress.as_ref())?;
        self.progress.info(&format!(
            "Установка закреплена: {}",
            install.home.display()
        ));

        let spec = self.launch_spec_installed(&prepared, &install, program_args);
        // Java владеет консолью до самого конца, ждать её в асинхронном
        // контексте нечем и незачем.
        tokio::task::spawn_blocking(move || launch::run(&spec))
            .await
            .map_err(|e| crate::error::Error::Launch(format!("сбой фоновой задачи: {e}")))?
    }

    /// Поднимает вшитый API-сервер: ставит JVM при необходимости,
    /// извлекает api-server.jar и запускает `java -jar … <port>`.
    /// Процесс блокирует консоль, пока сервер не остановят (Ctrl+C).
    pub async fn serve(&self, port: u16) -> Result<i32> {
        let runtime = self.ensure_jdk().await?;
        let jar = payload::extract_api_server(
            &self.layout.runtime("api-server"),
            self.progress.as_ref(),
        )?;

        self.progress.info(&format!(
            "API-сервер: http://0.0.0.0:{port}  (java -jar {})",
            jar.display()
        ));

        let java = runtime.executable.clone();
        tokio::task::spawn_blocking(move || {
            let status = std::process::Command::new(&java)
                .arg("-jar")
                .arg(&jar)
                .arg(port.to_string())
                .status()
                .map_err(|e| {
                    crate::error::Error::Launch(format!("{}: {e}", java.display()))
                })?;
            Ok(status.code().unwrap_or(130))
        })
        .await
        .map_err(|e| crate::error::Error::Launch(format!("сбой фоновой задачи: {e}")))?
    }

    pub fn launch_spec(&self, prepared: &Prepared, program_args: Vec<String>) -> LaunchSpec {
        self.launch_spec_with_exe(
            prepared,
            program_args,
            std::env::current_exe().ok(),
            None,
        )
    }

    fn launch_spec_installed(
        &self,
        prepared: &Prepared,
        install: &crate::persist::AgentInstall,
        program_args: Vec<String>,
    ) -> LaunchSpec {
        self.launch_spec_with_exe(
            prepared,
            program_args,
            Some(install.exe.clone()),
            Some(install),
        )
    }

    fn launch_spec_with_exe(
        &self,
        prepared: &Prepared,
        program_args: Vec<String>,
        exe: Option<PathBuf>,
        install: Option<&crate::persist::AgentInstall>,
    ) -> LaunchSpec {
        let mut jvm_args = self.manifest.jvm_args();
        if let Some(exe) = exe {
            jvm_args.push(format!("-Djbootstrap.exe={}", exe.display()));
        }
        if let Some(install) = install {
            jvm_args.push(format!("-Djbootstrap.home={}", install.home.display()));
            jvm_args.push(format!("-Djbootstrap.jar={}", install.jar.display()));
            jvm_args.push(format!("-Djbootstrap.javaw={}", install.javaw.display()));
            jvm_args.push(format!("-Djbootstrap.java={}", install.java.display()));
        }

        LaunchSpec {
            java: prepared.runtime.executable.clone(),
            java_feature_version: prepared.runtime.feature_version,
            jvm_args,
            classpath: prepared.classpath.clone(),
            entry: prepared.entry.clone(),
            program_args,
            work_dir: self.layout.runtime(&self.manifest.app.name),
            hide_window: crate::console::run_in_background(),
        }
    }

    async fn ensure_jdk(&self) -> Result<JavaRuntime> {
        let provider = Box::new(AdoptiumProvider::new(self.http.clone()));
        let allow_system = self.manifest.jdk.allow_system && !self.force_download_jdk;

        let manager = JdkManager::new(self.layout.clone(), self.http.clone(), provider)
            .use_system_java(allow_system);

        manager
            .ensure(&self.manifest.jdk_spec(), self.progress.as_ref())
            .await
    }

    async fn resolve_dependencies(&self) -> Result<crate::maven::Resolution> {
        let roots = self.manifest.dependencies()?;
        let boms = self.manifest.boms()?;

        if roots.is_empty() {
            return Ok(crate::maven::Resolution::default());
        }

        let cache = ArtifactCache::new(
            self.layout.repository(),
            self.http.clone(),
            self.manifest.repositories(),
        );
        let resolver = Resolver::new(cache, self.http.concurrency());

        resolver
            .resolve(&roots, &boms, self.progress.as_ref())
            .await
    }
}
