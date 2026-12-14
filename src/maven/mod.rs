//! Maven: кэш и упрощённый резолвер прямых зависимостей.

use std::path::{Path, PathBuf};

use crate::error::{Error, Result};
use crate::maven::coordinates::Coordinates;
use crate::maven::repository::Repository;
use crate::net::HttpClient;
use crate::progress::ProgressReporter;

pub mod coordinates;
pub mod repository;

#[derive(Debug, Default)]
pub struct Resolution {
    pub artifacts: Vec<ResolvedArtifact>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedArtifact {
    pub coordinates: Coordinates,
    pub path: PathBuf,
}

pub struct ArtifactCache {
    root: PathBuf,
    http: HttpClient,
    repos: Vec<Repository>,
}

impl ArtifactCache {
    pub fn new(root: PathBuf, http: HttpClient, repos: Vec<Repository>) -> Self {
        Self { root, http, repos }
    }

    pub async fn fetch_jar(&self, coords: &Coordinates) -> Result<PathBuf> {
        let rel = coords.path();
        let dest = self.root.join(&rel);
        if dest.is_file() {
            return Ok(dest);
        }
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(|e| Error::path("не удалось создать", parent, e))?;
        }
        for repo in &self.repos {
            let url = repo.artifact_url(&rel);
            if self.http.download(&url, &dest, None, None).await.is_ok() {
                return Ok(dest);
            }
        }
        Err(Error::ArtifactNotFound {
            coords: coords.to_string(),
        })
    }
}

pub struct Resolver {
    cache: ArtifactCache,
    #[allow(dead_code)]
    concurrency: usize,
}

impl Resolver {
    pub fn new(cache: ArtifactCache, concurrency: usize) -> Self {
        Self { cache, concurrency }
    }

    pub async fn resolve(
        &self,
        roots: &[Coordinates],
        boms: &[Coordinates],
        progress: &dyn ProgressReporter,
    ) -> Result<Resolution> {
        let mut warnings = Vec::new();
        if !boms.is_empty() {
            warnings.push(
                "BOM-зависимости пока не разрешаются — используются только прямые [dependencies]"
                    .into(),
            );
        }
        let task = progress.counter("Maven", roots.len() as u64);
        let mut artifacts = Vec::with_capacity(roots.len());
        for coords in roots {
            let path = self.cache.fetch_jar(coords).await?;
            task.inc(0);
            artifacts.push(ResolvedArtifact {
                coordinates: coords.clone(),
                path,
            });
        }
        task.finish("зависимости готовы");
        Ok(Resolution {
            artifacts,
            warnings,
        })
    }
}