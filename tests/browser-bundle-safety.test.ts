import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/**
 * A worker bundle cannot contain `node:` anything — a bundler targeting the
 * browser fails outright on it. Unit tests run in node, so they happily pass
 * against code that could never be bundled; this walks the real import graph
 * from the browser entry instead.
 */
async function importGraph(entry: string): Promise<{ files: string[]; nodeImports: Array<{ file: string; specifier: string }> }> {
  const seen = new Set<string>();
  const nodeImports: Array<{ file: string; specifier: string }> = [];
  const queue = [resolve(entry)];

  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);

    const source = await readFile(file, 'utf-8');
    // Type-only imports and re-exports are erased before a bundler ever
    // resolves them, so a `import type { X } from './node-only.js'` is not a
    // bundling problem — drop those statements before scanning.
    const runtime = source.replace(/(?:import|export)\s+type\s+[\s\S]*?from\s+'[^']+';/g, '');
    // `from '...'` covers static imports and re-exports, which is all this
    // codebase uses; a dynamic import would have to be caught by hand.
    for (const match of runtime.matchAll(/from\s+'([^']+)'/g)) {
      const specifier = match[1];
      if (specifier.startsWith('node:')) {
        nodeImports.push({ file, specifier });
        continue;
      }
      // Only relative module imports — a package is not our source, and a
      // `.json` in a comment is not an import at all.
      if (!specifier.startsWith('.') || !specifier.endsWith('.js')) continue;
      queue.push(resolve(dirname(file), specifier.replace(/\.js$/, '.ts')));
    }
  }

  return { files: [...seen], nodeImports };
}

const BROWSER_ENTRY = join(import.meta.dirname, '../src/browser/index.ts');

describe('browser entry bundle safety', () => {
  it('reaches no node builtin', async () => {
    const { nodeImports } = await importGraph(BROWSER_ENTRY);

    expect(nodeImports).toEqual([]);
  });

  it('never pulls in the node server or its filesystem helpers', async () => {
    const { files } = await importGraph(BROWSER_ENTRY);
    const names = files.map((file) => file.split('/').pop());

    for (const nodeOnly of ['server.ts', 'http-utils.ts', 'recorder.ts', 'json-file.ts', 'shell.ts']) {
      expect(names).not.toContain(nodeOnly);
    }
  });

  it('exposes the mock-authoring API, so mock files need no node import', async () => {
    // A mock file imported by the worker must be able to get `mockGroup` from
    // here: taking it from the package root pulls the node server in with it.
    const browser = await import('../src/browser/index.js');

    expect(typeof browser.mockGroup).toBe('function');
    expect(typeof browser.handler).toBe('function');
  });
});
