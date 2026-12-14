//! Eclipse Temurin через Adoptium API v3.

use async_trait::async_trait;

use crate::checksum::Checksum;
use crate::error::{Error, Result};
use crate::jdk::provider::{JdkProvider, JdkRelease};
use crate::jdk::spec::{Distribution, ImageType, JdkSpec, Platform};
use crate::net::HttpClient;

pub struct AdoptiumProvider {
    http: HttpClient,
}

impl AdoptiumProvider {
    pub fn new(http: HttpClient) -> Self {
        Self { http }
    }
}

#[async_trait]
impl JdkProvider for AdoptiumProvider {
    fn id(&self) -> &'static str {
        "Temurin"
    }

    async fn resolve(&self, spec: &JdkSpec, platform: &Platform) -> Result<JdkRelease> {
        if spec.distribution != Distribution::Temurin {
            return Err(Error::Manifest(format!(
                "поставщик Adoptium не поддерживает {:?}",
                spec.distribution
            )));
        }
        let image = match spec.image_type {
            ImageType::Jre => "jre",
            ImageType::Jdk => "jdk",
        };
        let url = format!(
            "https://api.adoptium.net/v3/assets/latest/{}/hotspot?architecture={}&image_type={}&os={}&vendor=eclipse",
            spec.feature_version, platform.arch, image, platform.os
        );

        #[derive(serde::Deserialize)]
        struct Package {
            name: String,
            link: String,
            #[serde(default)]
            size: Option<u64>,
            checksum: Option<String>,
        }

        #[derive(serde::Deserialize)]
        struct Binary {
            package: Package,
        }

        #[derive(serde::Deserialize)]
        struct Asset {
            binary: Binary,
            #[serde(default)]
            release_name: Option<String>,
        }

        let assets: Vec<Asset> = self
            .http
            .get_json(&url)
            .await?
            .ok_or_else(|| Error::Manifest(format!("Adoptium не вернул релиз для {spec}")))?;

        let asset = assets.first().ok_or_else(|| {
            Error::Manifest("пустой ответ Adoptium".into())
        })?;

        let pkg = &asset.binary.package;
        let checksum = pkg
            .checksum
            .as_ref()
            .map(|h| Checksum::Sha256(h.clone()));

        Ok(JdkRelease {
            version: asset
                .release_name
                .clone()
                .unwrap_or_else(|| spec.feature_version.to_string()),
            file_name: pkg.name.clone(),
            url: pkg.link.clone(),
            size: pkg.size,
            checksum,
        })
    }
}