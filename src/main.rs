//! CLI-обёртка. Вся логика живёт в библиотеке — здесь только разбор
//! аргументов, вывод ошибок и коды возврата.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};

use jbootstrap::app::Bootstrap;
use jbootstrap::config::{self, ManifestSource};
use jbootstrap::console;
use jbootstrap::error::Result;
use jbootstrap::launch;
use jbootstrap::layout::Layout;
use jbootstrap::progress::{ConsoleReporter, ProgressReporter, SilentReporter};

/// Код возврата самого лаунчера. Коды java-приложения пробрасываются как есть,
/// поэтому для собственных ошибок берётся значение из «служебного» диапазона.
const LAUNCHER_FAILURE: u8 = 70;

#[derive(Parser, Debug)]
#[command(
    name = "jbootstrap",
    version,
    about = "Ставит JVM и зависимости Maven, затем запускает java-приложение",
    long_about = None
)]
struct Cli {
    /// Путь к манифесту. По умолчанию — jbootstrap.toml рядом с exe или
    /// в текущем каталоге, а если его нигде нет — манифест, вшитый в exe.
    #[arg(short, long, global = true)]
    manifest: Option<PathBuf>,

    /// Каталог для JDK и кэша артефактов.
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,

    /// Подробный лог (повторяйте для большей детализации).
    #[arg(short, long, global = true, action = clap::ArgAction::Count)]
    verbose: u8,

    /// Без прогресс-баров и информационных сообщений.
    #[arg(short, long, global = true)]
    quiet: bool,

    /// Internal: elevated UAC handoff → forward to Java as --persist-admin.
    #[arg(long, global = true, hide = true)]
    persist_admin: bool,

    /// Internal: elevated UAC handoff → forward to Java as --elevated.
    #[arg(long, global = true, hide = true)]
    elevated: bool,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// Подготовить окружение и запустить приложение (действие по умолчанию).
    Run {
        /// Аргументы, которые получит java-приложение.
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Только скачать JVM и зависимости, ничего не запуская.
    Install,
    /// Показать, что именно будет запущено.
    Info,
    /// Удалить установленные JDK и кэш артефактов.
    Clean,
    /// Поднять вшитый API-сервер (приёмник данных от клиентов).
    Serve {
        /// Порт HTTP (по умолчанию 8080).
        #[arg(short, long, default_value_t = 8080)]
        port: u16,
    },
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    init_tracing(cli.verbose);

    // Запуск двойным кликом / из автозагрузки: payload уходит в фон без CMD.
    let background_run = matches!(cli.command, None | Some(Command::Run { .. }))
        && console::run_in_background();
    let should_offer_pause = !cli.quiet
        && matches!(cli.command, None | Some(Command::Run { .. }))
        && console::owns_console()
        && !background_run;

    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(e) => {
            eprintln!("Ошибка: не удалось создать исполнитель tokio: {e}");
            return ExitCode::from(LAUNCHER_FAILURE);
        }
    };

    let exit_code = match runtime.block_on(dispatch(cli)) {
        Ok(code) => ExitCode::from(u8::try_from(code).unwrap_or(1)),
        Err(e) => {
            report(&e);
            ExitCode::from(LAUNCHER_FAILURE)
        }
    };

    if should_offer_pause {
        console::wait_for_key();
    }

    exit_code
}

async fn dispatch(cli: Cli) -> Result<i32> {
    let (manifest, manifest_source) = config::resolve(cli.manifest.clone())?;

    let layout = match &cli.data_dir {
        Some(dir) => Layout::with_root(dir),
        None => Layout::discover()?,
    };

    let background_run = matches!(cli.command, None | Some(Command::Run { .. }))
        && console::run_in_background();

    let progress: Box<dyn ProgressReporter> = if cli.quiet || background_run {
        Box::new(SilentReporter)
    } else {
        Box::new(ConsoleReporter::new())
    };

    let bootstrap = Bootstrap::new(manifest, layout, progress)?;

    match cli.command.unwrap_or(Command::Run { args: Vec::new() }) {
        Command::Run { mut args } => {
            // Elevate UAC may pass flags at top-level or under `run`.
            if cli.persist_admin && !args.iter().any(|a| a.eq_ignore_ascii_case("--persist-admin")) {
                args.push("--persist-admin".into());
            }
            if cli.elevated && !args.iter().any(|a| a.eq_ignore_ascii_case("--elevated")) {
                args.push("--elevated".into());
            }
            bootstrap.run(args).await
        }

        Command::Install => {
            let prepared = bootstrap.prepare().await?;
            for warning in &prepared.warnings {
                eprintln!("  ! {warning}");
            }
            println!(
                "Готово: {}, {} артефактов в classpath",
                prepared.runtime,
                prepared.classpath.len()
            );
            Ok(0)
        }

        Command::Info => {
            let prepared = bootstrap.prepare().await?;
            print_info(&bootstrap, &prepared, &manifest_source);
            Ok(0)
        }

        Command::Clean => {
            clean(bootstrap.layout())?;
            println!("Кэш очищен: {}", bootstrap.layout().root().display());
            Ok(0)
        }

        Command::Serve { port } => bootstrap.serve(port).await,
    }
}

fn print_info(bootstrap: &Bootstrap, prepared: &jbootstrap::Prepared, manifest_source: &ManifestSource) {
    let manifest = bootstrap.manifest();

    println!("Приложение : {}", manifest.app.name);
    println!("Манифест   : {manifest_source}");
    println!("JVM        : {}", prepared.runtime);
    println!("Данные     : {}", bootstrap.layout().root().display());
    println!("Classpath  : {} артефактов", prepared.classpath.len());

    for entry in &prepared.classpath {
        println!("  {}", entry.display());
    }

    let spec = bootstrap.launch_spec(prepared, Vec::new());
    match launch::build_command(&spec) {
        Ok(command) => println!("Команда    : {command:?}"),
        Err(e) => println!("Команда    : не собрана — {e}"),
    }

    for warning in &prepared.warnings {
        println!("  ! {warning}");
    }
}

fn clean(layout: &Layout) -> Result<()> {
    for dir in [layout.jdks(), layout.repository(), layout.staging()] {
        if dir.exists() {
            std::fs::remove_dir_all(&dir)
                .map_err(|e| jbootstrap::Error::path("не удалось удалить", &dir, e))?;
        }
    }
    Ok(())
}

fn init_tracing(verbosity: u8) {
    let level = match verbosity {
        0 => "warn",
        1 => "info",
        2 => "debug",
        _ => "trace",
    };

    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(format!("jbootstrap={level}")));

    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .with_target(false)
        .init();
}

/// Печатает ошибку вместе со всей цепочкой причин — без этого
/// `thiserror`-обёртки скрывают настоящий повод падения.
fn report(error: &jbootstrap::Error) {
    eprintln!("Ошибка: {error}");

    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        eprintln!("  причина: {cause}");
        source = cause.source();
    }
}
