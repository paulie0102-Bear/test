// 離線快取。發布新版時不需要修改本檔：是否有新版由檔案內容雜湊判斷。
// 只管理 Cache Storage，絕不碰 IndexedDB / localStorage。
const PREFIX = 'invest-floors-';
const META = PREFIX + 'meta';
const REQUIRED = ['./', './index.html', './manifest.json'];
const abs = u => new URL(u, self.registration.scope).href;

async function readMeta() {
  const r = await (await caches.open(META)).match(abs('__meta'));
  return r ? r.json() : {};
}
async function writeMeta(m) {
  await (await caches.open(META)).put(abs('__meta'), new Response(JSON.stringify(m)));
}

// 略過瀏覽器與 CDN 快取取得最新檔案
async function grab(url, required) {
  const r = await fetch(url + '?_=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) { if (required) throw new Error(url + ' ' + r.status); return null; }
  return { url, body: await r.arrayBuffer(), type: r.headers.get('content-type') || '' };
}

// 全部下載成功才寫入一個獨立的新快取；任何一步失敗，目前版本不受影響
async function download() {
  const files = await Promise.all(REQUIRED.map(u => grab(abs(u), true)));
  const text = f => new TextDecoder().decode(f.body);
  const icons = new Set((JSON.parse(text(files[2])).icons || []).map(i => new URL(i.src, files[2].url).href));
  const html = text(files[1]);
  ['./icon-192.png', './icon-512.png'].forEach(u => icons.add(abs(u)));
  const touch = html.match(/rel="apple-touch-icon" href="([^"]+)"/);
  if (touch) icons.add(abs(touch[1]));
  for (const u of [...icons].sort()) { const f = await grab(u, false); if (f) files.push(f); }

  const parts = await Promise.all(files.map(f => crypto.subtle.digest('SHA-256', f.body)));
  const all = new Uint8Array(parts.length * 32);
  parts.forEach((p, i) => all.set(new Uint8Array(p), i * 32));
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].slice(0, 8)
    .map(b => b.toString(16).padStart(2, '0')).join('');
  const name = PREFIX + hash;
  const meta = await readMeta();
  if (name !== meta.active) {
    const c = await caches.open(name);
    await Promise.all(files.map(f => c.put(f.url, new Response(f.body, { headers: { 'content-type': f.type } }))));
  }
  const v = html.match(/APP_VERSION\s*=\s*'([^']+)'/);
  return { name, version: v ? v[1] : '' };
}

async function cleanup(meta) {
  for (const k of await caches.keys())
    if (k.startsWith(PREFIX) && k !== META && k !== meta.active && k !== meta.pending) await caches.delete(k);
}

async function promote() {
  const m = await readMeta();
  if (m.pending && await caches.has(m.pending)) await writeMeta({ active: m.pending });
}

self.addEventListener('install', e => e.waitUntil((async () => {
  const { name } = await download();
  const m = await readMeta();
  await writeMeta(m.active ? { active: m.active, pending: name === m.active ? undefined : name } : { active: name });
  // 首次安裝或從舊版 invest-floors-v1 升級：直接啟用（沿用原本行為）
  if (!m.active) await self.skipWaiting();
})()));

// 啟用時舊版頁面都已關閉（或使用者已按下更新），此時才切換並清除舊快取
self.addEventListener('activate', e => e.waitUntil((async () => {
  await promote();
  await cleanup(await readMeta());
  await self.clients.claim();
})()));

self.addEventListener('message', e => {
  const port = e.ports[0];
  if (!port) return;
  e.waitUntil((async () => {
    try {
      if (e.data.type === 'check') {
        const { name, version } = await download();
        const m = await readMeta();
        const update = name !== m.active;
        await writeMeta({ active: m.active, pending: update ? name : undefined });
        port.postMessage({ ok: true, update, version });
      } else if (e.data.type === 'apply') {
        await promote();
        await self.skipWaiting();
        await cleanup(await readMeta());
        port.postMessage({ ok: true });
      }
    } catch (err) {
      port.postMessage({ ok: false, error: String(err) });
    }
  })());
});

// 只從目前啟用的那一份快取供應，避免新舊檔案混用
self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.searchParams.has('_')) return;
  e.respondWith((async () => {
    const { active } = await readMeta();
    if (active) {
      const c = await caches.open(active);
      const key = url.origin + url.pathname;
      const hit = await c.match(key);
      if (hit) return hit;
    }
    try { return await fetch(req); }
    catch (err) {
      // 離線時開啟其他網址，退回首頁（沿用原本行為）
      const home = req.mode === 'navigate' && active && await (await caches.open(active)).match(abs('./index.html'));
      if (home) return home;
      throw err;
    }
  })());
});
