//! Lightflow: a local, single-process YAML DAG workflow daemon with an HTTP
//! API and a typed Rust client.
//!
//! The core engine, configuration, and persistence live in the submodules;
//! [`http`] exposes the Axum API, [`daemon`] owns the foreground lifecycle, and
//! [`client`] is the typed client used by the CLI and embedders.

pub mod cli;
pub mod client;
pub mod config;
pub mod daemon;
pub mod db;
pub mod engine;
pub mod error;
pub mod http;
pub mod model;
pub mod ui;

pub use cli::{Cli, OutputMode};
pub use client::{ClientError, DaemonOptions, LightflowClient};
pub use engine::{Engine, Scheduler};
pub use error::{AppError, Result, ValidationError, ValidationReport};
