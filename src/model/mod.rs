//! Domain model: workflow definitions, field specs, run/task DTOs, and time helpers.

pub mod definition;
pub mod field;
pub mod run;
pub mod task;
pub mod workflow;

use chrono::{DateTime, SecondsFormat, Utc};

/// Current UTC time in milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

/// Format a stored UTC millisecond timestamp as RFC3339 with millisecond
/// precision and a `Z` suffix.
pub fn format_ms(ms: i64) -> String {
    let timestamp =
        DateTime::<Utc>::from_timestamp_millis(ms).unwrap_or(DateTime::<Utc>::UNIX_EPOCH);
    timestamp.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn format_ms_opt(ms: Option<i64>) -> Option<String> {
    ms.map(format_ms)
}
