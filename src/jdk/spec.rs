//! Спецификация требуемой JVM.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Distribution {
    #[default]
    Temurin,
}

impl fmt::Display for Distribution {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("temurin")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ImageType {
    #[default]
    Jdk,
    Jre,
}

impl fmt::Display for ImageType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Jdk => f.write_str("jdk"),
            Self::Jre => f.write_str("jre"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct JdkSpec {
    pub feature_version: u32,
    pub distribution: Distribution,
    pub image_type: ImageType,
}

impl JdkSpec {
    pub fn install_key(&self) -> String {
        format!(
            "{}-{}-{}",
            self.distribution, self.image_type, self.feature_version
        )
    }
}

impl fmt::Display for JdkSpec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{} {} {}",
            self.distribution, self.image_type, self.feature_version
        )
    }
}

#[derive(Debug, Clone)]
pub struct Platform {
    pub os: String,
    pub arch: String,
}

impl Platform {
    pub fn current() -> Result<Self> {
        let os = if cfg!(windows) {
            "windows"
        } else if cfg!(target_os = "macos") {
            "mac"
        } else {
            "linux"
        };
        let arch = if cfg!(target_arch = "x86_64") {
            "x64"
        } else if cfg!(target_arch = "aarch64") {
            "aarch64"
        } else {
            return Err(Error::UnsupportedPlatform(format!(
                "неподдерживаемая архитектура: {}",
                std::env::consts::ARCH
            )));
        };
        Ok(Self {
            os: os.into(),
            arch: arch.into(),
        })
    }
}

impl fmt::Display for Platform {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}-{}", self.os, self.arch)
    }
}

pub fn parse_feature_version(version: &str) -> Option<u32> {
    let digits: String = version.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}