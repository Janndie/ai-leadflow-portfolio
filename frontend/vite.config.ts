import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => ({
  envPrefix: mode === 'connected' ? ['VITE_API_', 'VITE_SUPABASE_', 'VITE_USE_MOCK_API'] : [],
  plugins: [react(), tailwindcss()],
  build: {
    sourcemap: false,
    assetsInlineLimit: file => /\.woff2?$/i.test(file) ? false : undefined,
  },
  server: mode !== 'connected' ? undefined : {
    proxy: {
      '/api/': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
}))
