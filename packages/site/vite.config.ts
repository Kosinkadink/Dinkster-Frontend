import { defineConfig, type Plugin } from 'vite'
import solid from 'vite-plugin-solid'
import type { ProductStrings } from '@dinkster/ui'
import english from '../app/src/locales/en.json'

export function productStrings(): Plugin {
  const id = 'virtual:product-strings'
  const catalog: Readonly<Record<`product.${keyof ProductStrings}`, string>> =
    english
  const strings = Object.fromEntries(
    Object.entries(catalog)
      .filter(([key]) => key.startsWith('product.'))
      .map(([key, value]) => [key.slice('product.'.length), value]),
  )
  return {
    name: 'product-strings',
    resolveId: (source) => (source === id ? `\0${id}` : undefined),
    load: (source) =>
      source === `\0${id}`
        ? `export default ${JSON.stringify(strings)}`
        : undefined,
  }
}

export default defineConfig(({ isSsrBuild }) => ({
  plugins: [solid({ ssr: true }), productStrings()],
  ssr: { noExternal: ['@dinkster/ui'] },
  base: './',
  build: {
    outDir: isSsrBuild ? 'dist/.callback' : 'dist',
    manifest: !isSsrBuild,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        'account-view': 'src/account.tsx',
        authorization: 'src/authorization.tsx',
        admin: 'src/admin.tsx',
        about: 'src/about.tsx',
      },
      preserveEntrySignatures: 'strict',
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
}))
