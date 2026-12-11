/**
 * YAML workflow definitions: parsing, semantic validation, canonicalization,
 * and SHA-256 content hashing.
 *
 * This mirrors `src/model/definition.rs`. The canonical JSON must stay byte
 * compatible with the Rust implementation so an existing workflow version is
 * recognized by hash after the TypeScript daemon takes over.
 */

import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';

import { AppError, YamlError, type ValidationDetail } from '../errors.ts';
import {
  isPlainObject,
  validateFieldSet,
  type FieldMap,
  type FieldSpec,
  type FieldType,
  FIELD_TYPES,
} from './field.ts';

export const MAX_NODES = 1000;
export const MAX_TITLE_LEN = 200;
export const MAX_DESCRIPTION_LEN = 2000;
export const MAX_INSTRUCTIONS_LEN = 200_000;
export const MAX_WORKFLOW_NAME_LEN = 64;
export const MAX_NODE_ID_LEN = 64;
export const MAX_LOOP_ITERATIONS = 100;
export const MAX_EXPANDED_NODES = 5000;

export interface FieldSet {
  fields: FieldMap;
}

export type NodeType = 'agent' | 'noop' | 'join' | 'delay' | 'loop';
export type AgentMode = 'single' | 'board' | 'subagent';
export type JoinMode = 'all' | 'any';
export type FailurePolicy = 'fail_run' | 'continue';

export interface Policy {
  join: JoinMode;
  on_failure: FailurePolicy;
}

export interface NodeDefinition {
  id: string;
  type: NodeType;
  title: string;
  needs: string[];
  join?: JoinMode;
  on_failure?: FailurePolicy;
  instructions?: string;
  output?: FieldSet;
  duration?: string;
  /** Loop body, only for `type: loop`. */
  body?: NodeDefinition[];
  /** Fixed iteration count, only for `type: loop`. */
  iterations?: number;
  /** Agent execution mode, only for `type: agent`. */
  mode?: AgentMode;
}

export interface WorkflowDefinition {
  name: string;
  description?: string;
  policy: Policy;
  input?: FieldSet;
  nodes: NodeDefinition[];
}

export function findNode(definition: WorkflowDefinition, id: string): NodeDefinition | undefined {
  return definition.nodes.find((node) => node.id === id);
}

export function isNodeType(value: unknown): value is NodeType {
  return value === 'agent' || value === 'noop' || value === 'join' || value === 'delay' || value === 'loop';
}

export function isAgentMode(value: unknown): value is AgentMode {
  return value === 'single' || value === 'board' || value === 'subagent';
}

export function isJoinMode(value: unknown): value is JoinMode {
  return value === 'all' || value === 'any';
}

export function isFailurePolicy(value: unknown): value is FailurePolicy {
  return value === 'fail_run' || value === 'continue';
}

/** Parse YAML and run semantic validation. */
export function parseDefinition(yaml: string): WorkflowDefinition {
  const document = parseDocument(yaml, { strict: true, prettyErrors: true });
  if (document.errors.length > 0) {
    const error = document.errors[0]!;
    const position = error.linePos?.[0];
    throw new YamlError(error.message, position?.line ?? null, position?.col ?? null);
  }
  const value = document.toJS();
  return parseDefinitionValue(value);
}

/** Parse an already-decoded YAML/JSON value. */
export function parseDefinitionValue(value: unknown): WorkflowDefinition {
  const errors: ValidationDetail[] = [];
  const definition = readDefinition(value, '$', errors);
  if (errors.length > 0) throw AppError.validation(errors);
  if (definition === null) throw AppError.validation([{ path: '$', message: 'expected a workflow object' }]);

  const semantic = validateDefinition(definition);
  if (semantic.length > 0) throw AppError.validation(semantic);
  return definition;
}

function readDefinition(value: unknown, path: string, errors: ValidationDetail[]): WorkflowDefinition | null {
  if (!isPlainObject(value)) {
    errors.push({ path, message: `expected an object, found ${typeof value}` });
    return null;
  }
  rejectUnknown(value, ['name', 'description', 'policy', 'input', 'nodes'], path, errors);

  const name = readString(value.name, `${path}.name`, errors) ?? '';
  const description = value.description === undefined
    ? undefined
    : readString(value.description, `${path}.description`, errors);
  const policy = readPolicy(value.policy, `${path}.policy`, errors);
  const input = value.input === undefined ? undefined : readFieldSet(value.input, `${path}.input`, errors);
  const nodes = readNodes(value.nodes, `${path}.nodes`, errors);

  if (nodes === null) return null;
  return {
    name,
    ...(description === undefined ? {} : { description }),
    policy,
    ...(input === undefined ? {} : { input }),
    nodes,
  };
}

function readPolicy(value: unknown, path: string, errors: ValidationDetail[]): Policy {
  if (value === undefined) return { join: 'all', on_failure: 'fail_run' };
  if (!isPlainObject(value)) {
    errors.push({ path, message: 'expected an object' });
    return { join: 'all', on_failure: 'fail_run' };
  }
  rejectUnknown(value, ['join', 'on_failure'], path, errors);
  const join = value.join === undefined
    ? 'all'
    : isJoinMode(value.join)
      ? value.join
      : readEnum(value.join, ['all', 'any'], `${path}.join`, errors) ?? 'all';
  const onFailure = value.on_failure === undefined
    ? 'fail_run'
    : isFailurePolicy(value.on_failure)
      ? value.on_failure
      : readEnum(value.on_failure, ['fail_run', 'continue'], `${path}.on_failure`, errors) ?? 'fail_run';
  return { join, on_failure: onFailure };
}

function readNodes(value: unknown, path: string, errors: ValidationDetail[]): NodeDefinition[] | null {
  if (!Array.isArray(value)) {
    errors.push({ path, message: value === undefined ? 'missing field' : 'expected an array' });
    return null;
  }
  return value.map((node, index) => readNode(node, `${path}[${index}]`, errors));
}

function readNode(value: unknown, path: string, errors: ValidationDetail[]): NodeDefinition {
  if (!isPlainObject(value)) {
    errors.push({ path, message: 'expected an object' });
    return { id: '', type: 'noop', title: '', needs: [] };
  }
  rejectUnknown(
    value,
    ['id', 'type', 'title', 'needs', 'join', 'on_failure', 'instructions', 'output', 'duration', 'iterations', 'body', 'mode'],
    path,
    errors,
  );

  const id = readString(value.id, `${path}.id`, errors) ?? '';
  const type = isNodeType(value.type)
    ? value.type
    : readEnum(value.type, ['agent', 'noop', 'join', 'delay', 'loop'], `${path}.type`, errors) ?? 'noop';
  const title = readString(value.title, `${path}.title`, errors) ?? '';
  const needs = readStringArray(value.needs, `${path}.needs`, errors);
  const join = value.join === undefined
    ? undefined
    : isJoinMode(value.join)
      ? value.join
      : readEnum(value.join, ['all', 'any'], `${path}.join`, errors);
  const onFailure = value.on_failure === undefined
    ? undefined
    : isFailurePolicy(value.on_failure)
      ? value.on_failure
      : readEnum(value.on_failure, ['fail_run', 'continue'], `${path}.on_failure`, errors);
  const instructions = value.instructions === undefined
    ? undefined
    : readString(value.instructions, `${path}.instructions`, errors);
  const output = value.output === undefined ? undefined : readFieldSet(value.output, `${path}.output`, errors);
  const duration = value.duration === undefined
    ? undefined
    : readString(value.duration, `${path}.duration`, errors);
  const iterations = value.iterations === undefined
    ? undefined
    : readPositiveInt(value.iterations, `${path}.iterations`, errors);
  const body = value.body === undefined ? undefined : readNodes(value.body, `${path}.body`, errors) ?? undefined;
  const mode = value.mode === undefined
    ? undefined
    : isAgentMode(value.mode)
      ? value.mode
      : readEnum(value.mode, ['single', 'board', 'subagent'], `${path}.mode`, errors);

  return {
    id,
    type,
    title,
    needs,
    ...(join === undefined ? {} : { join }),
    ...(onFailure === undefined ? {} : { on_failure: onFailure }),
    ...(instructions === undefined ? {} : { instructions }),
    ...(output === undefined ? {} : { output }),
    ...(duration === undefined ? {} : { duration }),
    ...(iterations === undefined ? {} : { iterations }),
    ...(body === undefined ? {} : { body }),
    ...(mode === undefined ? {} : { mode }),
  };
}

function readFieldSet(value: unknown, path: string, errors: ValidationDetail[]): FieldSet | undefined {
  if (!isPlainObject(value)) {
    errors.push({ path, message: 'expected an object' });
    return undefined;
  }
  rejectUnknown(value, ['fields'], path, errors);
  if (!isPlainObject(value.fields)) {
    errors.push({
      path: `${path}.fields`,
      message: value.fields === undefined ? 'missing field' : 'expected an object',
    });
    return { fields: {} };
  }

  const fields: FieldMap = {};
  for (const [name, raw] of Object.entries(value.fields)) {
    fields[name] = readFieldSpec(raw, `${path}.fields.${name}`, errors);
  }
  return { fields };
}

function readFieldSpec(value: unknown, path: string, errors: ValidationDetail[]): FieldSpec {
  if (!isPlainObject(value)) {
    errors.push({ path, message: 'expected an object' });
    return { type: 'string', required: true };
  }
  rejectUnknown(value, ['type', 'required', 'description', 'enum'], path, errors);

  const type = FIELD_TYPES.includes(value.type as FieldType)
    ? (value.type as FieldType)
    : readEnum(value.type, FIELD_TYPES, `${path}.type`, errors) ?? 'string';
  const required = value.required === undefined
    ? true
    : typeof value.required === 'boolean'
      ? value.required
      : (errors.push({ path: `${path}.required`, message: 'expected a boolean' }), true);
  const description = value.description === undefined
    ? undefined
    : readString(value.description, `${path}.description`, errors);
  const enumValues = value.enum === undefined
    ? undefined
    : Array.isArray(value.enum)
      ? value.enum
      : (errors.push({ path: `${path}.enum`, message: 'expected an array' }), undefined);

  return {
    type,
    required,
    ...(description === undefined ? {} : { description }),
    ...(enumValues === undefined ? {} : { enum: enumValues }),
  };
}

function readString(value: unknown, path: string, errors: ValidationDetail[]): string | undefined {
  if (typeof value === 'string') return value;
  errors.push({ path, message: 'expected a string' });
  return undefined;
}

function readStringArray(value: unknown, path: string, errors: ValidationDetail[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push({ path, message: 'expected an array of strings' });
    return [];
  }
  return value.map((item, index) => {
    if (typeof item !== 'string') {
      errors.push({ path: `${path}[${index}]`, message: 'expected a string' });
      return '';
    }
    return item;
  });
}

function readPositiveInt(value: unknown, path: string, errors: ValidationDetail[]): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    errors.push({ path, message: 'expected a positive integer' });
    return undefined;
  }
  return value;
}

function readEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
  errors: ValidationDetail[],
): T | undefined {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  errors.push({ path, message: `expected one of ${allowed.join(', ')}` });
  return undefined;
}

function rejectUnknown(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  errors: ValidationDetail[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      errors.push({ path: path === '$' ? key : `${path}.${key}`, message: 'unknown field' });
    }
  }
}

/** Semantic validation. Errors are collected in a deterministic order. */
export function validateDefinition(definition: WorkflowDefinition): ValidationDetail[] {
  const errors: ValidationDetail[] = [];

  if (!isValidWorkflowName(definition.name)) {
    errors.push({ path: 'name', message: 'workflow name must match [a-z0-9][a-z0-9_-]{0,63}' });
  }
  if (definition.description !== undefined && charLength(definition.description) > MAX_DESCRIPTION_LEN) {
    errors.push({
      path: 'description',
      message: `description must be at most ${MAX_DESCRIPTION_LEN} characters`,
    });
  }
  if (definition.input !== undefined) {
    errors.push(...validateFieldSet(definition.input.fields, 'input.fields'));
  }
  if (definition.nodes.length === 0) {
    errors.push({ path: 'nodes', message: 'a workflow must contain at least one node' });
  }
  if (definition.nodes.length > MAX_NODES) {
    errors.push({
      path: 'nodes',
      message: `a workflow must contain at most ${MAX_NODES} nodes, got ${definition.nodes.length}`,
    });
  }

  const ids = new Map<string, number>();
  const duplicateIds = new Set<string>();
  definition.nodes.forEach((node, index) => {
    if (ids.has(node.id)) {
      duplicateIds.add(node.id);
      errors.push({ path: `nodes[${index}].id`, message: `duplicate node id \`${node.id}\`` });
    } else {
      ids.set(node.id, index);
    }
  });

  let hasDependencyErrors = false;
  definition.nodes.forEach((node, index) => {
    const nodePath = `nodes[${index}]`;
    if (!isValidNodeId(node.id)) {
      errors.push({
        path: `${nodePath}.id`,
        message: 'node id must match [A-Za-z0-9][A-Za-z0-9_-]{0,63}',
      });
    }
    if (node.title.trim() === '') {
      errors.push({ path: `${nodePath}.title`, message: 'title must not be empty' });
    }
    if (charLength(node.title) > MAX_TITLE_LEN) {
      errors.push({
        path: `${nodePath}.title`,
        message: `title must be at most ${MAX_TITLE_LEN} characters`,
      });
    }

    const seenNeeds = new Set<string>();
    node.needs.forEach((need, needIndex) => {
      const needPath = `${nodePath}.needs[${needIndex}]`;
      if (need === node.id) {
        errors.push({ path: needPath, message: 'node cannot depend on itself' });
        hasDependencyErrors = true;
      } else if (!ids.has(need)) {
        errors.push({ path: needPath, message: `unknown node \`${need}\`` });
        hasDependencyErrors = true;
      }
      if (seenNeeds.has(need)) {
        errors.push({ path: needPath, message: `duplicate dependency \`${need}\`` });
        hasDependencyErrors = true;
      }
      seenNeeds.add(need);
    });

    if (node.type === 'join' && node.needs.length < 2) {
      errors.push({ path: `${nodePath}.needs`, message: 'join nodes require at least 2 dependencies' });
    }

    validateNodeShape(node, nodePath, errors);
  });

  if (!hasDependencyErrors && duplicateIds.size === 0) {
    const cycle = findCycle(definition);
    if (cycle !== null) {
      errors.push({ path: cycle.path, message: `cycle detected: ${cycle.chain.join(' -> ')}` });
    }
  }

  return errors;
}

function validateNodeShape(node: NodeDefinition, path: string, errors: ValidationDetail[]): void {
  if (node.type === 'loop') {
    validateLoopNode(node, path, errors);
    return;
  }
  if (node.mode !== undefined && node.type !== 'agent') {
    errors.push({ path: `${path}.mode`, message: 'mode is only allowed on agent nodes' });
  }
  if (node.body !== undefined || node.iterations !== undefined) {
    errors.push({ path: `${path}.body`, message: 'body and iterations are only allowed on loop nodes' });
  }
  if (node.type === 'agent') {
    if (node.duration !== undefined) {
      errors.push({ path: `${path}.duration`, message: 'agent nodes cannot declare a duration' });
    }
    if (node.instructions === undefined || node.instructions.trim() === '') {
      errors.push({ path: `${path}.instructions`, message: 'agent nodes require non-empty instructions' });
    } else if (charLength(node.instructions) > MAX_INSTRUCTIONS_LEN) {
      errors.push({
        path: `${path}.instructions`,
        message: `instructions must be at most ${MAX_INSTRUCTIONS_LEN} characters`,
      });
    }
    if (node.output !== undefined) {
      errors.push(...validateFieldSet(node.output.fields, `${path}.output.fields`));
    }
    return;
  }

  if (node.type === 'noop' || node.type === 'join') {
    rejectForeignFields(node, path, errors, false);
    return;
  }

  // delay
  rejectForeignFields(node, path, errors, true);
  if (node.duration === undefined) {
    errors.push({ path: `${path}.duration`, message: 'delay nodes require a duration' });
  } else {
    try {
      parseDurationMs(node.duration);
    } catch (error) {
      errors.push({ path: `${path}.duration`, message: (error as Error).message });
    }
  }
}

function validateLoopNode(node: NodeDefinition, path: string, errors: ValidationDetail[]): void {
  for (const field of ['instructions', 'output', 'duration', 'join', 'on_failure'] as const) {
    if (node[field] !== undefined) {
      errors.push({ path: `${path}.${field}`, message: `${field} is not allowed on loop nodes` });
    }
  }

  if (node.iterations === undefined) {
    errors.push({ path: `${path}.iterations`, message: 'loop nodes require iterations' });
  } else if (!Number.isInteger(node.iterations) || node.iterations < 1 || node.iterations > MAX_LOOP_ITERATIONS) {
    errors.push({
      path: `${path}.iterations`,
      message: `iterations must be an integer between 1 and ${MAX_LOOP_ITERATIONS}`,
    });
  }

  if (node.body === undefined || node.body.length === 0) {
    errors.push({ path: `${path}.body`, message: 'loop nodes require a non-empty body' });
    return;
  }

  const bodyIds = new Set<string>();
  node.body.forEach((bodyNode, index) => {
    const bodyPath = `${path}.body[${index}]`;
    if (bodyNode.type === 'loop') {
      errors.push({ path: `${bodyPath}.type`, message: 'nested loops are not supported' });
      return;
    }
    if (bodyNode.id === node.id) {
      errors.push({ path: `${bodyPath}.id`, message: 'body node id must differ from the loop id' });
    }
    if (bodyIds.has(bodyNode.id)) {
      errors.push({ path: `${bodyPath}.id`, message: `duplicate body node id \`${bodyNode.id}\`` });
    }
    bodyIds.add(bodyNode.id);

    if (!isValidNodeId(bodyNode.id)) {
      errors.push({
        path: `${bodyPath}.id`,
        message: 'node id must match [A-Za-z0-9][A-Za-z0-9_-]{0,63}',
      });
    }
    if (bodyNode.title.trim() === '') {
      errors.push({ path: `${bodyPath}.title`, message: 'title must not be empty' });
    }
    if (charLength(bodyNode.title) > MAX_TITLE_LEN) {
      errors.push({ path: `${bodyPath}.title`, message: `title must be at most ${MAX_TITLE_LEN} characters` });
    }

    const seenNeeds = new Set<string>();
    bodyNode.needs.forEach((need, needIndex) => {
      const needPath = `${bodyPath}.needs[${needIndex}]`;
      if (need === bodyNode.id) {
        errors.push({ path: needPath, message: 'node cannot depend on itself' });
      } else if (!bodyIds.has(need) && !node.body!.some((candidate) => candidate.id === need)) {
        errors.push({
          path: needPath,
          message: 'body node can only depend on nodes in the same loop body',
        });
      }
      if (seenNeeds.has(need)) {
        errors.push({ path: needPath, message: `duplicate dependency \`${need}\`` });
      }
      seenNeeds.add(need);
    });

    if (bodyNode.type === 'join' && bodyNode.needs.length < 2) {
      errors.push({ path: `${bodyPath}.needs`, message: 'join nodes require at least 2 dependencies' });
    }
    validateNodeShape(bodyNode, bodyPath, errors);
  });

  const cycle = findCycleInNodes(node.body, `${path}.body`);
  if (cycle !== null) {
    errors.push({ path: cycle.path, message: `cycle detected: ${cycle.chain.join(' -> ')}` });
  }

  if (node.iterations !== undefined) {
    const expanded = node.iterations * node.body.length + 1;
    if (expanded > MAX_EXPANDED_NODES) {
      errors.push({
        path: `${path}.iterations`,
        message: `loop expands to ${expanded} nodes; the limit is ${MAX_EXPANDED_NODES}`,
      });
    }
  }
}

function rejectForeignFields(
  node: NodeDefinition,
  path: string,
  errors: ValidationDetail[],
  durationAllowed: boolean,
): void {
  if (node.instructions !== undefined) {
    errors.push({ path: `${path}.instructions`, message: 'instructions are only allowed on agent nodes' });
  }
  if (node.output !== undefined) {
    errors.push({ path: `${path}.output`, message: 'output is only allowed on agent nodes' });
  }
  if (node.duration !== undefined && !durationAllowed) {
    errors.push({ path: `${path}.duration`, message: 'duration is only allowed on delay nodes' });
  }
  if (node.on_failure !== undefined) {
    errors.push({ path: `${path}.on_failure`, message: 'on_failure is only allowed on agent nodes' });
  }
}

export function isValidWorkflowName(name: string): boolean {
  if (name.length === 0 || name.length > MAX_WORKFLOW_NAME_LEN) return false;
  return /^[a-z0-9][a-z0-9_-]*$/.test(name);
}

export function isValidNodeId(id: string): boolean {
  if (id.length === 0 || id.length > MAX_NODE_ID_LEN) return false;
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id);
}

/** Parse `500ms`, `30m`, `2h`, `1d` into milliseconds. */
export function parseDurationMs(raw: string): number {
  let number: string;
  let multiplier: number;
  if (raw.endsWith('ms')) {
    number = raw.slice(0, -2);
    multiplier = 1;
  } else if (raw.endsWith('s')) {
    number = raw.slice(0, -1);
    multiplier = 1_000;
  } else if (raw.endsWith('m')) {
    number = raw.slice(0, -1);
    multiplier = 60_000;
  } else if (raw.endsWith('h')) {
    number = raw.slice(0, -1);
    multiplier = 3_600_000;
  } else if (raw.endsWith('d')) {
    number = raw.slice(0, -1);
    multiplier = 86_400_000;
  } else {
    throw new Error(`invalid duration \`${raw}\`: expected an integer followed by ms, s, m, h, or d`);
  }

  if (number === '' || !/^\d+$/.test(number)) {
    throw new Error(`invalid duration \`${raw}\`: the numeric part must be a positive integer`);
  }
  const value = BigInt(number);
  if (value === 0n) {
    throw new Error(`invalid duration \`${raw}\`: duration must be greater than zero`);
  }
  const millis = value * BigInt(multiplier);
  if (millis > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`invalid duration \`${raw}\`: duration overflows milliseconds`);
  }
  return Number(millis);
}

function findCycle(definition: WorkflowDefinition): { path: string; chain: string[] } | null {
  return findCycleInNodes(definition.nodes, 'nodes');
}

function findCycleInNodes(nodes: NodeDefinition[], pathPrefix: string): { path: string; chain: string[] } | null {
  const indexById = new Map<string, number>();
  nodes.forEach((node, index) => indexById.set(node.id, index));
  const state = new Array<number>(nodes.length).fill(0);
  const stack: number[] = [];

  const visit = (nodeIndex: number): { path: string; chain: string[] } | null => {
    state[nodeIndex] = 1;
    stack.push(nodeIndex);
    const node = nodes[nodeIndex]!;
    for (let needIndex = 0; needIndex < node.needs.length; needIndex += 1) {
      const need = node.needs[needIndex]!;
      const target = indexById.get(need);
      if (target === undefined || target === nodeIndex) continue;
      if (state[target] === 0) {
        const found = visit(target);
        if (found !== null) return found;
      } else if (state[target] === 1) {
        const start = stack.indexOf(target);
        if (start < 0) return null;
        const chain = stack.slice(start).map((index) => nodes[index]!.id);
        chain.push(nodes[target]!.id);
        return { path: `${pathPrefix}[${nodeIndex}].needs[${needIndex}]`, chain };
      }
    }
    stack.pop();
    state[nodeIndex] = 2;
    return null;
  };

  for (let index = 0; index < nodes.length; index += 1) {
    if (state[index] === 0) {
      const found = visit(index);
      if (found !== null) return found;
    }
  }
  return null;
}

/** Canonical JSON used for hashing: fixed key order, sorted fields/nodes/needs. */
export function canonicalJson(definition: WorkflowDefinition): string {
  const nodes = definition.nodes
    .map(canonicalNode)
    .sort((left, right) => String(left.id).localeCompare(String(right.id)));

  const canonical = {
    name: definition.name,
    ...(definition.description === undefined ? {} : { description: definition.description }),
    policy: { join: definition.policy.join, on_failure: definition.policy.on_failure },
    ...(definition.input === undefined ? {} : { input: canonicalFieldSet(definition.input) }),
    nodes,
  };
  return JSON.stringify(canonical);
}

function canonicalNode(node: NodeDefinition): Record<string, unknown> {
  if (node.type === 'loop') {
    return {
      id: node.id,
      type: node.type,
      title: node.title,
      needs: [...node.needs].sort(),
      ...(node.iterations === undefined ? {} : { iterations: node.iterations }),
      ...(node.body === undefined
        ? {}
        : { body: node.body.map(canonicalNode).sort((left, right) => String(left.id).localeCompare(String(right.id))) }),
    };
  }
  return {
    id: node.id,
    type: node.type,
    title: node.title,
    needs: [...node.needs].sort(),
    ...(node.join === undefined ? {} : { join: node.join }),
    ...(node.on_failure === undefined ? {} : { on_failure: node.on_failure }),
    ...(node.instructions === undefined ? {} : { instructions: node.instructions }),
    ...(node.output === undefined ? {} : { output: canonicalFieldSet(node.output) }),
    ...(node.duration === undefined ? {} : { duration: node.duration }),
    ...(node.mode === undefined ? {} : { mode: node.mode }),
  };
}

function canonicalFieldSet(set: FieldSet): { fields: Record<string, unknown> } {
  const fields: Record<string, unknown> = {};
  for (const name of Object.keys(set.fields).sort()) {
    const spec = set.fields[name]!;
    fields[name] = {
      type: spec.type,
      required: spec.required,
      ...(spec.description === undefined ? {} : { description: spec.description }),
      ...(spec.enum === undefined
        ? {}
        : {
          enum: [...spec.enum].sort((left, right) => {
            const a = JSON.stringify(left) ?? '';
            const b = JSON.stringify(right) ?? '';
            return a < b ? -1 : a > b ? 1 : 0;
          }),
        }),
    };
  }
  return { fields };
}

export function contentHash(definition: WorkflowDefinition): string {
  return createHash('sha256').update(canonicalJson(definition)).digest('hex');
}

export function definitionToJson(definition: WorkflowDefinition): string {
  return JSON.stringify(definition);
}

export function definitionFromJson(json: string): WorkflowDefinition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw AppError.internal(`stored workflow definition is not valid JSON: ${(error as Error).message}`);
  }
  const errors: ValidationDetail[] = [];
  const definition = readDefinition(parsed, '$', errors);
  if (errors.length > 0 || definition === null) {
    throw AppError.internal(`stored workflow definition is invalid: ${JSON.stringify(errors)}`);
  }
  return definition;
}

export interface LoopContext {
  node_id: string;
  iteration: number;
  iterations: number;
}

/** Expand fixed-count loop nodes into ordinary DAG nodes. */
export function expandDefinition(definition: WorkflowDefinition): WorkflowDefinition {
  const nodes: NodeDefinition[] = [];

  for (const node of definition.nodes) {
    if (node.type !== 'loop') {
      nodes.push(cloneNode(node));
      continue;
    }
    const body = node.body ?? [];
    const iterations = node.iterations ?? 0;
    const sinks = bodySinks(body);
    for (let iteration = 1; iteration <= iterations; iteration += 1) {
      for (const bodyNode of body) {
        const needs = bodyNode.needs.length > 0
          ? bodyNode.needs.map((need) => syntheticNodeId(node.id, iteration, need))
          : iteration === 1
            ? [...node.needs]
            : sinks.map((sink) => syntheticNodeId(node.id, iteration - 1, sink));
        nodes.push({
          ...cloneNode(bodyNode),
          id: syntheticNodeId(node.id, iteration, bodyNode.id),
          needs,
        });
      }
    }
    nodes.push({
      id: node.id,
      type: 'join',
      title: node.title,
      needs: sinks.map((sink) => syntheticNodeId(node.id, iterations, sink)),
      join: 'all',
    });
  }

  return {
    ...definition,
    nodes,
  };
}

export function expandedNodeCount(definition: WorkflowDefinition): number {
  return expandDefinition(definition).nodes.length;
}

export function syntheticNodeId(loopId: string, iteration: number, bodyId: string): string {
  return `${loopId}#${iteration}.${bodyId}`;
}

export function parseLoopNodeId(id: string): { loop_id: string; iteration: number; body_id: string } | null {
  const match = /^(.*)#(\d+)\.(.+)$/.exec(id);
  if (match === null) return null;
  const iteration = Number(match[2]);
  if (!Number.isSafeInteger(iteration) || iteration < 1) return null;
  return { loop_id: match[1]!, iteration, body_id: match[3]! };
}

export function loopContext(definition: WorkflowDefinition, nodeId: string): LoopContext | null {
  const parsed = parseLoopNodeId(nodeId);
  if (parsed === null) return null;
  const loop = definition.nodes.find((node) => node.id === parsed.loop_id && node.type === 'loop');
  if (loop === undefined) return null;
  return { node_id: parsed.loop_id, iteration: parsed.iteration, iterations: loop.iterations ?? 0 };
}

function bodySinks(body: NodeDefinition[]): string[] {
  const needed = new Set<string>();
  for (const node of body) for (const need of node.needs) needed.add(need);
  return body.filter((node) => !needed.has(node.id)).map((node) => node.id);
}

function cloneNode(node: NodeDefinition): NodeDefinition {
  return {
    ...node,
    needs: [...node.needs],
    ...(node.output === undefined ? {} : { output: { fields: { ...node.output.fields } } }),
    ...(node.body === undefined ? {} : { body: node.body.map(cloneNode) }),
  };
}

function charLength(value: string): number {
  return [...value].length;
}
