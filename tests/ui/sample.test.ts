import { describe, it, expect } from 'vitest';
import { sampleFrom } from '../../src/ui/app/sample.js';

describe('sampleFrom — console body generation', () => {
  it('builds an object from properties', () => {
    expect(
      sampleFrom({ type: 'object', properties: { id: { type: 'string' }, count: { type: 'integer' } } }),
    ).toEqual({ id: 'string', count: 1 });
  });

  it('honours a string minLength so the sample passes the schema it came from', () => {
    expect(sampleFrom({ type: 'string', minLength: 8 })).toBe('stringxx');
  });

  it('truncates to maxLength', () => {
    expect(sampleFrom({ type: 'string', maxLength: 3 })).toBe('str');
  });

  it('clamps numbers into their range', () => {
    expect(sampleFrom({ type: 'integer', minimum: 10 })).toBe(10);
    expect(sampleFrom({ type: 'number', maximum: 0.5 })).toBe(0.5);
  });

  it('prefers an example, then a default, then a const, then the first enum value', () => {
    expect(sampleFrom({ type: 'string', example: 'given' })).toBe('given');
    expect(sampleFrom({ type: 'string', default: 'fallback' })).toBe('fallback');
    expect(sampleFrom({ type: 'string', const: 'fixed' })).toBe('fixed');
    expect(sampleFrom({ type: 'string', enum: ['first', 'second'] })).toBe('first');
  });

  it('uses format hints', () => {
    expect(sampleFrom({ type: 'string', format: 'email' })).toBe('user@example.com');
    expect(sampleFrom({ type: 'string', format: 'uuid' })).toBe('00000000-0000-4000-8000-000000000000');
    expect(String(sampleFrom({ type: 'string', format: 'date' }))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('wraps array items and follows anyOf', () => {
    expect(sampleFrom({ type: 'array', items: { type: 'boolean' } })).toEqual([true]);
    expect(sampleFrom({ anyOf: [{ type: 'integer' }, { type: 'string' }] })).toBe(1);
  });

  it('stops recursing on a self-referencing schema', () => {
    const recursive: Record<string, unknown> = { type: 'object' };
    recursive.properties = { child: recursive };
    expect(() => sampleFrom(recursive)).not.toThrow();
  });
});
