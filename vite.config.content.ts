import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Standalone self-contained IIFE bundle for the MV3 content script (no ES imports).
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2022',
    lib: {
      entry: resolve(__dirname, 'src/content.ts'),
      name: 'StudyCompanionContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
