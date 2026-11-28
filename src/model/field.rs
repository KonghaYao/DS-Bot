//! Declared field specs shared by workflow input and agent output.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ValidationError;

pub const MAX_FIELDS: usize = 100;
pub const MAX_FIELD_NAME_LEN: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldType {
    String,
    Number,
    Integer,
    Boolean,
    Object,
    Array,
}

impl FieldType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::String => "string",
            Self::Number => "number",
            Self::Integer => "integer",
            Self::Boolean => "boolean",
            Self::Object => "object",
            Self::Array => "array",
        }
    }

    pub fn matches(self, value: &Value) -> bool {
        match self {
            Self::String => value.is_string(),
            Self::Number => value.is_number(),
            Self::Integer => value.as_i64().is_some() || value.as_u64().is_some(),
            Self::Boolean => value.is_boolean(),
            Self::Object => value.is_object(),
            Self::Array => value.is_array(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FieldSpec {
    #[serde(rename = "type")]
    pub field_type: FieldType,
    #[serde(default = "required_by_default")]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(rename = "enum", default, skip_serializing_if = "Option::is_none")]
    pub enum_values: Option<Vec<Value>>,
}

fn required_by_default() -> bool {
    true
}

/// A named collection of field specs, used for both `input` and `output`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FieldSet {
    pub fields: BTreeMap<String, FieldSpec>,
}

/// Validate names, enum declarations, and the 100-field limit of a field set.
///
/// `path` is the JSON-ish location of the field set, e.g. `input.fields`.
pub fn validate_field_set(
    fields: &BTreeMap<String, FieldSpec>,
    path: &str,
) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    if fields.len() > MAX_FIELDS {
        errors.push(ValidationError::new(
            path,
            format!(
                "at most {MAX_FIELDS} fields are allowed, got {}",
                fields.len()
            ),
        ));
    }

    for (name, spec) in fields {
        let field_path = format!("{path}.{name}");
        if !is_valid_field_name(name) {
            errors.push(ValidationError::new(
                &field_path,
                "field name must match [A-Za-z_][A-Za-z0-9_-]* and be 1..=64 characters",
            ));
        }
        validate_enum_values(spec, &field_path, &mut errors);
    }
    errors
}

fn is_valid_field_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_FIELD_NAME_LEN {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_alphabetic() || first == b'_') {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_' || *byte == b'-')
}

fn validate_enum_values(spec: &FieldSpec, path: &str, errors: &mut Vec<ValidationError>) {
    let Some(values) = &spec.enum_values else {
        return;
    };

    if spec.field_type == FieldType::Object {
        errors.push(ValidationError::new(
            format!("{path}.enum"),
            "enum is not allowed for object fields",
        ));
        return;
    }

    let mut seen = HashSet::new();
    for (index, value) in values.iter().enumerate() {
        let value_path = format!("{path}.enum[{index}]");
        if value.is_null() {
            errors.push(ValidationError::new(
                &value_path,
                "enum values must not be null",
            ));
            continue;
        }

        let matches = if spec.field_type == FieldType::Array {
            is_scalar(value)
        } else {
            spec.field_type.matches(value)
        };
        if !matches {
            let expected = if spec.field_type == FieldType::Array {
                "a scalar array element"
            } else {
                spec.field_type.as_str()
            };
            errors.push(ValidationError::new(
                &value_path,
                format!("enum value must be {expected}"),
            ));
            continue;
        }

        let canonical = serde_json::to_string(value).unwrap_or_default();
        if !seen.insert(canonical) {
            errors.push(ValidationError::new(&value_path, "duplicate enum value"));
        }
    }
}

fn is_scalar(value: &Value) -> bool {
    matches!(value, Value::String(_) | Value::Number(_) | Value::Bool(_))
}

/// Validate a JSON object against the declared field set.
///
/// `path` is the location prefix, e.g. `input` or `output`.
pub fn validate_value_set(
    fields: &BTreeMap<String, FieldSpec>,
    value: &Value,
    path: &str,
) -> Vec<ValidationError> {
    let Some(object) = value.as_object() else {
        return vec![ValidationError::new(
            path,
            format!("expected an object, found {}", value_kind(value)),
        )];
    };

    let mut errors = Vec::new();
    for (name, spec) in fields {
        let field_path = format!("{path}.{name}");
        match object.get(name) {
            None => {
                if spec.required {
                    errors.push(ValidationError::new(
                        &field_path,
                        "required field is missing",
                    ));
                }
            }
            Some(Value::Null) => errors.push(ValidationError::new(
                &field_path,
                format!(
                    "expected {}, found null (optional fields must be omitted, not null)",
                    spec.field_type.as_str()
                ),
            )),
            Some(value) => {
                if !spec.field_type.matches(value) {
                    errors.push(ValidationError::new(
                        &field_path,
                        format!(
                            "expected {}, found {}",
                            spec.field_type.as_str(),
                            value_kind(value)
                        ),
                    ));
                    continue;
                }
                if let Some(allowed) = &spec.enum_values {
                    validate_enum_membership(
                        spec.field_type,
                        allowed,
                        value,
                        &field_path,
                        &mut errors,
                    );
                }
            }
        }
    }

    for name in object.keys() {
        if !fields.contains_key(name) {
            errors.push(ValidationError::new(
                format!("{path}.{name}"),
                "unknown field",
            ));
        }
    }

    errors
}

fn validate_enum_membership(
    field_type: FieldType,
    allowed: &[Value],
    value: &Value,
    path: &str,
    errors: &mut Vec<ValidationError>,
) {
    if field_type == FieldType::Array {
        if let Some(items) = value.as_array() {
            for (index, item) in items.iter().enumerate() {
                if !allowed.iter().any(|candidate| candidate == item) {
                    errors.push(ValidationError::new(
                        format!("{path}[{index}]"),
                        "array element is not one of the allowed enum values",
                    ));
                }
            }
        }
    } else if !allowed.iter().any(|candidate| candidate == value) {
        errors.push(ValidationError::new(
            path,
            "value is not one of the allowed enum values",
        ));
    }
}

fn value_kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(number) => {
            if number.is_i64() || number.is_u64() {
                "integer"
            } else {
                "number"
            }
        }
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

#[cfg(test)]
#[path = "field_test.rs"]
mod tests;
