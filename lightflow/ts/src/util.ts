/** Time, JSON, and id helpers shared by the TS implementation. */

import { v7 as uuidv7 } from 'uuid';

export function nowMs(): number {
  return Date.now();
}

export function formatMs(ms: number): string {
  return new Date(ms).toISOString();
}

export function formatMsOpt(ms: number | null | undefined): string | null {
  return ms === null || ms === undefined ? null : formatMs(ms);
}

export function toJsonString(value: unknown): string {
  return JSON.stringify(value);
}

export function parseOptionalJson(raw: string | null | undefined): unknown | null {
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(`stored JSON is invalid: ${(error as Error).message}`);
  }
}

export function parseJsonObject(raw: string): Record<string, unknown> {
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('expected a JSON object');
  }
  return parsed as Record<string, unknown>;
}

export { uuidv7 };

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
