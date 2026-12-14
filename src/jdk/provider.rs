//! Абстракция поставщика JDK.

use async_trait::async_trait;

use crate::checksum::Checksum;
use crate::error::Result;
use crate::jdk::spec::{JdkSpec, Platform};

#[derive(Debug, Clone)]
pub struct JdkRelease {
    pub version: String,
    pub file_name: String,
    pub url: String,
    pub size: Option<u64>,
    pub checksum: Option<Checksum>,
}

#[async_trait]
pub trait JdkProvider: Send + Sync {
    fn id(&self) -> &'static str;

    async fn resolve(&self, spec: &JdkSpec, platform: &Platform) -> Result<JdkRelease>;
}