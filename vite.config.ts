import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        injectRegister: 'auto',
        scope: '/',
        includeAssets: ['favicon-v4.png', 'pwa-192.png', 'pwa-512.png', 'pwa-maskable-512.png', 'icon-192.png', 'icon-512.png', 'logo.png'],
        workbox: {
          cleanupOutdatedCaches: true,
          skipWaiting: false,
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024, // 6 MiB limit for precaching main bundle
          globPatterns: ['app/index.html', 'assets/**/*.{js,css,woff2,svg,png}', 'pwa-*.png', 'favicon-v4.png', 'logo.png'],
          globIgnores: ['**/assets/aistudio/**', 'index.html', 'admin.html', 'pricing.html', 'terms.html', 'privacy.html', 'refund.html', 'contact.html', 'about.html'],
          navigateFallback: '/app/index.html',
          navigateFallbackAllowlist: [/^\/app(\/|$)/],
          navigateFallbackDenylist: [/^\/api\//, /^\/auth\//, /^\/__\//, /^\/admin(\/|$)/, /^\/$/],
          runtimeCaching: [
            {
              urlPattern: ({ request, url }) =>
                request.mode === 'navigate' && !url.pathname.startsWith('/app'),
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/(?:api\.ermate\.in|.*\.run\.app)\/api\/.*/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'api-cache',
                expiration: {
                  maxEntries: 50,
                  maxAgeSeconds: 300,
                },
                networkTimeoutSeconds: 10,
              },
            },
            {
              urlPattern: /\.(js|css|png|jpg|jpeg|svg|woff2|ico)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'static-cache',
                expiration: {
                  maxEntries: 100,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
              },
            },
            {
              urlPattern: /^https:\/\/.*\.googleapis\.com\/.*/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'firebase-cache',
                networkTimeoutSeconds: 5,
              },
            },
          ],
        },
        manifest: {
          id: '/',
          name: 'ErMate',
          short_name: 'ErMate',
          description: 'The Scribe Companion for ER',
          theme_color: '#6D28D9',
          background_color: '#ffffff',
          display: 'standalone',
          orientation: 'portrait',
          scope: '/',
          start_url: '/app/',
          icons: [
            { src: '/pwa-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch:
        process.env.DISABLE_HMR === 'true'
          ? null
          : {
              ignored: [
                '**/dist/**',
                '**/build/**',
                '**/verify_*.ts',
                '**/.aistudio/**',
                '**/node_modules/**',
                '**/.git/**',
              ],
            },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      reportCompressedSize: false,
      chunkSizeWarningLimit: 2000,
      rollupOptions: {
        // Two bundled app entries: the doctors' app (served at /app/) and the admin portal (served at /admin).
        // The public landing page at / is served verbatim from public/index.html -> dist/index.html.
        input: {
          main: path.resolve(__dirname, 'app/index.html'),
          admin: path.resolve(__dirname, 'admin.html'),
        },
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('lucide-react')) return 'vendor_icons';
              if (id.includes('recharts') || id.includes('d3')) return 'vendor_charts';
              if (id.includes('firebase')) return 'vendor_firebase';
              if (id.includes('docx')) return 'vendor_docx';
              if (id.includes('pdfkit')) return 'vendor_pdf';
              if (id.includes('pptxgenjs') || id.includes('jszip')) return 'vendor_pptx';
              if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) return 'vendor_react';
              return 'vendor';
            }
          }
        }
      }
    }
  };
});