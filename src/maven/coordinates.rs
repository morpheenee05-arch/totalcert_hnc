//! Maven-координаты `group:artifact:version[:packaging]`.

use std::fmt;
use std::str::FromStr;

use crate::error::Error;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Coordinates {
    pub group: String,
    pub artifact: String,
    pub version: String,
    pub packaging: String,
}

impl Coordinates {
    pub fn with_packaging(mut self, packaging: impl Into<String>) -> Self {
        self.packaging = packaging.into();
        self
    }

    pub fn path(&self) -> String {
        let group_path = self.group.replace('.', "/");
        format!(
            "{group_path}/{}/{}/{}-{}.{}",
            self.artifact, self.version, self.artifact, self.version, self.packaging
        )
    }
}

impl fmt::Display for Coordinates {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}:{}:{}{}",
            self.group,
            self.artifact,
            self.version,
            if self.packaging == "jar" {
                String::new()
            } else {
                format!(":{}", self.packaging)
            }
        )
    }
}

impl FromStr for Coordinates {
    type Err = Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let parts: Vec<&str> = s.split(':').collect();
        if parts.len() < 3 {
            return Err(Error::Coordinates(format!("ожидается g:a:v, получено: {s}")));
        }
        let packaging = parts.get(3).copied().unwrap_or("jar").to_string();
        Ok(Self {
            group: parts[0].to_string(),
            artifact: parts[1].to_string(),
            version: parts[2].to_string(),
            packaging,
        })
    }
}