import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  define: {
    'process.env': {},
  },
  resolve: {
    alias: {
      assert: 'assert/',
    },
  },
  optimizeDeps: {
    // Pre-bundling wasm-bindgen's bootstrap modules creates a circular
    // `__wbindgen_start` access in development mode.
    exclude: [
      '@midnight-ntwrk/ledger-v8',
      '@midnight-ntwrk/onchain-runtime-v3',
    ],
  },
  server: {
    fs: {
      allow: [workspaceRoot],
    },
  },
})
