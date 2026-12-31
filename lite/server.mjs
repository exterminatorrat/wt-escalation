import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { networkInterfaces, hostname } from 'node:os';
import { readFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { MAP_CONFIGS, buildLayout, cleanAimPoints } from './core.mjs';
import { qrSvg } from './qr.mjs';
import { attachWsHub } from './ws.mjs';
import { createGameFeed } from './game-feed.mjs';

// The viewer deliberately relays the original game-provided page, not the
// WT-TAC replay, MCP, targeting, or map-enrichment APIs.
const allowed = new Set(['/', '/map.img', '/map_info.json', '/map_obj.json', '/indicators']);
const html = readFileSync(new URL('./viewer.html', import.meta.url));
const preview = readFileSync(new URL('./preview.html', import.meta.url));
const css = textAsset('./viewer.css', 'text/css; charset=utf-8');
const viewerScript = textAsset('./viewer.js', 'text/javascript; charset=utf-8');
const coreScript = textAsset('./core.mjs', 'text/javascript; charset=utf-8');
const previewScriptHash = createHash('sha256').update(/<script>([\s\S]*?)<\/script>/.exec(preview.toString('utf8'))[1]).digest('base64');
const clientHeaders = ['content-type', 'content-language', 'content-security-policy', 'x-frame-options'];
const COOKIE_NAME = 'wt_viewer';
const MAP_IMAGES = new Map(MAP_CONFIGS.map(config => [config.imageFile, new URL(`../assets/nt-map/${config.imageFile}`, import.meta.url)]));
const ICON_ROOT = new URL('../assets/nt-map/images/icons/', import.meta.url);
let layoutsPromise = null;

function makeAsset(data, type) {
  return { data, type, gzip: gzipSync(data), etag: `"${createHash('sha256').update(data).digest('base64url').slice(0, 24)}"` };
}

function textAsset(path, type) {
  return makeAsset(readFileSync(new URL(path, import.meta.url)), type);
}

// The mission files are about 21 MB of JSON. They are read once, one at a
// time, so live updates keep flowing while they load.
async function buildLayouts() {
  const assetDir = new URL('../assets/nt-map/', import.meta.url);
  const layouts = [];
  for (const config of MAP_CONFIGS) {
    for (const mirror of [false, true]) {
      const file = mirror ? config.mirrorFile : config.file;
      layouts.push(buildLayout(config, mirror, JSON.parse(await readFile(new URL(file, assetDir), 'utf8'))));
    }
  }
  return makeAsset(Buffer.from(JSON.stringify({ layouts })), 'application/json');
}

function loadLayouts() {
  layoutsPromise ??= buildLayouts().catch(error => { layoutsPromise = null; throw error; });
  return layoutsPromise;
}

function isPrivateIPv4(value) {
  const ip = String(value || '').replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.')) return true;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function allowPeer(req) {
  return isPrivateIPv4(req.socket?.remoteAddress);
}

function fromThisComputer(req) {
  const remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  const local = String(req.socket?.localAddress || '').replace(/^::ffff:/, '');
  return remote === '::1' || remote.startsWith('127.') || (remote !== '' && remote === local);
}

// A web page on another site can point its own domain name at this computer
// (DNS rebinding). Only IP addresses and this computer's own name are accepted.
function allowHost(req, hostName) {
  let name;
  try { name = new URL('http://' + req.headers.host).hostname.toLowerCase(); } catch { return false; }
  if (name === 'localhost' || isIP(name.replace(/^\[|\]$/g, ''))) return true;
  const own = String(hostName || '').toLowerCase();
  const short = own.split('.')[0];
  return short !== '' && [own, short, `${short}.local`, `${short}.lan`, `${short}.home`].includes(name);
}

// Browsers name the page that started a request. Anything but our own page
// may not change state or open the live connection.
function allowOrigin(req) {
  const source = req.headers.origin;
  return source === undefined || source === `http://${req.headers.host}`;
}

function classifyInterface(name) {
  const low = String(name || '').toLowerCase();
  if (['vethernet', 'wsl', 'hyper-v', 'docker', 'vmware', 'vmnet', 'virtualbox', 'vbox', 'br-', 'virbr'].some(token => low.includes(token))) return 'virtual';
  if (['radmin', 'tailscale', 'wireguard', 'wg', 'zerotier', 'hamachi', 'tun', 'tap', 'utun', 'vpn'].some(token => low.includes(token))) return 'vpn';
  return 'lan';
}

export function discoverLanAddresses(port, bindHost = '0.0.0.0') {
  const candidates = [];
  const seen = new Set();
  for (const [iface, list] of Object.entries(networkInterfaces())) {
    for (const item of list || []) {
      if (!item || item.internal) continue;
      if (item.family !== 'IPv4' && item.family !== 4) continue;
      const ip = item.address;
      if (!isPrivateIPv4(ip) || seen.has(ip)) continue;
      if (bindHost !== '0.0.0.0' && bindHost !== ip) continue;
      seen.add(ip);
      const kind = classifyInterface(iface);
      let score = kind === 'lan' ? 60 : kind === 'vpn' ? 40 : 10;
      if (ip.startsWith('192.168.')) score += 45;
      else if (ip.startsWith('10.')) score += 44;
      else score += 40;
      if (/wi-fi|wifi|wlan|ethernet|^eth|^en/i.test(iface)) score += 20;
      candidates.push({ ip, iface, kind, score, cidr: item.cidr });
    }
  }
  candidates.sort((a, b) => (b.score - a.score) || (a.ip < b.ip ? -1 : a.ip > b.ip ? 1 : 0));
  return candidates.map((item, index) => ({
    ip: item.ip,
    iface: item.iface,
    kind: item.kind,
    url: `http://${item.ip}:${port}/viewer`,
    recommended: index === 0,
    cidr: item.cidr,
  }));
}

// "192.168.1.50/24" becomes "192.168.1.0/24".
export function homeNetwork(address) {
  const [ip, bits = '24'] = String(address?.cidr || address?.ip || '').split('/');
  const prefix = Number(bits);
  if (!isPrivateIPv4(ip) || !Number.isInteger(prefix) || prefix < 8 || prefix > 32) return '';
  const value = ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
  const size = 2 ** (32 - prefix);
  const start = Math.floor(value / size) * size;
  return [24, 16, 8, 0].map(shift => Math.floor(start / 2 ** shift) % 256).join('.') + '/' + prefix;
}

// Each rule opens one port, to devices on the home network only.
function firewallCommand(platform, port, network) {
  if (platform === 'win32') {
    return `New-NetFirewallRule -DisplayName "WT-TAC Viewer LAN (TCP ${port})" -Direction Inbound -Protocol TCP -LocalPort ${port} -Profile Private -RemoteAddress LocalSubnet -Action Allow`;
  }
  if (platform === 'linux' && network) return `sudo ufw allow from ${network} to any port ${port} proto tcp`;
  if (platform === 'darwin') return `Manual firewall rule: allow incoming TCP ${port} on private networks`;
  return `Allow incoming TCP ${port} on private networks`;
}

function readCookie(req) {
  const header = req.headers.cookie;
  if (!header) return '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== COOKIE_NAME) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return ''; }
  }
  return '';
}

function sameSecret(value, secret) {
  const a = Buffer.from(String(value || ''));
  const b = Buffer.from(String(secret || ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

function authorized(req, secret) {
  const actual = Buffer.from(req.headers.authorization ?? '');
  const expected = Buffer.from('Basic ' + Buffer.from('viewer:' + secret).toString('base64'));
  if (actual.length === expected.length && timingSafeEqual(actual, expected)) return true;
  const cookie = readCookie(req);
  return cookie.length > 0 && sameSecret(cookie, secret);
}

const SAFE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function reply(res, code, data, type = 'text/plain; charset=utf-8', headers = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SAFE_HEADERS, ...headers });
  res.end(data);
}

function replyJson(res, code, value) {
  reply(res, code, JSON.stringify(value), 'application/json');
}

function notModified(req, res, headers) {
  if (!String(req.headers['if-none-match'] || '').split(/,\s*/).includes(headers.ETag)) return false;
  res.writeHead(304, headers);
  res.end();
  return true;
}

function replyAsset(req, res, asset) {
  const headers = { ...SAFE_HEADERS, ETag: asset.etag, 'Cache-Control': 'private, no-cache', Vary: 'Accept-Encoding' };
  if (notModified(req, res, headers)) return;
  const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const body = gzip ? asset.gzip : asset.data;
  if (gzip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, { ...headers, 'Content-Type': asset.type, 'Content-Length': body.length });
  res.end(body);
}

// Sends a bundled file in pieces instead of loading all of it into memory.
async function replyFile(req, res, file, type, missing) {
  let handle;
  try { handle = await open(file); } catch { reply(res, 404, missing); return; }
  try {
    const info = await handle.stat();
    const headers = {
      ...SAFE_HEADERS,
      ETag: `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`,
      'Cache-Control': 'private, max-age=3600',
    };
    if (type.startsWith('image/svg')) headers['Content-Security-Policy'] = SVG_POLICY;
    if (notModified(req, res, headers)) return;
    res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': info.size });
    await pipeline(handle.createReadStream({ autoClose: false, highWaterMark: 256 * 1024 }), res);
  } catch { res.destroy(); } finally { await handle.close(); }
}

const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

// Our pages may load only their own files. No other site can frame them.
function pageHeaders(req, scripts = "'self'", styles = "'self'") {
  return {
    'Content-Security-Policy': `default-src 'none'; script-src ${scripts}; style-src ${styles}; img-src 'self' data:; connect-src 'self' ws://${req.headers.host}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'X-Frame-Options': 'DENY',
  };
}

function enableFirewall(platform, port, network) {
  return new Promise(resolve => {
    if (platform === 'win32') {
      const ruleName = `WT-TAC Viewer LAN (TCP ${port})`;
      const inner = `if (-not (Get-NetFirewallRule -DisplayName '${ruleName}' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -DisplayName '${ruleName}' -Direction Inbound -Protocol TCP -LocalPort ${port} -Profile Private -RemoteAddress LocalSubnet -Action Allow | Out-Null } else { Set-NetFirewallRule -DisplayName '${ruleName}' -RemoteAddress LocalSubnet }`;
      const ps = `Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-Command',"${inner.replace(/"/g, '\\"')}"`;
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 90000 }, err => {
        if (err) resolve({ ok: false, firewallStatus: 'not_configured', error: 'firewall elevation cancelled or failed: ' + err.message });
        else resolve({ ok: true, firewallStatus: 'allowed' });
      });
      return;
    }
    if (platform === 'linux' && network) {
      execFile('pkexec', ['ufw', 'allow', 'from', network, 'to', 'any', 'port', String(port), 'proto', 'tcp'], { timeout: 90000 }, err => {
        if (err) resolve({ ok: false, firewallStatus: 'not_configured', error: 'firewall update failed; use the manual command shown in the modal' });
        else resolve({ ok: true, firewallStatus: 'allowed' });
      });
      return;
    }
    resolve({ ok: false, firewallStatus: 'unknown', error: 'automatic firewall setup is not available on this platform; use the manual command shown in the modal' });
  });
}

export function createViewer({
  upstream = 'http://127.0.0.1:8111',
  secret = randomBytes(12).toString('hex'),
  bindHost = '127.0.0.1',
  lanAddresses,
  platform = process.platform,
  hostName = hostname(),
  openCode = '',
} = {}) {
  const origin = new URL(upstream);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.username || origin.password) throw new Error('Upstream must be local HTTP');
  let sharedView = { version: 1, mapKey: '', view: { scale: 1, tx: 0, ty: 0 } };
  // Numbered aiming points that people place in the viewer. They stay between
  // the paired devices and never reach the game.
  let sharedAim = { mapKey: '', from: '', points: [] };
  let wsHub = null;
  let unusedOpenCode = openCode;
  const feed = createGameFeed(origin);
  const sessionCookie = `${COOKIE_NAME}=${encodeURIComponent(secret)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`;

  function networkInfo(req) {
    const port = req.socket?.localPort || 8788;
    const lanEnabled = bindHost !== '127.0.0.1' && bindHost !== '::1' && bindHost !== 'localhost';
    const addresses = lanEnabled
      ? (Array.isArray(lanAddresses) ? lanAddresses : discoverLanAddresses(port, bindHost)).map((item, index) => ({
          ip: item.ip,
          iface: item.iface || 'lan',
          kind: item.kind || 'lan',
          url: item.url || `http://${item.ip}:${port}/viewer`,
          recommended: item.recommended ?? index === 0,
          network: homeNetwork(item),
        }))
      : [];
    const localUrl = `http://127.0.0.1:${port}/viewer`;
    return {
      bindHost,
      lanEnabled,
      port,
      hostname: hostName,
      localUrl,
      primaryIp: addresses[0]?.ip || '',
      primaryUrl: addresses[0]?.url || localUrl,
      addresses,
      firewallCommand: firewallCommand(platform, port, addresses[0]?.network),
      firewallStatus: 'unknown',
      firewallCanAutoEnable: (platform === 'win32' || platform === 'linux') && fromThisComputer(req),
    };
  }

  function cleanSharedView(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const mapKey = typeof raw.mapKey === 'string' ? raw.mapKey.slice(0, 200) : '';
    const source = raw.view && typeof raw.view === 'object' ? raw.view : raw;
    const scale = Number(source.scale);
    const tx = Number(source.tx);
    const ty = Number(source.ty);
    if (![scale, tx, ty].every(Number.isFinite)) return null;
    if (scale < 1 || scale > 64 || Math.abs(tx) > 1e7 || Math.abs(ty) > 1e7) return null;
    const view = {
      scale: Math.round(scale * 1000) / 1000,
      tx: Math.round(tx * 100) / 100,
      ty: Math.round(ty * 100) / 100,
    };
    // The map point at the middle of the screen, from 0 to 1. Unlike pixel
    // offsets it means the same place on a monitor and on an iPad.
    if ([source.cx, source.cy].every(value => Number.isFinite(value) && Math.abs(value) <= 2)) {
      view.cx = Math.round(source.cx * 1e6) / 1e6;
      view.cy = Math.round(source.cy * 1e6) / 1e6;
    }
    return { mapKey, view };
  }

  function publishSharedView(next) {
    if (!next) return;
    if (next.mapKey === sharedView.mapKey &&
        ['scale', 'tx', 'ty', 'cx', 'cy'].every(key => next.view[key] === sharedView.view[key])) return;
    sharedView = { version: sharedView.version + 1, mapKey: next.mapKey, view: next.view };
    if (wsHub) wsHub.broadcast({ type: 'state_sync', payload: sharedView });
  }

  function publishSharedAim(raw) {
    const points = cleanAimPoints(raw?.points);
    if (!points || typeof raw.mapKey !== 'string' || !raw.mapKey) return;
    sharedAim = { mapKey: raw.mapKey.slice(0, 200), from: String(raw.from ?? '').slice(0, 40), points };
    if (wsHub) wsHub.broadcast({ type: 'aim_points', payload: sharedAim });
  }

  function signIn(res) {
    res.writeHead(302, { Location: '/viewer', 'Set-Cookie': sessionCookie, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end();
  }

  async function handle(req, res) {
    if (!allowPeer(req)) { reply(res, 403, 'Private LAN or loopback access only.'); return; }
    if (!allowHost(req, hostName)) { reply(res, 403, 'Open the viewer by its IP address.'); return; }
    let url;
    try { url = new URL(req.url, 'http://viewer.local'); } catch { reply(res, 400, 'Invalid URL'); return; }
    if (url.origin !== 'http://viewer.local') { reply(res, 400, 'Invalid URL'); return; }

    if (url.pathname === '/viewer' && req.method === 'GET' && url.searchParams.has('pair')) {
      const pair = url.searchParams.get('pair') || '';
      if (sameSecret(pair, secret)) { signIn(res); return; }
    }
    // The starter opens the browser on this computer with a code that works once.
    if (url.pathname === '/viewer' && req.method === 'GET' && unusedOpenCode && fromThisComputer(req) && sameSecret(url.searchParams.get('open'), unusedOpenCode)) {
      unusedOpenCode = '';
      signIn(res);
      return;
    }

    if (!authorized(req, secret)) {
      // The live page shows its own message instead of a password box.
      if (url.pathname !== '/viewer/live') res.setHeader('WWW-Authenticate', 'Basic realm="WT-TAC viewer"');
      reply(res, 401, 'Pair with the computer running WT-TAC.');
      return;
    }

    if (url.pathname === '/viewer/network/firewall') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); reply(res, 405, 'POST required'); return; }
      if (!allowOrigin(req)) { reply(res, 403, 'Use the button in the viewer.'); return; }
      if (!fromThisComputer(req)) { reply(res, 403, 'Only the computer running the viewer can change its firewall.'); return; }
      const info = networkInfo(req);
      const result = await enableFirewall(platform, info.port, info.addresses[0]?.network);
      replyJson(res, 200, result);
      return;
    }

    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); reply(res, 405, 'Read-only viewer'); return; }

    if (url.pathname === '/viewer') {
      reply(res, 200, html, 'text/html; charset=utf-8', { ...pageHeaders(req), 'Set-Cookie': sessionCookie });
      return;
    }
    if (url.pathname === '/viewer/preview') {
      reply(res, 200, preview, 'text/html; charset=utf-8', pageHeaders(req, `'sha256-${previewScriptHash}'`, "'self' 'unsafe-inline'"));
      return;
    }
    if (url.pathname === '/viewer/ui.css') { replyAsset(req, res, css); return; }
    if (url.pathname === '/viewer/viewer.js') { replyAsset(req, res, viewerScript); return; }
    if (url.pathname === '/viewer/core.js') { replyAsset(req, res, coreScript); return; }
    if (url.pathname === '/viewer/live') {
      let snapshot;
      try { snapshot = await feed.snapshot(); } catch { replyJson(res, 503, { connected: false }); return; }
      reply(res, 200, snapshot, 'application/json');
      return;
    }
    if (url.pathname === '/viewer/maps') {
      let maps;
      try { maps = await loadLayouts(); } catch { reply(res, 503, 'Static target data unavailable.'); return; }
      replyAsset(req, res, maps);
      return;
    }
    if (url.pathname === '/viewer/network') {
      replyJson(res, 200, networkInfo(req));
      return;
    }
    if (url.pathname === '/viewer/qr.svg') {
      const info = networkInfo(req);
      if (!info.lanEnabled || info.addresses.length === 0) {
        reply(res, 409, 'Start the viewer with --lan to pair a mobile device.');
        return;
      }
      const requested = url.searchParams.get('ip');
      const address = requested ? info.addresses.find(item => item.ip === requested) : info.addresses[0];
      if (!address) { reply(res, 400, 'Unknown LAN address.'); return; }
      try {
        const pairUrl = `${address.url}?pair=${encodeURIComponent(secret)}`;
        reply(res, 200, qrSvg(pairUrl), 'image/svg+xml; charset=utf-8', { 'Content-Security-Policy': SVG_POLICY });
      } catch { reply(res, 500, 'QR code unavailable.'); }
      return;
    }
    if (url.pathname.startsWith('/viewer/map-image/')) {
      const name = url.pathname.slice('/viewer/map-image/'.length);
      const file = MAP_IMAGES.get(name);
      if (!file) { reply(res, 404, 'Map image unavailable.'); return; }
      await replyFile(req, res, file, 'image/png', 'Map image unavailable.');
      return;
    }
    if (url.pathname.startsWith('/viewer/icons/')) {
      const rest = url.pathname.slice('/viewer/icons/'.length);
      const match = /^(vanilla|nato|pact|aircraft)\/([a-z0-9_]+\.svg)$/.exec(rest);
      if (!match) { reply(res, 404, 'Icon unavailable.'); return; }
      await replyFile(req, res, new URL(`${match[1]}/${match[2]}`, ICON_ROOT), 'image/svg+xml; charset=utf-8', 'Icon unavailable.');
      return;
    }
    if (url.pathname === '/viewer/preview-terrain.webp') {
      await replyFile(req, res, new URL('../assets/nt-map/topographic_map.webp', import.meta.url), 'image/webp', 'Preview terrain unavailable');
      return;
    }
    if (url.pathname === '/viewer/status') {
      try {
        const response = await fetch(new URL('/', origin), { redirect: 'error', signal: AbortSignal.timeout(1500) });
        await response.body?.cancel();
        replyJson(res, response.ok ? 200 : 503, { connected: response.ok });
      } catch { replyJson(res, 503, { connected: false }); }
      return;
    }
    if (!allowed.has(url.pathname)) { reply(res, 404, 'Not part of the map viewer'); return; }
    let game;
    try { game = await feed.read(url.pathname); } catch { reply(res, 503, 'War Thunder browser map unavailable. Return to /viewer and reconnect.'); return; }
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    for (const name of clientHeaders) {
      const value = game.headers.get(name);
      if (value) headers[name] = value;
    }
    res.writeHead(game.status, headers);
    res.end(game.body);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else reply(res, 500, 'The viewer hit a problem with this request.');
    });
  });

  wsHub = attachWsHub(server, {
    allowPeer: req => allowPeer(req) && allowHost(req, hostName) && allowOrigin(req),
    authorize: req => authorized(req, secret),
    onConnect: client => {
      wsHub.sendJson(client, { type: 'state_sync', payload: sharedView });
    },
    onMessage: (client, text) => {
      let message;
      try { message = JSON.parse(text); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (message.type === 'setView') {
        publishSharedView(cleanSharedView(message.payload));
      } else if (message.type === 'dispatch' && message.payload && (message.payload.action === 'setView' || message.payload.action === 'setCamera')) {
        publishSharedView(cleanSharedView(message.payload.payload ?? message.payload));
      } else if (message.type === 'requestSync') {
        wsHub.sendJson(client, { type: 'state_sync', payload: sharedView });
      } else if (message.type === 'setAimPoints') {
        publishSharedAim(message.payload);
      } else if (message.type === 'requestAimPoints') {
        wsHub.sendJson(client, { type: 'aim_points', payload: sharedAim });
      }
    },
  });
  server.closeWs = () => wsHub.closeAll();

  return server;
}

function openBrowser(url) {
  const [command, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
    : process.platform === 'darwin' ? ['open'] : ['xdg-open'];
  execFile(command, [...args, url], () => {});
}

async function reportGame(upstream) {
  try {
    await fetch(new URL('/map_info.json', upstream), { redirect: 'error', signal: AbortSignal.timeout(2000) }).then(response => response.body?.cancel());
    console.log('War Thunder: found its local map.');
  } catch {
    console.log(`War Thunder: not found yet. Start the game; the viewer connects by itself. To check, open ${upstream} in a browser on this computer.`);
  }
}

function main() {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error(`This needs Node.js 20 or newer (you have ${process.versions.node}). Get it from https://nodejs.org`);
  const args = process.argv.slice(2);
  let host = '127.0.0.1';
  let port = Number(process.env.PORT) || 8788;
  let openPage = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--lan' || arg === 'lan') host = '0.0.0.0';
    else if (arg === '--local-only') host = '127.0.0.1';
    else if (arg === '--open') openPage = true;
    else if (arg === '--port' && args[i + 1]) port = Number(args[++i]);
    else if (arg.startsWith('--port=')) port = Number(arg.slice(7));
    else if (!arg.startsWith('-')) host = arg;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a valid TCP port.');
  if (host !== '0.0.0.0' && host !== '127.0.0.1') {
    const local = Object.values(networkInterfaces()).flat().some(item => item?.address === host && (item.family === 'IPv4' || item.family === 4));
    if (!local || !isPrivateIPv4(host)) throw new Error('Choose --lan (private/loopback peers only), 127.0.0.1, or a specific private IPv4 address of this computer.');
  }
  const secret = randomBytes(12).toString('hex');
  const openCode = openPage ? randomBytes(12).toString('hex') : '';
  const server = createViewer({ secret, bindHost: host, openCode });
  server.on('error', error => {
    if (error.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. The viewer may already be running in another window; close that one first, or add --port 9000.`);
    else console.error('The viewer could not start: ' + error.message);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const address = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}/viewer`;
    console.log(`WT-TAC map viewer: ${address}`);
    console.log(`Sign in without typing: ${address}?pair=${secret}`);
    console.log('Username: viewer\nPassword: ' + secret);
    if (host === '0.0.0.0') {
      console.log('LAN / iPad pairing: open Mobile in the viewer header and scan the QR code.');
      if (discoverLanAddresses(port, host).length === 0) console.log('No home network found. Connect this computer to your Wi-Fi or router, then start the viewer again.');
    }
    console.log('Use a trusted private Wi-Fi network; do not expose this HTTP service publicly.');
    console.log('Keep this window open while you play. Press Ctrl+C to stop.');
    loadLayouts().catch(() => console.error('The bundled map data could not be read. Download the project again.'));
    void reportGame('http://127.0.0.1:8111');
    if (openPage) openBrowser(`${address}?open=${openCode}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
