import { defineConfig } from 'vite'
export default defineConfig(({ mode }) => ({
  base: './',
  build: {
    outDir: mode === 'sunward' ? 'verification/sunward' : 'dist',
    assetsInlineLimit: 8_000_000,
    target: 'es2020',
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      input: mode === 'sunward' ? 'sunward.html' : 'index.html',
      output: { inlineDynamicImports: true },
    },
    chunkSizeWarningLimit: 8500,
  },
}))
