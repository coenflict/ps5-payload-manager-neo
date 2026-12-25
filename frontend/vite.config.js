import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'
import packLocales from '../tools/pack_locales.mjs'

const mock = `http://127.0.0.1:${process.env.MOCK_PORT || 8081}`

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [packLocales(), react(), viteSingleFile()],
  build: {
    target: ['es2015', 'safari11'],
    minify: 'terser',
    terserOptions: {
      compress: {
        drop_console: false,
        drop_debugger: true,
      },
      mangle: {
        safari10: true,
      },
      format: {
        comments: false,
        safari10: true,
      },
    },
    cssCodeSplit: false,
    assetsInlineLimit: 100000, // Inline all assets
  },
  server: {
    proxy: {
      // Preserve the browser-facing Host so backend Origin/Referer checks
      // work through the same-origin development proxy.
      '/usb_move_check': { target: mock, changeOrigin: false },
      '/usb_move_perform': { target: mock, changeOrigin: false },
      '/processes_list': { target: mock, changeOrigin: false },
      '/process_kill': { target: mock, changeOrigin: false },
      '/history_list': { target: mock, changeOrigin: false },
      '/shutdown': { target: mock, changeOrigin: false },
      '/getip': { target: mock, changeOrigin: false },
      '/version': { target: mock, changeOrigin: false },
      '/list_payloads': { target: mock, changeOrigin: false },
      '/autoload_status': { target: mock, changeOrigin: false },
      '/get_config': { target: mock, changeOrigin: false },
      '/set_config': { target: mock, changeOrigin: false },
      '/loadpayload:': { target: mock, changeOrigin: false },
      '/manage:': { target: mock, changeOrigin: false },
      '/abort': { target: mock, changeOrigin: false },
      '/autoload_clear': { target: mock, changeOrigin: false },
      '/events': {
        target: mock,
        changeOrigin: false,
        sse: true
      },
      '/sources_list': { target: mock, changeOrigin: false },
      '/sources_set': { target: mock, changeOrigin: false },
      '/sources_add': { target: mock, changeOrigin: false },
      '/sources_remove': { target: mock, changeOrigin: false },
      '/repository_payloads': { target: mock, changeOrigin: false },
      '/repository_icons': { target: mock, changeOrigin: false },
      '/repository_cache_clear': { target: mock, changeOrigin: false },
      '/repository_refresh': { target: mock, changeOrigin: false },
      '/repository_install': { target: mock, changeOrigin: false },
      '/github_': { target: mock, changeOrigin: false },
      '/updates_': { target: mock, changeOrigin: false }
    }
  }
})
