import type { JsonSchema } from './api.js';

/**
 * JSON Schema → a plausible sample value, so the console's body field starts
 * filled with something the endpoint's own validation accepts. Length and range
 * bounds are honoured: a generated sample that bounces off the schema it came
 * from is worse than no sample.
 */
export function sampleFrom(schema: JsonSchema | undefined, depth = 0): unknown {
  if (!schema || typeof schema !== 'object' || depth > 6) return {};
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];

  const composed = schema.anyOf ?? schema.oneOf ?? schema.allOf;
  if (composed && composed.length > 0) return sampleFrom(composed[0], depth + 1);

  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;

  if (type === 'array') return [sampleFrom(schema.items ?? {}, depth + 1)];
  if (type === 'string') return sampleString(schema);
  if (type === 'integer' || type === 'number') return sampleNumber(schema, type);
  if (type === 'boolean') return true;
  if (type === 'null') return null;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema.properties ?? {})) {
    out[key] = sampleFrom(value, depth + 1);
  }
  return out;
}

function sampleString(schema: JsonSchema): string {
  if (schema.format === 'date-time') return new Date().toISOString();
  if (schema.format === 'date') return new Date().toISOString().slice(0, 10);
  if (schema.format === 'uuid') return '00000000-0000-4000-8000-000000000000';
  if (schema.format === 'email') return 'user@example.com';
  if (schema.format === 'uri') return 'https://example.com';

  let sample = 'string';
  while (schema.minLength !== undefined && sample.length < schema.minLength) sample += 'x';
  if (schema.maxLength !== undefined && sample.length > schema.maxLength) sample = sample.slice(0, schema.maxLength);
  return sample;
}

function sampleNumber(schema: JsonSchema, type: string): number {
  let value = type === 'integer' ? 1 : 1.5;
  if (typeof schema.minimum === 'number' && value < schema.minimum) value = schema.minimum;
  if (typeof schema.maximum === 'number' && value > schema.maximum) value = schema.maximum;
  return value;
}
