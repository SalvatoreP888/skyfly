import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  build: {
    assetsInlineLimit: 2_000_000,
    target: 'es2020', cssCodeSplit: false, modulePreload: false,
    rollupOptions: {output:{inlineDynamicImports:true}},
    chunkSizeWarningLimit: 1600,
  }
})
