import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Same-origin API in dev: cookies (refresh token) work without CORS.
    proxy: {
      '/api': 'http://localhost:8081',
    },
  },
});
