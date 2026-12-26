import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

const alias = {
  '@shared': resolve('src/shared'),
  '@renderer': resolve('src/renderer/src'),
};

/** 正式版 CSP。connect-src 'none'：renderer 沒有任何對外連線能力。 */
const PRODUCTION_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  // CodeMirror 於執行期注入 <style>，因此 style 需要 'unsafe-inline'。
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' nocturne-asset: nocturne-media:",
  'media-src nocturne-media:',
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** 只在 build 時注入：dev 需要 HMR 的 inline script 與 WebSocket。 */
function productionCsp(): Plugin {
  return {
    name: 'nocturne-production-csp',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: PRODUCTION_CSP },
        injectTo: 'head-prepend',
      },
    ],
  };
}

export default defineConfig({
  main: {
    resolve: { alias },
  },
  preload: {
    resolve: { alias },
    build: {
      // sandbox: true 的 preload 只能是單一 CommonJS 檔，且不能 require 第三方套件。
      externalizeDeps: false,
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {
    resolve: { alias },
    plugins: [react(), productionCsp()],
  },
});
