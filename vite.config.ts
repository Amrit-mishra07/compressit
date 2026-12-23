import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'prompt',
      injectRegister: false,
      manifest: false,
      injectManifest: {
        globPatterns: [
          '**/*.{html,css,ico,svg,png,webmanifest}',
          'brand/*.webp',
          'assets/index-*.js',
          'assets/hi-*.js',
          'assets/image.worker-*.js',
          'assets/anek-latin-*.woff2',
          'assets/anek-devanagari-*.woff2',
        ],
        globIgnores: [
          'brand/og-image.png',
          '**/*.wasm',
          'wasm/**',
          'pdfjs/**',
          'assets/heic-to-*.js',
          'assets/pdf.worker-*.js',
          'assets/pdf-*.js',
        ],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: [
      '@jsquash/jpeg',
      '@jsquash/webp',
      '@jsquash/oxipng',
      '@jsquash/resize',
      '@okathira/ghostpdl-wasm',
      'pdfjs-dist',
    ],
  },
  build: {
    assetsInlineLimit: 0,
  },
});
