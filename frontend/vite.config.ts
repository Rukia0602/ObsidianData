import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { nitro } from 'nitro/vite'
import tsconfigPaths from "vite-tsconfig-paths";

const isVitest = process.env.VITEST === 'true';

export default defineConfig({
  build: {
    sourcemap: 'hidden',
  },
  environments: {
    client: {
      build: {
        rollupOptions: {
          output: {
            manualChunks: {
              echarts: ['echarts', 'echarts-for-react'],
            },
          },
        },
      },
    },
  },
  plugins: [
    react(),
    tsconfigPaths(),
    ...(isVitest
      ? []
      : [
          nitro({
            // Keep Blob's CommonJS dependency chain in node_modules. Nitro's
            // current Rollup integration requires one server chunk when tracing it.
            inlineDynamicImports: true,
            serverDir: 'server',
            traceDeps: ['@vercel/blob'],
            vercel: {
              // Keep this route as a real function directory; Windows junctions
              // become invalid when Vercel Services relocates prebuilt output.
              functionRules: { '/api/blob-upload': {} },
            },
          }),
        ]),
  ],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
})
