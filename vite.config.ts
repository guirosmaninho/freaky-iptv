import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const DEV_SERVER_SOCKET = 'ws://localhost:5173'

// The shipped CSP has no WebSocket source. Only the dev server adds its
// hot-reload socket, so production builds cannot open ws://localhost.
export function devServerCsp(): Plugin {
  return {
    name: 'freaky-dev-server-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(/(connect-src [^;"]*)/, `$1 ${DEV_SERVER_SOCKET}`)
    }
  }
}

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [react(), devServerCsp()],
  build: {
    cssMinify: true
  },
  server: {
    port: 5173,
    strictPort: true
  }
})
