import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

export function pdfjsStandardFontsPlugin(): Plugin {
  const srcDir = path.resolve(__dirname, 'node_modules/pdfjs-dist/standard_fonts');
  let distDir = path.resolve(__dirname, 'dist/pdfjs/standard_fonts');
  const urlPrefix = '/pdfjs/standard_fonts/';

  return {
    name: 'slideflow-pdfjs-standard-fonts',
    configResolved(config) {
      distDir = path.resolve(config.root, config.build.outDir, 'pdfjs/standard_fonts');
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqUrl = req.url?.split('?')[0] ?? '';
        if (!reqUrl.startsWith(urlPrefix)) {
          next();
          return;
        }
        let rawName: string;
        try {
          rawName = decodeURIComponent(reqUrl.slice(urlPrefix.length));
        } catch {
          res.statusCode = 400;
          res.end('Invalid font asset path');
          return;
        }
        const safeName = path.basename(rawName);
        if (!safeName || safeName !== rawName) {
          res.statusCode = 400;
          res.end('Invalid font asset path');
          return;
        }
        const target = path.join(srcDir, safeName);
        if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
          res.statusCode = 404;
          res.end('Standard font not found');
          return;
        }
        const ext = path.extname(safeName).toLowerCase();
        res.setHeader(
          'Content-Type',
          ext === '.ttf' ? 'font/ttf' : 'application/octet-stream'
        );
        fs.createReadStream(target).pipe(res);
      });
    },
    closeBundle() {
      if (!fs.existsSync(srcDir)) return;
      fs.mkdirSync(distDir, { recursive: true });
      for (const name of fs.readdirSync(srcDir)) {
        const srcFile = path.join(srcDir, name);
        if (fs.statSync(srcFile).isFile()) {
          fs.copyFileSync(srcFile, path.join(distDir, name));
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsStandardFontsPlugin()],
  base: './',
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@engine': path.resolve(__dirname, 'src/engine'),
      '@renderer': path.resolve(__dirname, 'src/renderer'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome134',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }
          if (
            normalized.includes('/node_modules/@xmldom/') ||
            normalized.includes('/node_modules/pako/')
          ) {
            return 'xml-zlib';
          }
          if (normalized.includes('/node_modules/pdfjs-dist/')) return 'pdfjs';
          if (normalized.includes('/node_modules/pdf-lib/')) return 'pdflib';
          if (normalized.includes('/node_modules/jszip/')) return 'jszip';
          if (normalized.includes('/node_modules/lucide-react/')) return 'icons';
          if (normalized.includes('/src/engine/dicom/')) return 'dicom';
          if (
            normalized.includes('/src/engine/renderer/') ||
            normalized.includes('/src/engine/annotations/') ||
            normalized.includes('/src/engine/editor/') ||
            normalized.includes('/src/engine/zoom/') ||
            normalized.includes('/src/engine/document/') ||
            normalized.includes('/src/engine/export/') ||
            normalized.includes('/src/engine/media/')
          ) {
            return 'engine-core';
          }
          return undefined;
        },
      },
    },
  },
});
