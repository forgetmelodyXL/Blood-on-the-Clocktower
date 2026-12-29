import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const proxy = {
  '/api': { target: 'http://127.0.0.1:3000', changeOrigin: true },
  '/healthz': { target: 'http://127.0.0.1:3000', changeOrigin: true },
  '/socket.io': { target: 'http://127.0.0.1:3000', ws: true },
};

export default defineConfig({
  plugins: [react()],
  server: { host: '0.0.0.0', port: 5173, proxy },
  preview: { host: '0.0.0.0', port: 4173, proxy },
});
