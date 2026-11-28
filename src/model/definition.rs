//! YAML workflow definitions: parsing, semantic validation, canonicalization,
//! and SHA-256 content hashing.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::error::{AppError, Result, ValidationError, ValidationReport};
use crate::model::field::{validate_field_set, FieldSet};

pub const MAX_NODES: usize = 1000;
pub const MAX_TITLE_LEN: usize = 200;
pub const MAX_DESCRIPTION_LEN: usize = 2000;
pub const MAX_INSTRUCTIONS_LEN: usize = 200_000;
pub const MAX_WORKFLOW_NAME_LEN: usize = 64;
pub const MAX_NODE_ID_LEN: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeType {
    Agent,
    Noop,
    Join,
    Delay,
}

impl NodeType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Agent => "agent",
            Self::Noop => "noop",
            Self::Join => "join",
            Self::Delay => "delay",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "agent" => Some(Self::Agent),
            "noop" => Some(Self::Noop),
            "join" => Some(Self::Join),
            "delay" => Some(Self::Delay),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum JoinMode {
    #[default]
    All,
    Any,
}

impl JoinMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Any => "any",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "all" => Some(Self::All),
            "any" => Some(Self::Any),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FailurePolicy {
    #[default]
    FailRun,
    Continue,
}

impl FailurePolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FailRun => "fail_run",
            Self::Continue => "continue",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "fail_run" => Some(Self::FailRun),
            "continue" => Some(Self::Continue),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    #[serde(default)]
    pub join: JoinMode,
    #[serde(default)]
    pub on_failure: FailurePolicy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeDefinition {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: NodeType,
    pub title: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub needs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub join: Option<JoinMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_failure: Option<FailurePolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<FieldSet>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowDefinition {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub policy: Policy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<FieldSet>,
    pub nodes: Vec<NodeDefinition>,
}

impl WorkflowDefinition {
    pub fn node(&self, id: &str) -> Option<&NodeDefinition> {
        self.nodes.iter().find(|node| node.id == id)
    }

    pub fn effective_join(&self, node: &NodeDefinition) -> JoinMode {
        node.join.unwrap_or(self.policy.join)
    }

    pub fn effective_on_failure(&self, node: &NodeDefinition) -> FailurePolicy {
        node.on_failure.unwrap_or(self.policy.on_failure)
    }
}

/// Parse YAML, then run semantic validation. YAML parse failures keep the
/// line/column supplied by `serde_norway`.
pub fn parse_definition(yaml: &str) -> Result<WorkflowDefinition> {
    let definition: WorkflowDefinition = serde_norway::from_str(yaml).map_err(|error| {
        let location = error.location();
        AppError::Yaml {
            message: error.to_string(),
            line: location.as_ref().map(|location| location.line()),
            column: location.as_ref().map(|location| location.column()),
        }
    })?;

    let errors = validate_definition(&definition);
    if !errors.is_empty() {
        return Err(AppError::Validation(ValidationReport::new(errors)));
    }
    Ok(definition)
}

/// Semantic validation. Errors are collected (not short-circuited) and the
/// order is deterministic.
pub fn validate_definition(definition: &WorkflowDefinition) -> Vec<ValidationError> {
    let mut errors = Vec::new();

    if !is_valid_workflow_name(&definition.name) {
        errors.push(ValidationError::new(
            "name",
            "workflow name must match [a-z0-9][a-z0-9_-]{0,63}",
        ));
    }

    if let Some(description) = &definition.description {
        if description.chars().count() > MAX_DESCRIPTION_LEN {
            errors.push(ValidationError::new(
                "description",
                format!("description must be at most {MAX_DESCRIPTION_LEN} characters"),
            ));
        }
    }

    if let Some(input) = &definition.input {
        errors.extend(validate_field_set(&input.fields, "input.fields"));
    }

    if definition.nodes.is_empty() {
        errors.push(ValidationError::new(
            "nodes",
            "a workflow must contain at least one node",
        ));
    }
    if definition.nodes.len() > MAX_NODES {
        errors.push(ValidationError::new(
            "nodes",
            format!(
                "a workflow must contain at most {MAX_NODES} nodes, got {}",
                definition.nodes.len()
            ),
        ));
    }

    let mut ids: HashMap<&str, usize> = HashMap::new();
    let mut duplicate_ids = HashSet::new();
    for (index, node) in definition.nodes.iter().enumerate() {
        if ids.insert(&node.id, index).is_some() {
            duplicate_ids.insert(node.id.as_str());
            errors.push(ValidationError::new(
                format!("nodes[{index}].id"),
                format!("duplicate node id `{}`", node.id),
            ));
        }
    }

    let mut has_dependency_errors = false;
    for (index, node) in definition.nodes.iter().enumerate() {
        let node_path = format!("nodes[{index}]");

        if !is_valid_node_id(&node.id) {
            errors.push(ValidationError::new(
                format!("{node_path}.id"),
                "node id must match [A-Za-z0-9][A-Za-z0-9_-]{0,63}",
            ));
        }

        if node.title.trim().is_empty() {
            errors.push(ValidationError::new(
                format!("{node_path}.title"),
                "title must not be empty",
            ));
        }
        if node.title.chars().count() > MAX_TITLE_LEN {
            errors.push(ValidationError::new(
                format!("{node_path}.title"),
                format!("title must be at most {MAX_TITLE_LEN} characters"),
            ));
        }

        let mut seen_needs = HashSet::new();
        for (need_index, need) in node.needs.iter().enumerate() {
            let need_path = format!("{node_path}.needs[{need_index}]");
            if need == &node.id {
                errors.push(ValidationError::new(
                    &need_path,
                    "node cannot depend on itself",
                ));
                has_dependency_errors = true;
            } else if !ids.contains_key(need.as_str()) {
                errors.push(ValidationError::new(
                    &need_path,
                    format!("unknown node `{need}`"),
                ));
                has_dependency_errors = true;
            }
            if !seen_needs.insert(need.as_str()) {
                errors.push(ValidationError::new(
                    &need_path,
                    format!("duplicate dependency `{need}`"),
                ));
                has_dependency_errors = true;
            }
        }

        if node.node_type == NodeType::Join && node.needs.len() < 2 {
            errors.push(ValidationError::new(
                format!("{node_path}.needs"),
                "join nodes require at least 2 dependencies",
            ));
        }

        validate_node_shape(node, &node_path, &mut errors);
    }

    if !has_dependency_errors && duplicate_ids.is_empty() {
        if let Some((path, cycle)) = find_cycle(definition) {
            errors.push(ValidationError::new(
                path,
                format!("cycle detected: {}", cycle.join(" -> ")),
            ));
        }
    }

    errors
}

fn validate_node_shape(node: &NodeDefinition, path: &str, errors: &mut Vec<ValidationError>) {
    match node.node_type {
        NodeType::Agent => {
            if node.duration.is_some() {
                errors.push(ValidationError::new(
                    format!("{path}.duration"),
                    "agent nodes cannot declare a duration",
                ));
            }
            match &node.instructions {
                Some(instructions) if !instructions.trim().is_empty() => {
                    if instructions.chars().count() > MAX_INSTRUCTIONS_LEN {
                        errors.push(ValidationError::new(
                            format!("{path}.instructions"),
                            format!(
                                "instructions must be at most {MAX_INSTRUCTIONS_LEN} characters"
                            ),
                        ));
                    }
                }
                _ => errors.push(ValidationError::new(
                    format!("{path}.instructions"),
                    "agent nodes require non-empty instructions",
                )),
            }
            if let Some(output) = &node.output {
                errors.extend(validate_field_set(
                    &output.fields,
                    &format!("{path}.output.fields"),
                ));
            }
        }
        NodeType::Noop | NodeType::Join => {
            reject_foreign_fields(node, path, errors, false);
        }
        NodeType::Delay => {
            reject_foreign_fields(node, path, errors, true);
            match &node.duration {
                Some(duration) => match parse_duration_ms(duration) {
                    Ok(_) => {}
                    Err(message) => {
                        errors.push(ValidationError::new(format!("{path}.duration"), message))
                    }
                },
                None => errors.push(ValidationError::new(
                    format!("{path}.duration"),
                    "delay nodes require a duration",
                )),
            }
        }
    }
}

fn reject_foreign_fields(
    node: &NodeDefinition,
    path: &str,
    errors: &mut Vec<ValidationError>,
    duration_allowed: bool,
) {
    if node.instructions.is_some() {
        errors.push(ValidationError::new(
            format!("{path}.instructions"),
            "instructions are only allowed on agent nodes",
        ));
    }
    if node.output.is_some() {
        errors.push(ValidationError::new(
            format!("{path}.output"),
            "output is only allowed on agent nodes",
        ));
    }
    if node.duration.is_some() && !duration_allowed {
        errors.push(ValidationError::new(
            format!("{path}.duration"),
            "duration is only allowed on delay nodes",
        ));
    }
    if node.on_failure.is_some() {
        errors.push(ValidationError::new(
            format!("{path}.on_failure"),
            "on_failure is only allowed on agent nodes",
        ));
    }
}

fn is_valid_workflow_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_WORKFLOW_NAME_LEN {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes[1..].iter().all(|byte| {
        byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'_' || *byte == b'-'
    })
}

fn is_valid_node_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_NODE_ID_LEN {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_' || *byte == b'-')
}

/// Parse a duration such as `500ms`, `30m`, `2h`, or `1d` into milliseconds.
pub fn parse_duration_ms(raw: &str) -> std::result::Result<i64, String> {
    let (number, multiplier) = if let Some(number) = raw.strip_suffix("ms") {
        (number, 1_i64)
    } else if let Some(number) = raw.strip_suffix('s') {
        (number, 1_000_i64)
    } else if let Some(number) = raw.strip_suffix('m') {
        (number, 60_000_i64)
    } else if let Some(number) = raw.strip_suffix('h') {
        (number, 3_600_000_i64)
    } else if let Some(number) = raw.strip_suffix('d') {
        (number, 86_400_000_i64)
    } else {
        return Err(format!(
            "invalid duration `{raw}`: expected an integer followed by ms, s, m, h, or d"
        ));
    };

    if number.is_empty() || !number.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(format!(
            "invalid duration `{raw}`: the numeric part must be a positive integer"
        ));
    }

    let value = number
        .parse::<u64>()
        .map_err(|_| format!("invalid duration `{raw}`: numeric part is too large"))?;
    if value == 0 {
        return Err(format!(
            "invalid duration `{raw}`: duration must be greater than zero"
        ));
    }

    let millis = value
        .checked_mul(multiplier as u64)
        .ok_or_else(|| format!("invalid duration `{raw}`: duration overflows milliseconds"))?;
    i64::try_from(millis).map_err(|_| {
        format!("invalid duration `{raw}`: duration overflows a signed 64-bit millisecond value")
    })
}

/// Find a cycle and return a concrete path plus the node chain.
fn find_cycle(definition: &WorkflowDefinition) -> Option<(String, Vec<String>)> {
    let index_by_id: HashMap<&str, usize> = definition
        .nodes
        .iter()
        .enumerate()
        .map(|(index, node)| (node.id.as_str(), index))
        .collect();

    let mut state = vec![0_u8; definition.nodes.len()];
    let mut stack: Vec<usize> = Vec::new();

    fn visit(
        node_index: usize,
        definition: &WorkflowDefinition,
        index_by_id: &HashMap<&str, usize>,
        state: &mut [u8],
        stack: &mut Vec<usize>,
    ) -> Option<(String, Vec<String>)> {
        state[node_index] = 1;
        stack.push(node_index);

        let node = &definition.nodes[node_index];
        for (need_index, need) in node.needs.iter().enumerate() {
            let Some(&target) = index_by_id.get(need.as_str()) else {
                continue;
            };
            if target == node_index {
                continue;
            }
            match state[target] {
                0 => {
                    if let Some(found) = visit(target, definition, index_by_id, state, stack) {
                        return Some(found);
                    }
                }
                1 => {
                    let start = stack.iter().position(|index| *index == target)?;
                    let mut chain: Vec<String> = stack[start..]
                        .iter()
                        .map(|index| definition.nodes[*index].id.clone())
                        .collect();
                    chain.push(definition.nodes[target].id.clone());
                    let path = format!("nodes[{node_index}].needs[{need_index}]");
                    return Some((path, chain));
                }
                _ => {}
            }
        }

        stack.pop();
        state[node_index] = 2;
        None
    }

    for index in 0..definition.nodes.len() {
        if state[index] == 0 {
            if let Some(found) = visit(index, definition, &index_by_id, &mut state, &mut stack) {
                return Some(found);
            }
        }
    }
    None
}

#[derive(Serialize)]
struct CanonicalDefinition<'a> {
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<&'a str>,
    policy: CanonicalPolicy,
    #[serde(skip_serializing_if = "Option::is_none")]
    input: Option<CanonicalFieldSet<'a>>,
    nodes: Vec<CanonicalNode<'a>>,
}

#[derive(Serialize)]
struct CanonicalPolicy {
    join: JoinMode,
    on_failure: FailurePolicy,
}

#[derive(Serialize)]
struct CanonicalFieldSet<'a> {
    fields: BTreeMap<&'a str, CanonicalFieldSpec<'a>>,
}

#[derive(Serialize)]
struct CanonicalFieldSpec<'a> {
    #[serde(rename = "type")]
    field_type: crate::model::field::FieldType,
    required: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<&'a str>,
    #[serde(rename = "enum", skip_serializing_if = "Option::is_none")]
    enum_values: Option<Vec<CanonicalValue<'a>>>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum CanonicalValue<'a> {
    Value(&'a Value),
}

#[derive(Serialize)]
struct CanonicalNode<'a> {
    id: &'a str,
    #[serde(rename = "type")]
    node_type: NodeType,
    title: &'a str,
    needs: Vec<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    join: Option<JoinMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    on_failure: Option<FailurePolicy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    instructions: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output: Option<CanonicalFieldSet<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<&'a str>,
}

fn canonical_field_set(set: &FieldSet) -> CanonicalFieldSet<'_> {
    let fields = set
        .fields
        .iter()
        .map(|(name, spec)| {
            let mut enum_values: Option<Vec<CanonicalValue<'_>>> = spec
                .enum_values
                .as_ref()
                .map(|values| values.iter().map(CanonicalValue::Value).collect());
            if let Some(values) = &mut enum_values {
                values.sort_by_key(|value| match value {
                    CanonicalValue::Value(value) => value.to_string(),
                });
            }
            (
                name.as_str(),
                CanonicalFieldSpec {
                    field_type: spec.field_type,
                    required: spec.required,
                    description: spec.description.as_deref(),
                    enum_values,
                },
            )
        })
        .collect();
    CanonicalFieldSet { fields }
}

/// Produce the canonical JSON used for hashing: fixed field order, fields
/// sorted via `BTreeMap`, nodes sorted by id, and needs sorted.
pub fn canonical_json(definition: &WorkflowDefinition) -> Result<String> {
    let mut nodes: Vec<CanonicalNode<'_>> = definition
        .nodes
        .iter()
        .map(|node| {
            let mut needs: Vec<&str> = node.needs.iter().map(String::as_str).collect();
            needs.sort_unstable();
            CanonicalNode {
                id: node.id.as_str(),
                node_type: node.node_type,
                title: node.title.as_str(),
                needs,
                join: node.join,
                on_failure: node.on_failure,
                instructions: node.instructions.as_deref(),
                output: node.output.as_ref().map(canonical_field_set),
                duration: node.duration.as_deref(),
            }
        })
        .collect();
    nodes.sort_by(|left, right| left.id.cmp(right.id));

    let canonical = CanonicalDefinition {
        name: definition.name.as_str(),
        description: definition.description.as_deref(),
        policy: CanonicalPolicy {
            join: definition.policy.join,
            on_failure: definition.policy.on_failure,
        },
        input: definition.input.as_ref().map(canonical_field_set),
        nodes,
    };

    serde_json::to_string(&canonical)
        .map_err(|error| AppError::internal(format!("failed to canonicalize definition: {error}")))
}

/// Lower-case hex SHA-256 of the canonical JSON.
pub fn content_hash(definition: &WorkflowDefinition) -> Result<String> {
    let canonical = canonical_json(definition)?;
    let digest = Sha256::digest(canonical.as_bytes());
    Ok(hex::encode(digest))
}

/// Serialize the parsed definition for `workflow_versions.definition_json`.
pub fn definition_to_json(definition: &WorkflowDefinition) -> Result<String> {
    serde_json::to_string(definition).map_err(|error| {
        AppError::internal(format!("failed to serialize workflow definition: {error}"))
    })
}

/// Read `workflow_versions.definition_json`.
pub fn definition_from_json(json: &str) -> Result<WorkflowDefinition> {
    serde_json::from_str(json).map_err(|error| {
        AppError::internal(format!(
            "stored workflow definition is not valid JSON: {error}"
        ))
    })
}

#[cfg(test)]
#[path = "definition_test.rs"]
mod tests;
