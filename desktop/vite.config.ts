import { defineConfig } from 'vite'
export default defineConfig({
  base: '/desktop/',
  build: {
    outDir: 'dist-067',
    target: 'es2022',
    license: true,
    rollupOptions: {
      output: { manualChunks: { react: ['react', 'react-dom', 'react-dom/client'] } },
      onwarn(warning, warn) {
        // The desktop entry is entirely client-side. React library directives need no RSC splitting.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client')) return
        warn(warning)
      },
    },
  },
})
