/**
 * Declared field specs shared by workflow input and agent output.
 *
 * Mirrors `src/model/field.rs`: strict object validation, required-by-default
 * fields, optional scalar enums, no explicit null.
 */

import type { ValidationDetail } from '../errors.ts';

export const MAX_FIELDS = 100;
export const MAX_FIELD_NAME_LEN = 64;

export type FieldType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';

export const FIELD_TYPES: readonly FieldType[] = [
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
];

export interface FieldSpec {
  type: FieldType;
  required: boolean;
  description?: string;
  enum?: unknown[];
}

export type FieldMap = Record<string, FieldSpec>;

export function fieldTypeMatches(type: FieldType, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return isPlainObject(value);
    case 'array':
      return Array.isArray(value);
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isScalar(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

export function valueKind(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'string':
      return 'string';
    case 'boolean':
      return 'boolean';
    case 'number':
      return Number.isInteger(value) ? 'integer' : 'number';
    case 'object':
      return 'object';
    default:
      return typeof value;
  }
}

function isValidFieldName(name: string): boolean {
  if (name.length === 0 || name.length > MAX_FIELD_NAME_LEN) return false;
  const first = name[0]!;
  if (!/^[A-Za-z_]$/.test(first)) return false;
  return /^[A-Za-z0-9_-]*$/.test(name.slice(1));
}

/** Validate names, enum declarations, and the 100-field limit. */
export function validateFieldSet(fields: FieldMap, path: string): ValidationDetail[] {
  const errors: ValidationDetail[] = [];
  const entries = Object.entries(fields);
  if (entries.length > MAX_FIELDS) {
    errors.push({
      path,
      message: `at most ${MAX_FIELDS} fields are allowed, got ${entries.length}`,
    });
  }

  for (const [name, spec] of entries) {
    const fieldPath = `${path}.${name}`;
    if (!isValidFieldName(name)) {
      errors.push({
        path: fieldPath,
        message: 'field name must match [A-Za-z_][A-Za-z0-9_-]* and be 1..=64 characters',
      });
    }
    validateEnumValues(spec, fieldPath, errors);
  }
  return errors;
}

function validateEnumValues(spec: FieldSpec, path: string, errors: ValidationDetail[]): void {
  if (spec.enum === undefined) return;

  if (spec.type === 'object') {
    errors.push({ path: `${path}.enum`, message: 'enum is not allowed for object fields' });
    return;
  }

  const seen = new Set<string>();
  spec.enum.forEach((value, index) => {
    const valuePath = `${path}.enum[${index}]`;
    if (value === null) {
      errors.push({ path: valuePath, message: 'enum values must not be null' });
      return;
    }

    const matches = spec.type === 'array' ? isScalar(value) : fieldTypeMatches(spec.type, value);
    if (!matches) {
      const expected = spec.type === 'array' ? 'a scalar array element' : spec.type;
      errors.push({ path: valuePath, message: `enum value must be ${expected}` });
      return;
    }

    const canonical = JSON.stringify(value);
    if (seen.has(canonical)) {
      errors.push({ path: valuePath, message: 'duplicate enum value' });
      return;
    }
    seen.add(canonical);
  });
}

/** Validate a JSON object against the declared field set. */
export function validateValueSet(fields: FieldMap, value: unknown, path: string): ValidationDetail[] {
  if (!isPlainObject(value)) {
    return [{ path, message: `expected an object, found ${valueKind(value)}` }];
  }

  const errors: ValidationDetail[] = [];
  for (const [name, spec] of Object.entries(fields)) {
    const fieldPath = `${path}.${name}`;
    const fieldValue = value[name];
    if (fieldValue === undefined) {
      if (spec.required) {
        errors.push({ path: fieldPath, message: 'required field is missing' });
      }
      continue;
    }
    if (fieldValue === null) {
      errors.push({
        path: fieldPath,
        message: `expected ${spec.type}, found null (optional fields must be omitted, not null)`,
      });
      continue;
    }
    if (!fieldTypeMatches(spec.type, fieldValue)) {
      errors.push({
        path: fieldPath,
        message: `expected ${spec.type}, found ${valueKind(fieldValue)}`,
      });
      continue;
    }
    if (spec.enum !== undefined) {
      validateEnumMembership(spec.type, spec.enum, fieldValue, fieldPath, errors);
    }
  }

  for (const name of Object.keys(value)) {
    if (!Object.hasOwn(fields, name)) {
      errors.push({ path: `${path}.${name}`, message: 'unknown field' });
    }
  }
  return errors;
}

function validateEnumMembership(
  type: FieldType,
  allowed: unknown[],
  value: unknown,
  path: string,
  errors: ValidationDetail[],
): void {
  if (type === 'array' && Array.isArray(value)) {
    value.forEach((item, index) => {
      if (!allowed.some((candidate) => jsonEquals(candidate, item))) {
        errors.push({
          path: `${path}[${index}]`,
          message: 'array element is not one of the allowed enum values',
        });
      }
    });
    return;
  }
  if (!allowed.some((candidate) => jsonEquals(candidate, value))) {
    errors.push({ path, message: 'value is not one of the allowed enum values' });
  }
}

export function jsonEquals(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right) return false;
  if (typeof left === 'number' && Number.isNaN(left) && Number.isNaN(right)) return true;
  if (typeof left !== 'object' || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => jsonEquals(item, right[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return aKeys.length === bKeys.length && aKeys.every((key) => Object.hasOwn(b, key) && jsonEquals(a[key], b[key]));
}
