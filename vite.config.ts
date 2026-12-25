import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const api = process.env.STRATA_API_URL ?? 'http://127.0.0.1:8787'
const dataDir = path.resolve(process.env.STRATA_DATA_DIR ?? 'data').split(path.sep).join('/')

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/scheduler/')) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/lucide-react/')) {
            return 'lucide-icons';
          }
          if (id.includes('node_modules/@xterm/')) {
            return 'xterm';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    // The dev server is for this computer only. People you share with reach Strata's own server.
    host: '127.0.0.1',
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', `${dataDir}/**`, '**/*.db', '**/*.db-wal', '**/*.db-shm'],
    },
    // Keep the browser's Host header: the cross-site guard in server/app.ts compares it with Origin.
    // Vite's string shorthand would set changeOrigin to true.
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/v2': { target: api, changeOrigin: false },
      '/floorplans': { target: api, changeOrigin: false },
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true },
    },
  },
})
