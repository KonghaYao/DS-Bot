use std::collections::BTreeMap;

use serde_json::{json, Value};

use crate::model::field::{validate_field_set, validate_value_set, FieldSpec, FieldType};

fn spec(field_type: FieldType, required: bool) -> FieldSpec {
    FieldSpec {
        field_type,
        required,
        description: None,
        enum_values: None,
    }
}

fn fields(entries: &[(&str, FieldSpec)]) -> BTreeMap<String, FieldSpec> {
    entries
        .iter()
        .map(|(name, spec)| ((*name).to_string(), spec.clone()))
        .collect()
}

#[test]
fn required_defaults_and_optional_fields() {
    let yaml = r#"
type: string
"#;
    let parsed: FieldSpec = serde_norway::from_str(yaml).expect("field spec");
    assert!(parsed.required);

    let fields = fields(&[
        ("name", spec(FieldType::String, true)),
        ("nickname", spec(FieldType::String, false)),
    ]);
    let errors = validate_value_set(&fields, &json!({}), "input");
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].path, "input.name");

    let errors = validate_value_set(&fields, &json!({"name": "x"}), "input");
    assert!(errors.is_empty());
}

#[test]
fn null_is_a_type_mismatch_and_unknown_fields_are_rejected() {
    let fields = fields(&[
        ("name", spec(FieldType::String, true)),
        ("nickname", spec(FieldType::String, false)),
    ]);
    let errors = validate_value_set(
        &fields,
        &json!({"name": null, "nickname": "ok", "extra": 1}),
        "output",
    );
    assert_eq!(errors.len(), 2);
    assert!(errors.iter().any(|error| error.path == "output.name"));
    assert!(errors.iter().any(|error| error.path == "output.extra"));
    assert!(errors
        .iter()
        .any(|error| error.message.contains("optional fields must be omitted")));
}

#[test]
fn scalar_types_and_array_internals() {
    let fields = fields(&[
        ("count", spec(FieldType::Integer, true)),
        ("ratio", spec(FieldType::Number, true)),
        ("enabled", spec(FieldType::Boolean, true)),
        ("items", spec(FieldType::Array, true)),
        ("payload", spec(FieldType::Object, true)),
    ]);
    let errors = validate_value_set(
        &fields,
        &json!({
            "count": 1.5,
            "ratio": 1.5,
            "enabled": "yes",
            "items": [1, {"nested": true}],
            "payload": [1],
        }),
        "output",
    );
    assert_eq!(errors.len(), 3);
    assert!(errors.iter().any(|error| error.path == "output.count"));
    assert!(errors.iter().any(|error| error.path == "output.enabled"));
    assert!(errors.iter().any(|error| error.path == "output.payload"));

    let errors = validate_value_set(
        &fields,
        &json!({"count": 2, "ratio": 2, "enabled": true, "items": [], "payload": {}}),
        "output",
    );
    assert!(errors.is_empty(), "{errors:?}");
}

#[test]
fn enum_membership_for_scalars_and_arrays() {
    let mut mode = spec(FieldType::String, true);
    mode.enum_values = Some(vec![json!("fast"), json!("slow")]);
    let mut tags = spec(FieldType::Array, false);
    tags.enum_values = Some(vec![json!("a"), json!("b")]);
    let fields = fields(&[("mode", mode), ("tags", tags)]);

    let errors = validate_value_set(
        &fields,
        &json!({"mode": "other", "tags": ["a", "c"]}),
        "input",
    );
    assert_eq!(errors.len(), 2);
    assert!(errors.iter().any(|error| error.path == "input.mode"));
    assert!(errors.iter().any(|error| error.path == "input.tags[1]"));

    let errors = validate_value_set(
        &fields,
        &json!({"mode": "fast", "tags": ["a", "b"]}),
        "input",
    );
    assert!(errors.is_empty());
}

#[test]
fn field_names_and_field_count_are_limited() {
    let mut bad_name = spec(FieldType::String, false);
    bad_name.description = Some("bad".to_string());
    let fields = fields(&[
        ("bad name", bad_name),
        ("ok_name-1", spec(FieldType::String, false)),
    ]);
    let errors = validate_field_set(&fields, "output.fields");
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].path, "output.fields.bad name");

    let mut many = BTreeMap::new();
    for index in 0..101 {
        many.insert(format!("field_{index}"), spec(FieldType::String, false));
    }
    let errors = validate_field_set(&many, "input.fields");
    assert!(errors
        .iter()
        .any(|error| error.message.contains("at most 100 fields")));
}

#[test]
fn enum_declaration_rejects_null_and_wrong_types() {
    let mut integer = spec(FieldType::Integer, false);
    integer.enum_values = Some(vec![json!(1), json!("two"), json!(null)]);
    let fields = fields(&[("count", integer)]);
    let errors = validate_field_set(&fields, "input.fields");
    assert_eq!(errors.len(), 2);
    assert!(errors
        .iter()
        .any(|error| error.path == "input.fields.count.enum[1]"));
    assert!(errors
        .iter()
        .any(|error| error.path == "input.fields.count.enum[2]"));
}

#[test]
fn non_object_values_are_rejected() {
    let fields = fields(&[("name", spec(FieldType::String, true))]);
    let errors = validate_value_set(&fields, &Value::Null, "input");
    assert_eq!(errors.len(), 1);
    assert!(errors[0].message.contains("expected an object"));
}
