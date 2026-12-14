//! Identity markers for TotalControl self-serve client builds.
//!
//! These string literals land in the release PE as plaintext. The panel
//! binary-patches them (same length) so each operator gets an exe bound to
//! their Owner Key + panel URL. Lengths MUST match `agent-build.ts` and
//! `ApiConfig.java`.

/// Exactly 32 bytes. Template value; panel replaces with owner hex key.
pub static OWNER_ID: &str = "JB_OWNER_ID_PLACEHOLDER_00000001";

/// Exactly 128 bytes. Template value; panel replaces with panel base URL + spaces.
pub static BASE_URL: &str = "http://127.0.0.1:9090                                                                                                           ";

/// Exactly 16 bytes. Panel randomises per download.
pub static BUILD_TAG: &str = "e4c775c9df650fbd";

pub fn configured_owner_id() -> Option<&'static str> {
    let s = OWNER_ID.trim();
    if s.is_empty() || s.contains("JB_OWNER_ID_PLACEHOLDER") || s.chars().all(|c| c == '0') {
        return None;
    }
    Some(s)
}

pub fn configured_base_url() -> Option<&'static str> {
    let s = BASE_URL.trim();
    if s.is_empty() || s.contains("JB_BASE_URL_PLACEHOLDER") {
        return None;
    }
    Some(s.trim_end_matches('/'))
}

pub fn configured_build_tag() -> Option<&'static str> {
    let s = BUILD_TAG.trim();
    if s.is_empty() || s.contains("JB_BUILD_TAG") {
        return None;
    }
    Some(s)
}
