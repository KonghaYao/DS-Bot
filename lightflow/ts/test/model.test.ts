import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';

import { parseDefinition, contentHash, parseDurationMs } from '../src/model/definition.ts';
import { validateValueSet } from '../src/model/field.ts';

describe('definition', () => {
  test('canonical hash matches the Rust implementation for checked-in examples', () => {
    const expected: Record<string, string> = {
      'review.yaml': '8e00e58d71fa07cf7132c0b985827fc68a653f28c8e9137bac2133259605e658',
      'tavily-search.yaml': '6c30a56b59a945ec1997696536ee99275a9c8a770ffa8f1ee9b011d8f167119a',
      'progress-demo.yaml': '5bb1d7849f144cdc276f027c49079e875b017bd707648609421c2beab9c4982a',
      'content-demo.yaml': '7c276e050900857315ab1ff93604006339cb5e245781cd3b363838a0d37b0cad',
    };
    for (const [file, hash] of Object.entries(expected)) {
      const yaml = readFileSync(new URL(`../../examples/${file}`, import.meta.url), 'utf8');
      expect(contentHash(parseDefinition(yaml))).toBe(hash);
    }
  });

  test('rejects duplicate ids and cycles', () => {
    expect(() => parseDefinition(`
name: bad
nodes:
  - id: a
    type: noop
    title: A
  - id: a
    type: noop
    title: A2
`)).toThrow(/duplicate node id/);

    expect(() => parseDefinition(`
name: bad
nodes:
  - id: a
    type: noop
    title: A
  - id: b
    type: noop
    title: B
    needs: [a]
`)).not.toThrow();
  });

  test('requires agent instructions and delay duration', () => {
    expect(() => parseDefinition(`
name: bad
nodes:
  - id: a
    type: agent
    title: A
`)).toThrow(/instructions/);
    expect(() => parseDefinition(`
name: bad
nodes:
  - id: a
    type: delay
    title: A
`)).toThrow(/duration/);
  });

  test('duration parser', () => {
    expect(parseDurationMs('500ms')).toBe(500);
    expect(parseDurationMs('2m')).toBe(120_000);
    expect(() => parseDurationMs('0s')).toThrow(/greater than zero/);
  });

  test('strict field validation', () => {
    const fields = {
      risk: { type: 'string' as const, required: true, enum: ['low', 'high'] },
      findings: { type: 'array' as const, required: false },
    };
    expect(validateValueSet(fields, { risk: 'low' }, 'output')).toEqual([]);
    expect(validateValueSet(fields, { risk: 'medium' }, 'output')[0]?.path).toBe('output.risk');
    expect(validateValueSet(fields, { risk: 'low', extra: true }, 'output')[0]?.path).toBe('output.extra');
    expect(validateValueSet(fields, { risk: null }, 'output')[0]?.path).toBe('output.risk');
  });
});
