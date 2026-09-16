#!/usr/bin/env node
/** Copies the built panel assets next to the compiled output, after tsc. */
import { cp, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(resolve(root, 'dist/ui/assets'), { recursive: true });
await cp(resolve(root, 'src/ui/assets'), resolve(root, 'dist/ui/assets'), { recursive: true });
