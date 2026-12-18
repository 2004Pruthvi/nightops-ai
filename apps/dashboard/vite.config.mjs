import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, version } from 'vite';

const reactRuntime = /[/\\]node_modules[/\\](?:react|react-dom|scheduler)[/\\]/;
const charts = /[/\\]node_modules[/\\](?:recharts|victory-vendor|d3-[\w-]+)[/\\]/;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: { '/api': 'http://127.0.0.1:4310' } },
  build: {
    outDir: 'dist/site',
    emptyOutDir: true,
    // The dashboard uses Vite 7; the root toolchain can also load this config with Vite 8.
    ...(version.startsWith('7.') ? {
      rollupOptions: {
        output: { manualChunks: (id) => reactRuntime.test(id) ? 'react-runtime' : charts.test(id) ? 'charts' : undefined },
      },
    } : {
      rolldownOptions: {
        output: { codeSplitting: { groups: [{ name: 'react-runtime', test: reactRuntime }, { name: 'charts', test: charts }] } },
      },
    }),
  },
});
