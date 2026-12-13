import { defineConfig } from 'vite'
import solid from 'vite-plugin-solid'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  root: 'gallery',
  base: './',
  plugins: [solid()],
  build: {
    outDir: '../dist/gallery',
    emptyOutDir: true,
    rollupOptions: {
      preserveEntrySignatures: 'strict',
      input: {
        gallery: fileURLToPath(
          new URL('./gallery/index.html', import.meta.url),
        ),
        'row-labels': fileURLToPath(
          new URL('./test/fixtures/row-labels.tsx', import.meta.url),
        ),
        'warning-alignment': fileURLToPath(
          new URL('./test/fixtures/warning-alignment.tsx', import.meta.url),
        ),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'row-labels' || chunk.name === 'warning-alignment'
            ? `${chunk.name}.js`
            : 'assets/[name]-[hash].js',
      },
    },
  },
})
