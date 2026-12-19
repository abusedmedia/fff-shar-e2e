import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const BACKEND_DEV_URL = 'http://127.0.0.1:8791'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api/link': {
        target: BACKEND_DEV_URL,
        changeOrigin: true,
      },
      '/api/upload': {
        target: BACKEND_DEV_URL,
        changeOrigin: true,
      },
      '/api/download': {
        target: BACKEND_DEV_URL,
        changeOrigin: true,
      },
    },
  },
})