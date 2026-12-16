import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const root = new URL('../public', import.meta.url);

test('the service worker saves public files only and never touches private requests', async () => {
  const handlers: Record<string, (event: any) => void> = {};
  const saved: string[] = [];
  const cache = { addAll: async (requests: { url: string }[]) => { saved.push(...requests.map(({ url }) => url)); } };
  const caches = { open: async () => cache, keys: async () => [], match: async (path: string) => saved.includes(path) ? 'saved ' + path : undefined };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    URL, caches, Response, Request: class { url: string; constructor(url: string) { this.url = url; } },
    fetch: async () => { throw new TypeError('offline'); },
    self: { location: { origin: 'https://example.test' }, addEventListener: (name: string, run: any) => { handlers[name] = run; }, skipWaiting() {}, clients: { claim() {} } },
  });
  await new Promise((done) => handlers.install({ waitUntil: (work: Promise<unknown>) => work.then(done) }));
  for (const file of saved) assert.ok(existsSync(new URL('.' + file, root + '/')), file);

  const answer = (path: string, mode = 'cors', method = 'GET') => {
    let reply: Promise<unknown> | undefined;
    handlers.fetch({ request: { url: 'https://example.test' + path, mode, method }, respondWith: (value: Promise<unknown>) => { reply = value; } });
    return reply;
  };
  for (const path of ['/api/catalog', '/api/gate', '/api/bookings/x/tickets', '/api/staff/session']) {
    for (const mode of ['cors', 'navigate']) assert.equal(answer(path, mode), undefined, path);
  }
  assert.equal(answer('/', 'navigate', 'POST'), undefined);
  assert.equal(answer('/_next/static/app.js'), undefined);
  assert.equal(await answer('/sasc-logo.webp'), 'saved /sasc-logo.webp');
  for (const path of ['/', '/scan', '/admin', '/booking/x']) assert.equal(await answer(path, 'navigate'), 'saved /offline.html', path);
});

test('both app manifests point to files that exist', () => {
  for (const [file, start] of [['app', '/'], ['scan', '/scan']]) {
    const manifest = JSON.parse(readFileSync(new URL(`../public/${file}.webmanifest`, import.meta.url), 'utf8'));
    assert.deepEqual([manifest.id, manifest.start_url, manifest.scope], [start, start, start]);
    for (const { src } of manifest.icons) assert.ok(existsSync(new URL('.' + src, root + '/')), src);
  }
});
