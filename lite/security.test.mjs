import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createViewer, homeNetwork } from './server.mjs';
import { attachWsHub } from './ws.mjs';
import { startFakeGame } from './test-support/fake-game.mjs';

const COOKIE = { Cookie: 'wt_viewer=s' };

async function start(options = {}, make = createViewer) {
  const viewer = make({ secret: 's', platform: 'plan9', hostName: 'GamingPC', ...options });
  await new Promise(resolve => viewer.listen(0, '127.0.0.1', resolve));
  const port = viewer.address().port;
  const send = (path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { ...COOKIE, ...headers } }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
  const upgrade = (headers = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/ws', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'MDEyMzQ1Njc4OWFiY2RlZg==', 'Sec-WebSocket-Version': '13', ...COOKIE, ...headers } });
    req.on('upgrade', (_res, socket) => { socket.on('error', () => {}); resolve({ status: 101, socket }); });
    req.on('response', res => { res.resume(); resolve({ status: res.statusCode }); });
    req.on('error', reject);
    req.end();
  });
  const close = () => new Promise(resolve => { viewer.closeWs?.(); viewer.closeAllConnections(); viewer.close(resolve); });
  return { port, send, upgrade, close, url: `http://127.0.0.1:${port}` };
}

test('another site’s domain name cannot be pointed at the viewer', async () => {
  const game = await startFakeGame();
  const viewer = await start({ upstream: game.origin });
  try {
    for (const host of ['evil.example', `evil.example:${viewer.port}`, '192.168.1.5.evil.example']) {
      assert.equal((await viewer.send('/map_obj.json', { headers: { Host: host } })).status, 403, host);
      assert.equal((await viewer.upgrade({ Host: host })).status, 403, host);
    }
    for (const host of [`127.0.0.1:${viewer.port}`, 'localhost', '192.168.1.5:8788', 'gamingpc', 'GamingPC.local:8788', '[::1]:8788']) {
      assert.equal((await viewer.send('/map_obj.json', { headers: { Host: host } })).status, 200, host);
    }
  } finally { await viewer.close(); await game.close(); }
});

test('other web pages cannot open the live connection or the firewall prompt', async () => {
  const viewer = await start();
  try {
    for (const origin of ['http://evil.example', `http://127.0.0.1:${viewer.port + 1}`, 'null']) {
      assert.equal((await viewer.upgrade({ Origin: origin })).status, 403, origin);
      assert.equal((await viewer.send('/viewer/network/firewall', { method: 'POST', headers: { Origin: origin } })).status, 403, origin);
    }
    const own = { Origin: viewer.url };
    const socket = await viewer.upgrade(own);
    assert.equal(socket.status, 101);
    socket.socket.destroy();
    assert.equal((await viewer.send('/viewer/network/firewall', { method: 'POST', headers: own })).status, 200);
  } finally { await viewer.close(); }
});

test('firewall commands open the port to the home network only', async () => {
  assert.equal(homeNetwork({ ip: '192.168.1.50', cidr: '192.168.1.50/24' }), '192.168.1.0/24');
  assert.equal(homeNetwork({ ip: '10.20.33.4', cidr: '10.20.33.4/20' }), '10.20.32.0/20');
  assert.equal(homeNetwork({ ip: '192.168.1.50' }), '192.168.1.0/24');
  assert.equal(homeNetwork({ ip: '8.8.8.8', cidr: '8.8.8.8/24' }), '');
  assert.equal(homeNetwork({ ip: '10.0.0.1', cidr: '10.0.0.1/0' }), '');
  const lanAddresses = [{ ip: '192.168.1.50' }];
  for (const [platform, expected] of [['win32', /-RemoteAddress LocalSubnet/], ['linux', /^sudo ufw allow from 192\.168\.1\.0\/24 to any port \d+ proto tcp$/]]) {
    const viewer = await start({ platform, bindHost: '0.0.0.0', lanAddresses });
    try { assert.match(JSON.parse((await viewer.send('/viewer/network')).body).firewallCommand, expected); } finally { await viewer.close(); }
  }
});

test('pages carry a content policy that still allows their own scripts', async () => {
  const viewer = await start();
  try {
    const page = await viewer.send('/viewer');
    const policy = page.headers['content-security-policy'];
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /script-src 'self';/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.ok(policy.includes(`connect-src 'self' ws://127.0.0.1:${viewer.port}`));
    assert.doesNotMatch(page.body, /<script(?![^>]*\bsrc=)|\son\w+=|\sstyle=/);
    const preview = await viewer.send('/viewer/preview');
    const script = /<script>([\s\S]*?)<\/script>/.exec(preview.body)[1];
    const hash = createHash('sha256').update(script).digest('base64');
    assert.ok(preview.headers['content-security-policy'].includes(`script-src 'sha256-${hash}'`));
  } finally { await viewer.close(); }
});

test('the starter’s sign-in link works once', async () => {
  const viewer = await start({ openCode: 'once' });
  const visit = code => fetch(`${viewer.url}/viewer?open=${code}`, { redirect: 'manual' });
  try {
    assert.equal((await visit('')).status, 401);
    assert.equal((await visit('wrong')).status, 401);
    const first = await visit('once');
    assert.equal(first.status, 302);
    assert.match(first.headers.get('set-cookie'), /^wt_viewer=s; Path=\/; HttpOnly; SameSite=Lax/);
    assert.equal((await visit('once')).status, 401);
  } finally { await viewer.close(); }
  const closed = await start();
  try { assert.equal((await fetch(`${closed.url}/viewer?open=`, { redirect: 'manual' })).status, 401); } finally { await closed.close(); }
});

test('the live connection limits devices and bad data, and lets go of lost devices', async () => {
  const server = createServer();
  const received = [];
  const hub = attachWsHub(server, { authorize: () => true, onMessage: (_client, text) => received.push(text), pingEveryMs: 60 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const open = headers => new Promise(resolve => {
    const req = request({ host: '127.0.0.1', port, path: '/ws', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'MDEyMzQ1Njc4OWFiY2RlZg==', 'Sec-WebSocket-Version': '13', ...headers } });
    req.on('upgrade', (_res, socket) => { socket.on('error', () => {}); socket.resume(); resolve({ status: 101, socket }); });
    req.on('response', res => { res.resume(); resolve({ status: res.statusCode }); });
    req.end();
  });
  const frame = (first, text) => Buffer.concat([Buffer.from([first, 0x80 | text.length, 0, 0, 0, 0]), Buffer.from(text)]);
  const settled = async check => { for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(check()); };
  try {
    assert.equal((await open({ 'Sec-WebSocket-Version': '8' })).status, 426);
    const good = await open();
    for (let i = 0; i < 200; i++) good.socket.write(frame(0x81, 'hi'));
    await settled(() => received.length >= 60);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(received.length <= 120, `${received.length} messages got through`);
    for (const bad of [frame(0x01, 'split'), frame(0xc1, 'extended'), frame(0x82, 'binary'), Buffer.from([0x81, 2, 65, 65])]) {
      const device = await open();
      const closed = new Promise(resolve => device.socket.on('close', resolve));
      device.socket.write(bad);
      await closed;
    }
    // Nothing here answers pings, so every device counts as lost in the end.
    await settled(() => hub.size === 0);
    const devices = [];
    for (let i = 0; i < 16; i++) devices.push(await open());
    assert.deepEqual(new Set(devices.map(device => device.status)), new Set([101]));
    assert.equal((await open()).status, 503);
    for (const device of devices) device.socket.end();
    await settled(() => hub.size === 0);
  } finally { hub.closeAll(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('a missing map file gives a clean error and the viewer keeps running', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wt-missing-'));
  try {
    mkdirSync(join(root, 'lite'));
    cpSync(fileURLToPath(new URL('.', import.meta.url)), join(root, 'lite'), { recursive: true });
    const copy = await import(pathToFileURL(join(root, 'lite/server.mjs')).href);
    const viewer = await start({}, copy.createViewer);
    try {
      for (const path of ['/viewer/map-image/map_4k.png', '/viewer/icons/vanilla/def_spaa_radar.svg', '/viewer/preview-terrain.webp']) assert.equal((await viewer.send(path)).status, 404, path);
      assert.equal((await viewer.send('/viewer/maps')).status, 503);
      assert.equal((await viewer.send('/viewer')).status, 200);
    } finally { await viewer.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('large files are reused by the browser and text is compressed', async () => {
  const viewer = await start();
  try {
    for (const path of ['/viewer/map-image/air_northern_islands_map.png', '/viewer/icons/vanilla/def_spaa_radar.svg', '/viewer/maps', '/viewer/viewer.js']) {
      const first = await fetch(viewer.url + path, { headers: COOKIE });
      const size = (await first.arrayBuffer()).byteLength;
      assert.ok(size > 0);
      const again = await fetch(viewer.url + path, { headers: { ...COOKIE, 'If-None-Match': first.headers.get('etag') } });
      assert.equal(again.status, 304, path);
    }
    const packed = await viewer.send('/viewer/maps', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(packed.headers['content-encoding'], 'gzip');
    const plain = await viewer.send('/viewer/maps');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(JSON.parse(plain.body).layouts.length, 8);
  } finally { await viewer.close(); }
});

test('several devices share one read of the game, and only ever read', async () => {
  const seen = [];
  const game = createServer((req, res) => { seen.push(`${req.method} ${req.url}`); setTimeout(() => res.end(req.url === '/map_obj.json' ? '[]' : '{"valid":true}'), 20); });
  await new Promise(resolve => game.listen(0, '127.0.0.1', resolve));
  const viewer = await start({ upstream: `http://127.0.0.1:${game.address().port}` });
  try {
    const answers = await Promise.all(Array.from({ length: 6 }, () => viewer.send('/viewer/live')));
    for (const answer of answers) assert.deepEqual(JSON.parse(answer.body), { info: { valid: true }, objects: [], indicators: { valid: true } });
    assert.deepEqual(seen.sort(), ['GET /indicators', 'GET /map_info.json', 'GET /map_obj.json']);
    assert.equal((await viewer.send('/viewer/live', { method: 'POST' })).status, 405);
    const stranger = await fetch(viewer.url + '/viewer/live');
    assert.equal(stranger.status, 401);
    assert.equal(stranger.headers.get('www-authenticate'), null);
  } finally { await viewer.close(); game.closeAllConnections(); await new Promise(resolve => game.close(resolve)); }
});
