import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The control panel is React + TSX; server tests stay plain node.
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['tests/**/*.test.ts', 'tests/ui/**/*.test.tsx'],
  },
});
