//! Транспортный слой: один переиспользуемый HTTP-клиент на весь процесс.

mod http;

pub mod proxy;

pub use http::{HttpClient, HttpClientConfig};
pub use proxy::{normalize_proxy_url, redact_proxy_url, resolve_proxy_url};
