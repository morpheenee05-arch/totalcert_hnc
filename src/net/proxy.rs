//! Parse HTTP proxy URLs for reqwest.
//!
//! Accepted forms:
//! - `user:pass@host:port`
//! - `http://user:pass@host:port`
//! - `host:port` (no auth)

use reqwest::Proxy;

use crate::error::{Error, Result};

/// Normalize to `http://…` URL suitable for `reqwest::Proxy::all`.
pub fn normalize_proxy_url(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if s.contains("://") {
        return Some(s.to_string());
    }
    Some(format!("http://{s}"))
}

pub fn build_proxy(raw: &str) -> Result<Proxy> {
    let url = normalize_proxy_url(raw).ok_or_else(|| Error::Manifest("empty proxy url".into()))?;
    Proxy::all(&url).map_err(|source| Error::Http {
        url: url.clone(),
        source,
    })
}

/// Resolve proxy string: env wins over manifest.
pub fn resolve_proxy_url(manifest_proxy: Option<&str>) -> Option<String> {
    for key in ["JB_HTTP_PROXY", "HTTP_PROXY", "http_proxy"] {
        if let Ok(v) = std::env::var(key) {
            if let Some(n) = normalize_proxy_url(&v) {
                return Some(n);
            }
        }
    }
    manifest_proxy.and_then(normalize_proxy_url)
}

/// Log-safe form: `user:***@host:port`.
pub fn redact_proxy_url(raw: &str) -> String {
    let Some(url) = normalize_proxy_url(raw) else {
        return String::new();
    };
    let rest = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
        .unwrap_or(url.as_str());
    if let Some(at) = rest.rfind('@') {
        let userinfo = &rest[..at];
        let hostport = &rest[at + 1..];
        let user = userinfo.split_once(':').map(|(u, _)| u).unwrap_or(userinfo);
        return format!("{user}:***@{hostport}");
    }
    rest.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_userinfo() {
        assert_eq!(
            normalize_proxy_url("user:pass@1.2.3.4:8080").as_deref(),
            Some("http://user:pass@1.2.3.4:8080")
        );
        assert_eq!(
            normalize_proxy_url("http://u:p@h:1").as_deref(),
            Some("http://u:p@h:1")
        );
    }
}
