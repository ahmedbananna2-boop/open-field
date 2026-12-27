import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { pwaPlugin } from './scripts/pwa-plugin.ts';

export default defineConfig({
  plugins: [react(), pwaPlugin()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:4780',
    },
  },
});
