//! HTTP API: Axum router, API DTOs, and the unified JSON error envelope.
//!
//! The daemon lifecycle in [`crate::daemon`] owns binding, runtime files, and
//! graceful shutdown; this module only wires handlers to [`AppState`].

pub mod api;
pub mod dto;
pub mod error;

pub use api::{router, AppState};
pub use dto::{Health, ShutdownResponse};
pub use error::{ApiError, ApiErrorBody};

/// Maximum accepted request body size for every endpoint (SPEC section 12).
pub const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
