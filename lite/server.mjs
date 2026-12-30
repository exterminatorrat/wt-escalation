import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { networkInterfaces, hostname } from 'node:os';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { MAP_CONFIGS, buildLayout } from './core.mjs';
import { qrSvg } from './qr.mjs';
import { attachWsHub } from './ws.mjs';

// The viewer deliberately relays the original game-provided page, not the
// WT-TAC replay, MCP, targeting, or map-enrichment APIs.
const allowed = new Set(['/', '/map.img', '/map_info.json', '/map_obj.json', '/indicators']);
const html = readFileSync(new URL('./viewer.html', import.meta.url));
const preview = readFileSync(new URL('./preview.html', import.meta.url));
const css = readFileSync(new URL('./viewer.css', import.meta.url));
const viewerScript = readFileSync(new URL('./viewer.js', import.meta.url));
const coreScript = readFileSync(new URL('./core.mjs', import.meta.url));
const clientHeaders = ['content-type', 'content-language', 'content-security-policy', 'x-frame-options'];
const COOKIE_NAME = 'wt_viewer';
const MAP_IMAGES = new Map(MAP_CONFIGS.map(config => [config.imageFile, new URL(`../assets/nt-map/${config.imageFile}`, import.meta.url)]));
const ICON_ROOT = new URL('../assets/nt-map/images/icons/', import.meta.url);
let layoutsCache = null;

function loadLayouts() {
  if (layoutsCache) return layoutsCache;
  const assetDir = new URL('../assets/nt-map/', import.meta.url);
  const layouts = [];
  for (const config of MAP_CONFIGS) {
    for (const mirror of [false, true]) {
      const file = mirror ? config.mirrorFile : config.file;
      const entries = JSON.parse(readFileSync(new URL(file, assetDir), 'utf8'));
      layouts.push(buildLayout(config, mirror, entries));
    }
  }
  layoutsCache = layouts;
  return layoutsCache;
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
      candidates.push({ ip, iface, kind, score });
    }
  }
  candidates.sort((a, b) => (b.score - a.score) || (a.ip < b.ip ? -1 : a.ip > b.ip ? 1 : 0));
  return candidates.map((item, index) => ({
    ip: item.ip,
    iface: item.iface,
    kind: item.kind,
    url: `http://${item.ip}:${port}/viewer`,
    recommended: index === 0,
  }));
}

function firewallCommand(platform, port) {
  if (platform === 'win32') {
    return `New-NetFirewallRule -DisplayName "WT-TAC Viewer LAN (TCP ${port})" -Direction Inbound -Protocol TCP -LocalPort ${port} -Profile Private -Action Allow`;
  }
  if (platform === 'linux') return `sudo ufw allow ${port}/tcp`;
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

function reply(res, code, data, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(data);
}

function replyJson(res, code, value) {
  reply(res, code, JSON.stringify(value), 'application/json');
}

function enableFirewall(platform, port) {
  return new Promise(resolve => {
    if (platform === 'win32') {
      const ruleName = `WT-TAC Viewer LAN (TCP ${port})`;
      const inner = `if (-not (Get-NetFirewallRule -DisplayName '${ruleName}' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -DisplayName '${ruleName}' -Direction Inbound -Protocol TCP -LocalPort ${port} -Profile Private -Action Allow | Out-Null }`;
      const ps = `Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-Command',"${inner.replace(/"/g, '\\"')}"`;
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 90000 }, err => {
        if (err) resolve({ ok: false, firewallStatus: 'not_configured', error: 'firewall elevation cancelled or failed: ' + err.message });
        else resolve({ ok: true, firewallStatus: 'allowed' });
      });
      return;
    }
    if (platform === 'linux') {
      execFile('pkexec', ['ufw', 'allow', `${port}/tcp`], { timeout: 90000 }, err => {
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
} = {}) {
  const origin = new URL(upstream);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.username || origin.password) throw new Error('Upstream must be local HTTP');
  let sharedView = { version: 1, mapKey: '', view: { scale: 1, tx: 0, ty: 0 } };
  let wsHub = null;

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
      firewallCommand: firewallCommand(platform, port),
      firewallStatus: 'unknown',
      firewallCanAutoEnable: platform === 'win32' || platform === 'linux',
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
    return {
      mapKey,
      view: {
        scale: Math.round(scale * 1000) / 1000,
        tx: Math.round(tx * 100) / 100,
        ty: Math.round(ty * 100) / 100,
      },
    };
  }

  function publishSharedView(next) {
    if (!next) return;
    if (next.mapKey === sharedView.mapKey &&
        next.view.scale === sharedView.view.scale &&
        next.view.tx === sharedView.view.tx &&
        next.view.ty === sharedView.view.ty) return;
    sharedView = { version: sharedView.version + 1, mapKey: next.mapKey, view: next.view };
    if (wsHub) wsHub.broadcast({ type: 'state_sync', payload: sharedView });
  }

  const server = createServer(async (req, res) => {
    if (!allowPeer(req)) { reply(res, 403, 'Private LAN or loopback access only.'); return; }
    let url;
    try { url = new URL(req.url, 'http://viewer.local'); } catch { reply(res, 400, 'Invalid URL'); return; }
    if (url.origin !== 'http://viewer.local') { reply(res, 400, 'Invalid URL'); return; }

    if (url.pathname === '/viewer' && req.method === 'GET' && url.searchParams.has('pair')) {
      const pair = url.searchParams.get('pair') || '';
      if (sameSecret(pair, secret)) {
        res.writeHead(302, {
          Location: '/viewer',
          'Set-Cookie': `${COOKIE_NAME}=${encodeURIComponent(secret)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        });
        res.end();
        return;
      }
    }

    if (!authorized(req, secret)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="WT-TAC viewer"');
      reply(res, 401, 'Pair with the computer running WT-TAC.');
      return;
    }

    if (url.pathname === '/viewer/network/firewall') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); reply(res, 405, 'POST required'); return; }
      const port = req.socket?.localPort || 8788;
      const result = await enableFirewall(platform, port);
      replyJson(res, 200, result);
      return;
    }

    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); reply(res, 405, 'Read-only viewer'); return; }

    if (url.pathname === '/viewer') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Set-Cookie': `${COOKIE_NAME}=${encodeURIComponent(secret)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
      });
      res.end(html);
      return;
    }
    if (url.pathname === '/viewer/preview') { reply(res, 200, preview, 'text/html; charset=utf-8'); return; }
    if (url.pathname === '/viewer/ui.css') { reply(res, 200, css, 'text/css; charset=utf-8'); return; }
    if (url.pathname === '/viewer/viewer.js') { reply(res, 200, viewerScript, 'text/javascript; charset=utf-8'); return; }
    if (url.pathname === '/viewer/core.js') { reply(res, 200, coreScript, 'text/javascript; charset=utf-8'); return; }
    if (url.pathname === '/viewer/maps') {
      try { replyJson(res, 200, { layouts: loadLayouts() }); }
      catch { reply(res, 503, 'Static target data unavailable.'); }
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
        reply(res, 200, qrSvg(pairUrl), 'image/svg+xml; charset=utf-8');
      } catch { reply(res, 500, 'QR code unavailable.'); }
      return;
    }
    if (url.pathname.startsWith('/viewer/map-image/')) {
      const name = url.pathname.slice('/viewer/map-image/'.length);
      const file = MAP_IMAGES.get(name);
      if (!file) { reply(res, 404, 'Map image unavailable.'); return; }
      try {
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(readFileSync(file));
      } catch { reply(res, 404, 'Map image unavailable.'); }
      return;
    }
    if (url.pathname.startsWith('/viewer/icons/')) {
      const rest = url.pathname.slice('/viewer/icons/'.length);
      const match = /^(vanilla|nato|pact|aircraft)\/([a-z0-9_]+\.svg)$/.exec(rest);
      if (!match) { reply(res, 404, 'Icon unavailable.'); return; }
      try {
        const icon = readFileSync(new URL(`${match[1]}/${match[2]}`, ICON_ROOT));
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(icon);
      } catch { reply(res, 404, 'Icon unavailable.'); }
      return;
    }
    if (url.pathname === '/viewer/preview-terrain.webp') {
      try {
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(readFileSync(new URL('../assets/nt-map/topographic_map.webp', import.meta.url)));
      } catch { reply(res, 404, 'Preview terrain unavailable'); }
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
    try {
      const response = await fetch(new URL(url.pathname, origin), { redirect: 'error', signal: AbortSignal.timeout(4000) });
      const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      for (const name of clientHeaders) {
        const value = response.headers.get(name);
        if (value) headers[name] = value;
      }
      res.writeHead(response.status, headers);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch { reply(res, 503, 'War Thunder browser map unavailable. Return to /viewer and reconnect.'); }
  });

  wsHub = attachWsHub(server, {
    allowPeer,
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
      }
    },
  });
  server.closeWs = () => wsHub.closeAll();

  return server;
}

function main() {
  const args = process.argv.slice(2);
  let host = '127.0.0.1';
  let port = Number(process.env.PORT) || 8788;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--lan' || arg === 'lan') host = '0.0.0.0';
    else if (arg === '--local-only') host = '127.0.0.1';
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
  const server = createViewer({ secret, bindHost: host });
  server.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    console.log(`WT-TAC map viewer: http://${displayHost}:${port}/viewer`);
    console.log('Username: viewer\nPassword: ' + secret);
    if (host === '0.0.0.0') console.log('LAN / iPad pairing: open Mobile in the viewer header and scan the QR code.');
    console.log('Use a trusted private Wi-Fi network; do not expose this HTTP service publicly.');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
