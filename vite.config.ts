import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function copyPdfjsRuntimeAssets(): Plugin {
  return {
    name: 'copy-pdfjs-runtime-assets',
    closeBundle() {
      const pkgRoot = path.resolve(__dirname, 'node_modules', 'pdfjs-dist');
      const outRoot = path.resolve(__dirname, 'dist', 'pdfjs');
      if (!fs.existsSync(pkgRoot)) return;
      fs.mkdirSync(outRoot, { recursive: true });
      for (const dir of ['wasm', 'cmaps', 'standard_fonts', 'iccs']) {
        const src = path.join(pkgRoot, dir);
        const dest = path.join(outRoot, dir);
        if (fs.existsSync(src)) {
          fs.cpSync(src, dest, { recursive: true, force: true });
        }
      }
      const workerSrc = path.join(pkgRoot, 'build', 'pdf.worker.min.mjs');
      if (fs.existsSync(workerSrc)) {
        fs.copyFileSync(workerSrc, path.join(outRoot, 'pdf.worker.min.mjs'));
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      copyPdfjsRuntimeAssets(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'studyace-logo.png',
          'studyace-icon-192.png',
          'studyace-icon-512.png',
          'studyace-maskable-512.png',
          'favicon.ico',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/studyace-v9',
          name: 'Study Ace',
          short_name: 'Study Ace',
          description:
            'Study Ace — Fast batches, HD lectures, offline downloads, and notes workspace.',
          theme_color: '#000000',
          background_color: '#000000',
          display: 'standalone',
          orientation: 'any',
          scope: '/',
          start_url: '/batches',
          categories: ['education', 'productivity'],
          icons: [
            {
              src: '/studyace-icon-192.png?v=5',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/studyace-icon-512.png?v=5',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/studyace-maskable-512.png?v=5',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: ['pdfjs/**'],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/pw-proxy\//, /^\/kci-portal(?:\/|$)/, /^\/__/, /^\/pdfjs\//, /^\/manifest\.webmanifest/],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /\/logos\/.*\.(?:png|jpg|jpeg|webp|svg)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'studyace-platform-logos',
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /\/api\/(?:books\/catalog|vstests\/bootstrap|vidcloud\/batches|nt\/batches)(?:\?.*)?$/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'studyace-catalog-api-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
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
    build: {
      target: ['es2019', 'chrome79', 'safari13.1', 'firefox78'],
      cssTarget: ['chrome79', 'safari13.1', 'firefox78'],
      cssCodeSplit: true,
      reportCompressedSize: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return;
            if (id.includes('shaka-player')) return 'player-shaka';
            if (id.includes('hls.js')) return 'player-hls';
            if (id.includes('pdfjs-dist')) return 'pdf-viewer';
            if (id.includes('framer-motion') || id.includes('/motion/')) return 'motion-vendor';
            if (id.includes('lucide-react')) return 'icons-vendor';
            if (id.includes('react-dom') || id.includes('/react/')) return 'react-vendor';
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
