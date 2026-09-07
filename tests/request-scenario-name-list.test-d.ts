import { describe, it, expectTypeOf } from 'vitest';
import { mockGroup } from '../src/mock-group.js';

type Endpoints = { '/api/users': { id: number }[] };

describe('req.scenario typing', () => {
  it('narrows to the declared names', () => {
    mockGroup<Endpoints>().get('/api/users', {
      scenarios: ['empty', 'down'] as const,
      fn: (req) => {
        expectTypeOf(req.scenario).toEqualTypeOf<'empty' | 'down' | undefined>();
        return [];
      },
    });
  });

  it('falls back to string when the spec declares presets instead', () => {
    mockGroup<Endpoints>().get('/api/users', {
      fn: (req) => {
        expectTypeOf(req.scenario).toEqualTypeOf<string | undefined>();
        return [];
      },
      scenarios: { empty: () => [] },
    });
  });

  it('is string | undefined on a bare handler fn', () => {
    mockGroup<Endpoints>().get('/api/users', (req) => {
      expectTypeOf(req.scenario).toEqualTypeOf<string | undefined>();
      return [];
    });
  });
});
