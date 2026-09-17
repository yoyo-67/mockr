import { writeFile } from 'node:fs/promises';
import type { JsonFileWriter } from './list-handle.js';

/**
 * The node implementation of a store's `save(path)`.
 *
 * It lives here rather than in `list-handle.ts` so that module stays free of
 * `node:fs` — the same store code runs inside a service worker, where there is
 * no filesystem to import.
 */
export const writeJsonFile: JsonFileWriter = (path, contents) => writeFile(path, contents, 'utf-8');
