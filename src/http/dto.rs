//! API-only DTOs. Workflow, run, and task payloads reuse the domain model
//! structs; these types describe daemon-level responses.

use serde::{Deserialize, Serialize};

use crate::config::RuntimeFile;

/// `GET /api/health` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Health {
    pub status: String,
    pub version: String,
    pub pid: u32,
    pub host: String,
    pub port: u16,
    pub started_at: String,
    pub data_dir: String,
}

impl Health {
    pub fn from_runtime(runtime: &RuntimeFile) -> Self {
        Self {
            status: "ok".to_string(),
            version: runtime.version.clone(),
            pid: runtime.pid,
            host: runtime.host.clone(),
            port: runtime.port,
            started_at: runtime.started_at.clone(),
            data_dir: runtime.data_dir.clone(),
        }
    }
}

/// `POST /api/shutdown` response. The daemon cancels its shutdown token
/// shortly after this body is returned.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShutdownResponse {
    pub status: String,
}
