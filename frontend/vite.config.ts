import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => ({
  envPrefix: mode === 'connected' ? ['VITE_API_BASE_URL', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_USE_MOCK_API', 'VITE_RAG_INDEXING_ENABLED', 'VITE_RAG_WEBSITE_INTAKE'] : [],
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
