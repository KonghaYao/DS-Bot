//! Unified JSON error envelope and rejection mapping.
//!
//! Every failure leaves the API as
//! `{"error":{"code":"...","message":"...","details":[...]}}` with one of the
//! statuses 400, 404, 409, or 500 (SPEC section 8).

use axum::extract::rejection::{JsonRejection, QueryRejection, StringRejection};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;

use crate::error::{AppError, ValidationError};
use crate::http::MAX_BODY_BYTES;

#[derive(Debug, Serialize)]
pub struct ApiError {
    #[serde(skip)]
    status: StatusCode,
    pub error: ApiErrorBody,
}

#[derive(Debug, Serialize)]
pub struct ApiErrorBody {
    pub code: String,
    pub message: String,
    pub details: Vec<ValidationError>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            error: ApiErrorBody {
                code: code.into(),
                message: message.into(),
                details: Vec::new(),
            },
        }
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    pub fn with_details(mut self, details: Vec<ValidationError>) -> Self {
        self.error.details = details;
        self
    }

    pub fn validation(message: impl Into<String>, details: Vec<ValidationError>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "validation_error", message).with_details(details)
    }

    pub fn not_found(resource: &str, id: &str) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "not_found",
            format!("{resource} not found: {id}"),
        )
    }

    pub fn from_query_rejection(rejection: QueryRejection) -> Self {
        let text = rejection.body_text();
        Self::validation(
            "invalid query string",
            vec![ValidationError::new("query", text)],
        )
    }

    pub fn from_json_rejection(rejection: JsonRejection) -> Self {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            return Self::payload_too_large();
        }
        let text = rejection.body_text();
        let message = if rejection.status() == StatusCode::UNSUPPORTED_MEDIA_TYPE {
            "expected request with `Content-Type: application/json`".to_string()
        } else {
            format!("invalid JSON request body: {text}")
        };
        Self::validation(message, vec![ValidationError::new("body", text)])
    }

    pub fn from_string_rejection(rejection: StringRejection) -> Self {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            return Self::payload_too_large();
        }
        let text = rejection.body_text();
        Self::validation(
            format!("invalid request body: {text}"),
            vec![ValidationError::new("body", text)],
        )
    }

    fn payload_too_large() -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "payload_too_large",
            format!("request body must not exceed {MAX_BODY_BYTES} bytes"),
        )
    }
}

impl From<AppError> for ApiError {
    fn from(error: AppError) -> Self {
        let status = match &error {
            AppError::Validation(_) | AppError::Yaml { .. } => StatusCode::BAD_REQUEST,
            AppError::NotFound { .. } => StatusCode::NOT_FOUND,
            AppError::Conflict { .. } => StatusCode::CONFLICT,
            AppError::Database(_)
            | AppError::Migration(_)
            | AppError::Config { .. }
            | AppError::Io(_)
            | AppError::DaemonLocked { .. }
            | AppError::Internal { .. } => StatusCode::INTERNAL_SERVER_ERROR,
        };

        let details = match &error {
            AppError::Validation(report) => report.errors.clone(),
            AppError::Yaml {
                message,
                line,
                column,
            } => {
                let location = match (line, column) {
                    (Some(line), Some(column)) => format!("line {line}, column {column}: "),
                    (Some(line), None) => format!("line {line}: "),
                    _ => String::new(),
                };
                vec![ValidationError::new("yaml", format!("{location}{message}"))]
            }
            _ => Vec::new(),
        };

        if status == StatusCode::INTERNAL_SERVER_ERROR {
            tracing::error!(error = %error, "request failed internally");
            return Self::new(status, error.code(), "internal server error");
        }

        Self {
            status,
            error: ApiErrorBody {
                code: error.code().to_string(),
                message: error.to_string(),
                details,
            },
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = self.status;
        (status, Json(self)).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ValidationReport;

    #[test]
    fn validation_error_maps_to_bad_request_with_details() {
        let error: ApiError = AppError::Validation(ValidationReport::single(
            "nodes[1].needs[0]",
            "unknown node",
        ))
        .into();
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        assert_eq!(error.error.code, "validation_error");
        assert_eq!(error.error.details.len(), 1);
    }

    #[test]
    fn not_found_and_conflict_statuses() {
        let not_found: ApiError = AppError::not_found("run", "x").into();
        assert_eq!(not_found.status(), StatusCode::NOT_FOUND);
        let conflict: ApiError = AppError::conflict("run_not_running", "x").into();
        assert_eq!(conflict.status(), StatusCode::CONFLICT);
        let internal: ApiError = AppError::internal("x").into();
        assert_eq!(internal.status(), StatusCode::INTERNAL_SERVER_ERROR);
    }

    #[test]
    fn yaml_error_keeps_location_in_details() {
        let error: ApiError = AppError::Yaml {
            message: "did not find expected node content".to_string(),
            line: Some(3),
            column: Some(1),
        }
        .into();
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        let detail = error.error.details.first().expect("details");
        assert_eq!(detail.path, "yaml");
        assert!(detail.message.contains("line 3, column 1"));
    }

    #[test]
    fn not_found_and_conflict_include_empty_details() {
        let not_found: ApiError = AppError::not_found("run", "x").into();
        let value = serde_json::to_value(not_found).expect("serialize");
        assert_eq!(value["error"]["details"], serde_json::json!([]));

        let conflict: ApiError = AppError::conflict("run_not_running", "x").into();
        let value = serde_json::to_value(conflict).expect("serialize");
        assert_eq!(value["error"]["details"], serde_json::json!([]));
    }

    #[test]
    fn api_error_serializes_the_wrapped_envelope() {
        let error = ApiError::validation("bad", vec![ValidationError::new("name", "invalid")]);
        let value = serde_json::to_value(error).expect("serialize");
        assert_eq!(value["error"]["code"], "validation_error");
        assert_eq!(value["error"]["details"][0]["path"], "name");
    }
}
