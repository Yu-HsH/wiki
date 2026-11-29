import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createServer } from 'vite';

if (process.env.CI !== 'true' || process.env.GITHUB_ACTIONS !== 'true') {
  throw Error('REFUSED: isolated item-room Kion browser QA only runs in CI');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const base = 'http://127.0.0.1:5174';
const fixture = `${base}/tests/browser-fixtures/item-kion-layout.html?mode=group`;
let server;

try {
  // The existing Vite API owns the listener, so port conflicts reject before
  // fixture readiness is checked and finally closes its HTTP/HMR watchers.
  server = await createServer({
    root,
    clearScreen: false,
    server: { host: '127.0.0.1', port: 5174, strictPort: true },
  });
  await server.listen();
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const response = await fetch(fixture, { signal: AbortSignal.timeout(2000) });
      await response.body?.cancel();
      if (response.ok) { ready = true; break; }
    } catch { /* Vite may still be preparing the local fixture. */ }
    await delay(250);
  }
  if (!ready) throw Error('Item-room Kion fixture did not become ready on localhost:5174');

  process.env.WIKI_REVIEW_BASE_URL = base;
  process.env.WIKI_REVIEW_EVIDENCE_DIR = resolve(root, 'test-results/item-kion-layout');
  await import(new URL('../tests/itemKionLayout.browser.mjs', import.meta.url));
} finally {
  await server?.close();
}
