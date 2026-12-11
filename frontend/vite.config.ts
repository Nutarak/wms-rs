import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // 開発時は /api をバックエンド (Spring Boot) に転送する
    proxy: {
      '/api': 'http://localhost:8080',
    },
  },
})
