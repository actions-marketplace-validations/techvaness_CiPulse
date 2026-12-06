import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/cli.ts', 'src/index.ts'],
    format: ['esm'],
    target: 'node20',
    dts: { entry: 'src/index.ts' },
    clean: true,
    sourcemap: true,
  },
  {
    // The GitHub Action runs straight from the repository at a tag, so its code and every dependency are bundled
    // into one committed file: no npm install at run time. CI fails when it is out of date with src/.
    entry: { index: 'src/action-entry.ts' },
    outDir: 'action',
    format: ['esm'],
    target: 'node24',
    platform: 'node',
    noExternal: [/.*/],
    splitting: false,
    clean: true,
    sourcemap: false,
    // picocolors and commander are CommonJS and call require() for Node built-ins.
    banner: {
      js: "import { createRequire as __cipulseRequire } from 'node:module';\nconst require = __cipulseRequire(import.meta.url);",
    },
  },
]);
