import { defineConfig } from 'vite'
import solid from 'vite-plugin-solid'
import { fileURLToPath } from 'node:url'

const fixtures = [
  'row-labels',
  'warning-alignment',
  'button-dropdown',
  'control-focus',
  'menu-refresh',
  'secret-dialog',
  'media-picture',
  'file-copy',
  'tile-picture',
]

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
        ...Object.fromEntries(
          fixtures.map((name) => [
            name,
            fileURLToPath(new URL(`./test/fixtures/${name}.tsx`, import.meta.url)),
          ]),
        ),
      },
      output: {
        entryFileNames: (chunk) =>
          fixtures.includes(chunk.name)
            ? `${chunk.name}.js`
            : 'assets/[name]-[hash].js',
      },
    },
  },
})
