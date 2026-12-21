import { defineConfig } from 'vite'
export default defineConfig({
  base: '/desktop/',
  css: {
    postcss: {
      plugins: [
        {
          postcssPlugin: 'interface-text-size',
          Declaration: {
            'font-size'(decl) {
              if (/^\d+(?:\.\d+)?px$/.test(decl.value))
                decl.value = 'calc(' + decl.value + ' * var(--text-factor, 1))'
            },
          },
        },
      ],
    },
  },
  build: {
    outDir: 'dist-070',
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
