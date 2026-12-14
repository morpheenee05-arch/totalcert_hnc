//! Всё, что связано с получением JVM: спецификация, поставщики, установка.

pub mod adoptium;
pub mod local;
pub mod manager;
pub mod pathenv;
pub mod provider;
pub mod runtime;
pub mod spec;

pub use adoptium::AdoptiumProvider;
pub use manager::JdkManager;
pub use provider::{JdkProvider, JdkRelease};
pub use runtime::{JavaRuntime, RuntimeSource};
pub use spec::{Distribution, ImageType, JdkSpec, Platform};
