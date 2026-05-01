import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

export default async function globalSetup() {
  await build({
    entryPoints: [resolve(here, 'fixtures/redirect-ext/sw.src.ts')],
    outfile: resolve(here, 'fixtures/redirect-ext/sw.js'),
    bundle: true,
    format: 'esm',
    target: 'chrome120',
    platform: 'browser',
    sourcemap: 'inline',
  });
}
