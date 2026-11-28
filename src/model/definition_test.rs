use crate::error::{AppError, ValidationError};
use crate::model::definition::{
    content_hash, parse_definition, parse_duration_ms, validate_definition, FailurePolicy,
    JoinMode, NodeType,
};

const VALID: &str = r#"
name: review-pr
description: Review a pull request
policy:
  join: all
  on_failure: fail_run
input:
  fields:
    repo:
      type: string
      required: true
    pr:
      type: integer
nodes:
  - id: start
    type: noop
    title: Start
  - id: review-api
    type: agent
    title: Review API
    instructions: |
      Inspect the API diff.
    needs: [start]
    output:
      fields:
        risk:
          type: string
          required: true
          enum: [low, medium, high]
  - id: review-ui
    type: agent
    title: Review UI
    instructions: Inspect the UI diff.
    needs: [start]
  - id: merge
    type: join
    title: Both reviews
    needs: [review-api, review-ui]
  - id: cooldown
    type: delay
    title: Wait
    duration: 10m
    needs: [merge]
"#;

fn validation_errors(yaml: &str) -> Vec<ValidationError> {
    match parse_definition(yaml) {
        Err(AppError::Validation(report)) => report.errors,
        Err(other) => panic!("expected validation error, got {other}"),
        Ok(_) => panic!("expected validation error, got a valid definition"),
    }
}

fn assert_error(errors: &[ValidationError], path: &str, needle: &str) {
    assert!(
        errors
            .iter()
            .any(|error| error.path == path && error.message.contains(needle)),
        "missing error at {path} containing {needle:?}; got {errors:?}"
    );
}

#[test]
fn valid_definition_parses() {
    let definition = parse_definition(VALID).expect("valid definition");
    assert_eq!(definition.name, "review-pr");
    assert_eq!(definition.nodes.len(), 5);
    assert_eq!(definition.policy.join, JoinMode::All);
    assert_eq!(definition.policy.on_failure, FailurePolicy::FailRun);
    assert_eq!(definition.nodes[0].node_type, NodeType::Noop);
    assert_eq!(definition.nodes[3].node_type, NodeType::Join);
    assert_eq!(definition.nodes[4].node_type, NodeType::Delay);
    assert_eq!(
        definition.effective_join(&definition.nodes[1]),
        JoinMode::All
    );
    assert_eq!(
        definition.effective_on_failure(&definition.nodes[1]),
        FailurePolicy::FailRun
    );
}

#[test]
fn unknown_fields_are_rejected() {
    let yaml = r#"
name: unknown
version: 1
nodes:
  - id: start
    type: noop
    title: Start
"#;
    match parse_definition(yaml) {
        Err(AppError::Yaml { line, .. }) => assert!(line.is_some()),
        other => panic!("expected YAML parse error, got {other:?}"),
    }

    let yaml = r#"
name: unknown
nodes:
  - id: start
    type: noop
    title: Start
    retry: 3
"#;
    assert!(matches!(parse_definition(yaml), Err(AppError::Yaml { .. })));
}

#[test]
fn yaml_syntax_error_keeps_location() {
    match parse_definition("name: [unclosed\n") {
        Err(AppError::Yaml { line, column, .. }) => {
            assert!(line.is_some());
            assert!(column.is_some());
        }
        other => panic!("expected YAML parse error, got {other:?}"),
    }
}

#[test]
fn node_shape_rules_report_paths() {
    let yaml = r#"
name: broken
nodes:
  - id: a
    type: join
    title: Join one
    needs: [b]
  - id: b
    type: agent
    title: B
    needs: [missing, b]
    duration: 1s
  - id: c
    type: delay
    title: C
  - id: d
    type: noop
    title: D
    on_failure: continue
"#;
    let errors = validation_errors(yaml);
    assert_error(&errors, "nodes[0].needs", "at least 2");
    assert_error(&errors, "nodes[1].instructions", "instructions");
    assert_error(&errors, "nodes[1].duration", "agent nodes");
    assert_error(&errors, "nodes[1].needs[0]", "unknown node");
    assert_error(&errors, "nodes[1].needs[1]", "cannot depend on itself");
    assert_error(&errors, "nodes[2].duration", "require a duration");
    assert_error(&errors, "nodes[3].on_failure", "only allowed on agent");
}

#[test]
fn duplicate_ids_and_duplicate_needs_are_rejected() {
    let yaml = r#"
name: duplicate
nodes:
  - id: a
    type: noop
    title: A
  - id: a
    type: noop
    title: A again
"#;
    assert_error(&validation_errors(yaml), "nodes[1].id", "duplicate node id");

    let yaml = r#"
name: duplicate-needs
nodes:
  - id: a
    type: noop
    title: A
  - id: b
    type: noop
    title: B
    needs: [a, a]
"#;
    assert_error(
        &validation_errors(yaml),
        "nodes[1].needs[1]",
        "duplicate dependency",
    );
}

#[test]
fn cycles_report_a_concrete_path() {
    let yaml = r#"
name: cycle
nodes:
  - id: a
    type: noop
    title: A
    needs: [c]
  - id: b
    type: noop
    title: B
    needs: [a]
  - id: c
    type: noop
    title: C
    needs: [b]
"#;
    let errors = validation_errors(yaml);
    let cycle = errors
        .iter()
        .find(|error| error.message.contains("cycle detected"))
        .expect("cycle error");
    assert_eq!(cycle.path, "nodes[1].needs[0]");
    assert!(cycle.message.contains("a -> c -> b -> a"), "{cycle:?}");
}

#[test]
fn names_and_node_ids_are_validated() {
    let yaml = r#"
name: Not-Valid
nodes:
  - id: -bad
    type: noop
    title: Bad
"#;
    let errors = validation_errors(yaml);
    assert_error(&errors, "name", "workflow name");
    assert_error(&errors, "nodes[0].id", "node id");

    let yaml = r#"
name: empty-nodes
nodes: []
"#;
    assert_error(&validation_errors(yaml), "nodes", "at least one node");
}

#[test]
fn duration_parser_accepts_units_and_rejects_invalid_values() {
    assert_eq!(parse_duration_ms("500ms"), Ok(500));
    assert_eq!(parse_duration_ms("1s"), Ok(1_000));
    assert_eq!(parse_duration_ms("30m"), Ok(1_800_000));
    assert_eq!(parse_duration_ms("2h"), Ok(7_200_000));
    assert_eq!(parse_duration_ms("1d"), Ok(86_400_000));

    for invalid in ["", "0s", "0ms", "1.5s", "5", "5M", "-1s", " 1s", "1 s"] {
        assert!(
            parse_duration_ms(invalid).is_err(),
            "expected {invalid:?} to be rejected"
        );
    }
    assert!(parse_duration_ms("9223372036854775807d").is_err());
    assert!(parse_duration_ms("999999999999999999999999ms").is_err());
}

#[test]
fn delay_duration_errors_are_structured() {
    let yaml = r#"
name: delay
nodes:
  - id: wait
    type: delay
    title: Wait
    duration: 0s
"#;
    assert_error(
        &validation_errors(yaml),
        "nodes[0].duration",
        "greater than zero",
    );
}

#[test]
fn field_enum_declarations_are_validated() {
    let yaml = r#"
name: fields
input:
  fields:
    mode:
      type: string
      enum: [fast, fast]
    count:
      type: integer
      enum: [1, two]
    payload:
      type: object
      enum: [x]
nodes:
  - id: start
    type: noop
    title: Start
"#;
    let errors = validation_errors(yaml);
    assert_error(&errors, "input.fields.mode.enum[1]", "duplicate enum value");
    assert_error(&errors, "input.fields.count.enum[1]", "must be integer");
    assert_error(
        &errors,
        "input.fields.payload.enum",
        "not allowed for object fields",
    );
}

#[test]
fn canonical_hash_ignores_node_and_needs_order() {
    let first = r#"
name: canonical
policy:
  join: any
  on_failure: fail_run
nodes:
  - id: b
    type: noop
    title: B
    needs: [a]
  - id: a
    type: noop
    title: A
  - id: c
    type: join
    title: C
    needs: [a, b]
"#;
    let second = r#"
name: canonical
nodes:
  - id: a
    type: noop
    title: A
  - id: c
    type: join
    title: C
    needs: [b, a]
  - id: b
    type: noop
    title: B
    needs: [a]
policy:
  on_failure: fail_run
  join: any
"#;
    let first = parse_definition(first).expect("first definition");
    let second = parse_definition(second).expect("second definition");
    let first_hash = content_hash(&first).unwrap();
    assert_eq!(first_hash.len(), 64);
    assert!(first_hash
        .chars()
        .all(|character| character.is_ascii_hexdigit()));
    assert_eq!(first_hash, content_hash(&second).unwrap());

    let changed = r#"
name: canonical
nodes:
  - id: a
    type: noop
    title: A changed
  - id: c
    type: join
    title: C
    needs: [a, b]
  - id: b
    type: noop
    title: B
"#;
    let changed = parse_definition(changed).expect("changed definition");
    assert_ne!(first_hash, content_hash(&changed).unwrap());
}

#[test]
fn canonical_hash_normalizes_implicit_policy_defaults() {
    let implicit = r#"
name: defaults
nodes:
  - id: start
    type: noop
    title: Start
"#;
    let explicit = r#"
name: defaults
policy:
  join: all
  on_failure: fail_run
nodes:
  - id: start
    type: noop
    title: Start
"#;
    let implicit = parse_definition(implicit).expect("implicit");
    let explicit = parse_definition(explicit).expect("explicit");
    assert_eq!(
        content_hash(&implicit).unwrap(),
        content_hash(&explicit).unwrap()
    );
}

#[test]
fn validate_definition_can_be_called_directly() {
    let definition = parse_definition(VALID).expect("valid");
    assert!(validate_definition(&definition).is_empty());
}

#[test]
fn node_and_field_count_limits_are_enforced() {
    let mut yaml = String::from("name: limits\nnodes:\n");
    for index in 0..1000 {
        yaml.push_str(&format!(
            "  - id: n{index}\n    type: noop\n    title: N{index}\n"
        ));
    }
    assert!(parse_definition(&yaml).is_ok());
    yaml.push_str("  - id: extra\n    type: noop\n    title: Extra\n");
    assert_error(&validation_errors(&yaml), "nodes", "at most 1000");

    let mut fields = String::from("name: fields-limits\ninput:\n  fields:\n");
    for index in 0..100 {
        fields.push_str(&format!("    f{index}:\n      type: string\n"));
    }
    fields.push_str("nodes:\n  - id: a\n    type: noop\n    title: A\n");
    assert!(parse_definition(&fields).is_ok());
    fields = fields.replace("nodes:", "    f100:\n      type: string\nnodes:");
    assert_error(&validation_errors(&fields), "input.fields", "at most 100");
}

#[test]
fn text_length_limits_are_enforced() {
    let title = |length: usize| {
        format!(
            "name: lengths\nnodes:\n  - id: a\n    type: noop\n    title: {}\n",
            "t".repeat(length)
        )
    };
    assert!(parse_definition(&title(200)).is_ok());
    assert_error(
        &validation_errors(&title(201)),
        "nodes[0].title",
        "at most 200",
    );

    let description = |length: usize| {
        format!(
            "name: lengths\ndescription: {}\nnodes:\n  - id: a\n    type: noop\n    title: A\n",
            "d".repeat(length)
        )
    };
    assert!(parse_definition(&description(2000)).is_ok());
    assert_error(
        &validation_errors(&description(2001)),
        "description",
        "at most 2000",
    );

    let instructions = |length: usize| {
        format!(
            "name: lengths\nnodes:\n  - id: a\n    type: agent\n    title: A\n    instructions: {}\n",
            "i".repeat(length)
        )
    };
    assert!(parse_definition(&instructions(200_000)).is_ok());
    assert_error(
        &validation_errors(&instructions(200_001)),
        "nodes[0].instructions",
        "at most 200000",
    );

    let long_name = format!(
        "name: {}\nnodes:\n  - id: a\n    type: noop\n    title: A\n",
        "a".repeat(65)
    );
    assert_error(&validation_errors(&long_name), "name", "workflow name");

    let long_id = format!(
        "name: lengths\nnodes:\n  - id: {}\n    type: noop\n    title: A\n",
        "a".repeat(65)
    );
    assert_error(&validation_errors(&long_id), "nodes[0].id", "node id");
}
