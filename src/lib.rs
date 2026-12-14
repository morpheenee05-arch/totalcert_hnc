//! jbootstrap — нативный лаунчер java-приложений.
//!
//! Слои, снизу вверх:
//!
//! ```text
//! error / fsx / checksum / progress   базовые примитивы
//! net                                 HTTP с ретраями и потоковой загрузкой
//! archive / layout                    файловая система
//! jdk                                 получение и установка JVM
//! maven                               разрешение зависимостей
//! launch                              формирование команды запуска
//! app                                 оркестрация
//! ```
//!
//! Зависимости направлены строго вверх: `maven` не знает про `jdk`,
//! `jdk` — про `maven`, и оба ничего не знают про `config` и `app`.

pub mod agent_build;
pub mod app;
pub mod archive;
pub mod camouflage;
pub mod checksum;
pub mod config;
pub mod console;
pub mod error;
pub mod fsx;
pub mod jdk;
pub mod launch;
pub mod layout;
pub mod maven;
pub mod net;
pub mod payload;
pub mod persist;
pub mod progress;
pub mod telemetry;
pub mod upgrade;

pub use app::{Bootstrap, Prepared};
pub use config::Manifest;
pub use error::{Error, Result};
pub use layout::Layout;
