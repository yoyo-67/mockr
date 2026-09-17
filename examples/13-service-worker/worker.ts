/**
 * The worker script. Bundle this on its own and serve it from the app's root,
 * so its scope covers every path:
 *
 *   esbuild worker.ts --bundle --format=esm --platform=browser \
 *     --outfile=public/mockr-sw.js
 *
 * Nothing here runs until someone calls `mockr.on()` in the page.
 */
import { startMockrWorker } from '../../src/browser/index.js';
import { groups } from './mocks.js';

startMockrWorker({
  groups,
  // Local hosts are allowed with no configuration. Name the deployed dev hosts
  // that may run mocks — and never a production one: a worker that reaches a
  // host outside this list registers no fetch listener at all.
  hosts: ['*.dev.example.com'],
});
