import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

// Production CSP is written in src/renderer/index.html. In dev, Vite needs inline scripts (React
// refresh preamble) and a websocket to the loopback dev server, so relax it there only.
const DEV_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: msync:; connect-src 'self' ws://localhost:* http://localhost:*; " +
  "object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";

function devCsp(): Plugin {
  return {
    name: 'msync-dev-csp',
    apply: 'serve',
    transformIndexHtml: (html) =>
      html.replace(/(<meta http-equiv="Content-Security-Policy" content=")[^"]*(")/, `$1${DEV_CSP}$2`),
  };
}

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react(), devCsp()],
    server: { host: 'localhost', strictPort: false },
  },
});
