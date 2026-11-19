import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// En desarrollo el front (5173) reenvia /api y /auth a la API (3000).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/auth': 'http://localhost:3000',
    },
  },
});
