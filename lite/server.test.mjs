import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createViewer } from './server.mjs';
import { makeQrMatrix } from './qr.mjs';
import { createServer } from 'node:http';
import { request as httpRequest } from 'node:http';
import { readFileSync } from 'node:fs';
import {
  GREEN_RADIUS_M,
  MAP_CONFIGS,
  boundsFromLayout,
  boundsFromMapInfo,
  MAX_AIM_POINTS,
  buildLayout,
  cleanAimPoints,
  findBlastHit,
  findSnapTarget,
  inferTeamFromCraft,
  matchLayout,
  nextAimNumber,
  pointToWorld,
  worldToNormalized,
} from './core.mjs';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const close = server => new Promise(resolve => { server.closeWs?.(); server.closeAllConnections(); server.close(resolve); });

function openWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'),
        'Sec-WebSocket-Version': '13',
        ...headers,
      },
    });
    req.on('response', response => {
      response.resume();
      reject(Object.assign(new Error('Unexpected HTTP ' + response.statusCode), { statusCode: response.statusCode }));
    });
    req.on('error', reject);
    req.on('upgrade', (_response, socket, head) => {
      let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      const frames = [];
      const waiters = [];
      const dispatch = () => {
        for (let wi = 0; wi < waiters.length; wi++) {
          const waiter = waiters[wi];
          const index = frames.findIndex(waiter.match);
          if (index < 0) continue;
          const frame = frames.splice(index, 1)[0];
          waiters.splice(wi, 1);
          wi--;
          clearTimeout(waiter.timer);
          waiter.resolve(frame);
        }
      };
      const parse = () => {
        while (buffer.length >= 2) {
          const opcode = buffer[0] & 0x0f;
          let length = buffer[1] & 0x7f;
          let offset = 2;
          if (length === 126) {
            if (buffer.length < 4) return;
            length = buffer.readUInt16BE(2);
            offset = 4;
          } else if (length === 127) {
            if (buffer.length < 10) return;
            length = Number(buffer.readBigUInt64BE(2));
            offset = 10;
          }
          if (buffer.length < offset + length) return;
          const payload = buffer.subarray(offset, offset + length);
          buffer = buffer.subarray(offset + length);
          if (opcode === 1) frames.push(JSON.parse(payload.toString('utf8')));
          if (opcode === 8) { socket.destroy(); return; }
          dispatch();
        }
      };
      const client = {
        socket,
        send(value) {
          const payload = Buffer.from(JSON.stringify(value));
          const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
          let header;
          if (payload.length < 126) {
            header = Buffer.from([0x81, 0x80 | payload.length]);
          } else {
            header = Buffer.alloc(4);
            header[0] = 0x81;
            header[1] = 0x80 | 126;
            header.writeUInt16BE(payload.length, 2);
          }
          const masked = Buffer.from(payload);
          for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
          socket.write(Buffer.concat([header, mask, masked]));
        },
        next(match = () => true, timeout = 2000) {
          const index = frames.findIndex(match);
          if (index >= 0) return Promise.resolve(frames.splice(index, 1)[0]);
          return new Promise((resolve, rejectPromise) => {
            const entry = { match, resolve };
            entry.timer = setTimeout(() => {
              const idx = waiters.indexOf(entry);
              if (idx >= 0) waiters.splice(idx, 1);
              rejectPromise(new Error('Timed out waiting for WebSocket message'));
            }, timeout);
            waiters.push(entry);
          });
        },
        close() { socket.destroy(); },
      };
      socket.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk]);
        parse();
      });
      parse();
      resolve(client);
    });
    req.end();
  });
}

test('paired viewer mirrors the original browser map, refuses mutations and unrelated endpoints', async () => {
  const requests = [];
  const original = createServer((req,res) => { requests.push({url:req.url, auth:req.headers.authorization}); res.setHeader('Content-Type','text/html');res.end('<html>Official game map fixture</html>'); });
  const origin = await listen(original);
  const viewer = createViewer({upstream:origin, secret:'fixture-secret'});
  const url = await listen(viewer);
  const headers = {Authorization:'Basic '+Buffer.from('viewer:fixture-secret').toString('base64')};
  try {
    assert.equal((await fetch(url+'/viewer')).status,401);
    const page = await fetch(url+'/viewer',{headers});
    assert.equal(page.status,200);
    assert.match(await page.text(), /WT-TAC/);
    const map = await fetch(url+'/',{headers});
    assert.match(await map.text(), /Official game map fixture/);
    assert.deepEqual(requests,[{url:'/',auth:undefined}]);
    assert.equal((await fetch(url+'/map_obj.json',{method:'POST',headers})).status,405);
    assert.equal((await fetch(url+'/mcp',{headers})).status,404);
    assert.equal(requests.length,1);
  } finally { await close(viewer); await close(original); }
});
test('offline service returns an honest unavailable response', async () => {
  const original = createServer();const origin = await listen(original);await close(original);
  const viewer = createViewer({upstream:origin,secret:'fixture-secret'});const url = await listen(viewer);
  const headers = {Authorization:'Basic '+Buffer.from('viewer:fixture-secret').toString('base64')};
  try { const r = await fetch(url+'/viewer/status',{headers});assert.equal(r.status,503);assert.deepEqual(await r.json(),{connected:false}); }
  finally { await close(viewer); }
});

test('design previews are isolated from live game requests', async () => {
  let upstreamRequests=0;
  const original=createServer((_req,res)=>{upstreamRequests++;res.end('game');});
  const origin=await listen(original);const viewer=createViewer({upstream:origin,secret:'fixture-secret'});const url=await listen(viewer);
  const headers={Authorization:'Basic '+Buffer.from('viewer:fixture-secret').toString('base64')};
  try {
    const response=await fetch(url+'/viewer/preview',{headers});
    assert.equal(response.status,200);
    assert.match(await response.text(), /Design preview/);
    const image=await fetch(url+'/viewer/preview-terrain.webp',{headers});
    assert.equal(image.status,200);
    assert.equal(image.headers.get('content-type'),'image/webp');
    assert.ok((await image.arrayBuffer()).byteLength>100000);
    assert.equal(upstreamRequests,0);
    assert.equal((await fetch(url+'/viewer/preview')).status,401);
    assert.equal((await fetch(url+'/viewer/preview',{headers,method:'POST'})).status,405);
  } finally { await close(viewer);await close(original); }
});

test('overview, radar and launcher previews switch only by explicit preview controls', async () => {
  const {readFileSync}=await import('node:fs'); const {runInNewContext}=await import('node:vm');
  const source=readFileSync(new URL('./preview.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  const element=(name='')=>({dataset:{state:name},hidden:name!=='overview',style:{},handlers:{},children:[],attributes:{},setAttribute(k,v){this.attributes[k]=v;},append(child){this.children.push(child);},addEventListener(k,v){this.handlers[k]=v;},click(){this.handlers.click();}});
  const buttons=['overview','radar','launcher'].map(element);
  const nodes={'#units':element(),'#gps':element('overview'),'#radar-state':element(),'#launcher-state':element(),'#scene':element(),'#zoom-in':element(),'#zoom-out':element(),'#fit':element()};
  const document={querySelector:key=>nodes[key],querySelectorAll:()=>buttons,createElement:()=>element()};
  runInNewContext(source,{document,fetch(){throw new Error('Preview must not fetch live state');}});
  assert.equal(nodes['#units'].children.length,18);
  buttons[1].click();assert.equal(nodes['#radar-state'].hidden,false);assert.equal(nodes['#launcher-state'].hidden,true);assert.equal(nodes['#gps'].hidden,true);
  buttons[2].click();assert.equal(nodes['#radar-state'].hidden,true);assert.equal(nodes['#launcher-state'].hidden,false);
  buttons[0].click();assert.equal(nodes['#gps'].hidden,false);assert.equal(nodes['#launcher-state'].hidden,true);
  nodes['#zoom-in'].click();assert.match(nodes['#scene'].style.transform,/scale\(1.25\)/);nodes['#fit'].click();assert.match(nodes['#scene'].style.transform,/scale\(1\)/);
});

test('reference map navigation opens independently without sending game data or credentials', async () => {
  const original=createServer((_req,res)=>res.end('game'));
  const origin=await listen(original);
  const viewer=createViewer({upstream:origin,secret:'fixture-secret'});
  const url=await listen(viewer);
  const headers={Authorization:'Basic '+Buffer.from('viewer:fixture-secret').toString('base64')};
  try {
    const response=await fetch(url+'/viewer',{headers});
    const page=await response.text();
    const link=page.match(/<a\b[^>]*href="https:\/\/majorlier\.github\.io\/nuclear-thunder-interactive-map\/"[^>]*>/)?.[0];
    assert.ok(link,'Expected reference map link');
    assert.match(link,/target="_blank"/);
    assert.match(link,/rel="noopener noreferrer"/);
    assert.match(page,/Reference map/);
    assert.doesNotMatch(page,/<iframe[^>]*majorlier/);
    assert.doesNotMatch(page,/fixture-secret/);
  } finally { await close(viewer);await close(original); }
});

test('native map relay returns fresh upstream content without modification', async () => {
  let frame=0;
  const original=createServer((req,res)=>{
    if(req.url==='/map.img'){res.setHeader('Content-Type','image/png');res.end(Buffer.from([137,80,78,71]));}
    else if(req.url==='/map_info.json'){res.setHeader('Content-Type','application/json');res.end('{"fixture":"map metadata"}');}
    else if(req.url==='/map_obj.json'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify([{fixture:++frame}]));}
    else if(req.url==='/indicators'){res.setHeader('Content-Type','application/json');res.end('{"valid":true,"type":"f_15ex"}');}
    else res.end('<html>Original map fixture</html>');
  });
  const origin=await listen(original);
  const viewer=createViewer({upstream:origin,secret:'fixture-secret'});
  const url=await listen(viewer);
  const headers={Authorization:'Basic '+Buffer.from('viewer:fixture-secret').toString('base64')};
  try {
    const status=await fetch(url+'/viewer/status',{headers});
    assert.equal(status.status,200);
    assert.deepEqual(await status.json(),{connected:true});
    assert.deepEqual(new Uint8Array(await (await fetch(url+'/map.img',{headers})).arrayBuffer()),new Uint8Array([137,80,78,71]));
    assert.equal(await (await fetch(url+'/map_info.json',{headers})).text(),'{"fixture":"map metadata"}');
    assert.deepEqual(await (await fetch(url+'/indicators',{headers})).json(),{valid:true,type:'f_15ex'});
    assert.equal((await fetch(url+'/indicators',{method:'POST',headers})).status,405);
    for(const fixture of [1,2]){
      const response=await fetch(url+'/map_obj.json',{headers});
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.deepEqual(await response.json(),[{fixture}]);
    }
  } finally { await close(viewer);await close(original); }
});

test('static target layouts are served read-only from bundled Majorlier map data', async () => {
  let upstreamRequests = 0;
  const original = createServer((_req, res) => { upstreamRequests++; res.end('game'); });
  const origin = await listen(original);
  const viewer = createViewer({ upstream: origin, secret: 'fixture-secret' });
  const url = await listen(viewer);
  const headers = { Authorization: 'Basic ' + Buffer.from('viewer:fixture-secret').toString('base64') };
  try {
    assert.equal((await fetch(url + '/viewer/maps')).status, 401);
    const response = await fetch(url + '/viewer/maps', { headers });
    assert.equal(response.status, 200);
    const { layouts } = await response.json();
    assert.equal(layouts.length, 8);
    for (const id of ['city', 'archipelago', 'kamchatka', 'northern_islands']) {
      for (const mirror of [false, true]) {
        assert.ok(layouts.some(layout => layout.id === id && layout.mirror === mirror));
      }
    }
    const kamchatka = layouts.find(layout => layout.id === 'kamchatka' && !layout.mirror);
    assert.ok(kamchatka.targets.some(target => target.label === 'S-300 · Radar' && target.team === 1 && target.role === 'T'));
    assert.ok(kamchatka.targets.some(target => target.label === 'S-300 · Launcher' && target.team === 1 && target.role === 'L'));
    assert.ok(kamchatka.targets.some(target => target.label === 'SAMP/T · Radar' && target.team === 2));
    const raw = JSON.parse(readFileSync('assets/nt-map/map_data_kamchatka.json', 'utf8'));
    const site = raw.find(entry => entry.name === 't1_short_sam_site_01');
    const tracker = site.units_by_era['rank-40-50'].find(unit => unit.role === 'tracker_radar');
    const radar = kamchatka.targets.find(target => target.id === 't1_short_sam_site_01:T:1');
    assert.ok(Math.abs(radar.xKm - tracker.world_pos[0] / 1000) < 1e-9);
    assert.ok(Math.abs(radar.zKm - tracker.world_pos[2] / 1000) < 1e-9);
    for (const layout of layouts) {
      for (const target of layout.targets) {
        assert.ok(target.xKm >= layout.minKm - 1 && target.xKm <= layout.minKm + layout.spanKm + 1);
        assert.ok(target.zKm >= layout.minKm - 1 && target.zKm <= layout.minKm + layout.spanKm + 1);
      }
    }
    const mirror = layouts.find(layout => layout.id === 'kamchatka' && layout.mirror);
    const mirroredRadar = mirror.targets.find(target => target.id === 't1_short_sam_site_01:T:1');
    assert.ok(Math.hypot(radar.xKm - mirroredRadar.xKm, radar.zKm - mirroredRadar.zKm) > 1);
    assert.equal((await fetch(url + '/viewer/maps', { method: 'POST', headers })).status, 405);
    assert.equal((await fetch(url + '/viewer/viewer.js')).status, 401);
    const script = await fetch(url + '/viewer/viewer.js', { headers });
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
    const core = await fetch(url + '/viewer/core.js', { headers });
    assert.equal(core.status, 200);
    assert.match(core.headers.get('content-type'), /javascript/);
    assert.equal(upstreamRequests, 0);
  } finally { await close(viewer); await close(original); }
});

test('an aiming point turns green within 10 m of a target', () => {
  const target = { xKm: 10, zKm: -20, label: 'S-300 · Radar' };
  const nearby = { xKm: 10.008, zKm: -20, label: 'S-300 · Launcher' };
  assert.equal(GREEN_RADIUS_M, 10);
  assert.equal(findBlastHit({ xKm: 10, zKm: -20 }, [target]).target, target);
  assert.equal(findBlastHit({ xKm: 10.005, zKm: -20 }, [target]).target, target);
  assert.equal(findBlastHit({ xKm: 10.0099, zKm: -20 }, [target]).target, target);
  assert.equal(findBlastHit({ xKm: 10.0101, zKm: -20 }, [target]), null);
  assert.equal(findBlastHit({ xKm: 10.1, zKm: -20 }, [target]), null);
  assert.equal(findBlastHit({ xKm: 10.002, zKm: -20 }, [target, nearby]).target, target);
  assert.equal(findBlastHit({ xKm: 10.009, zKm: -20 }, [target, nearby]).target, nearby);
  assert.equal(findBlastHit({ xKm: 0, zKm: 0 }, []), null);
});

test('live objects select the active map, mirror and team, including normalized recovery', () => {
  const layouts = [];
  for (const config of MAP_CONFIGS) {
    for (const mirror of [false, true]) {
      const file = mirror ? config.mirrorFile : config.file;
      layouts.push(buildLayout(config, mirror, JSON.parse(readFileSync('assets/nt-map/' + file, 'utf8'))));
    }
  }
  const standard = layouts.find(layout => layout.id === 'archipelago' && !layout.mirror);
  const bounds = boundsFromLayout(standard);
  const roundTrip = pointToWorld(bounds, 0.25, 0.75);
  const normalized = worldToNormalized(bounds, roundTrip.xKm, roundTrip.zKm);
  assert.ok(Math.abs(normalized.x - 0.25) < 1e-9 && Math.abs(normalized.y - 0.75) < 1e-9);
  const objects = standard.airfields.map(airfield => {
    const pos = worldToNormalized(bounds, airfield.xKm, airfield.zKm);
    return {
      type: 'airfield',
      color: airfield.team === 2 ? '#185AFF' : '#FA3200',
      icon: 'none',
      sx: pos.x - 0.002, sy: pos.y, ex: pos.x + 0.002, ey: pos.y,
    };
  });
  objects.push({ type: 'aircraft', color: '#faC81E', icon: 'Player', x: 0.5, y: 0.5 });
  objects.push({ type: 'point_of_interest', color: '#fa0C00', icon: 'point_of_interest', x: 0.5, y: 0.5 });
  const mapInfo = { valid: true, map_min: [-131072, -131072], map_max: [131072, 131072], map_generation: 7 };
  const matched = matchLayout({ bounds: boundsFromMapInfo(mapInfo), objects, layouts });
  assert.equal(matched.layout.id, 'archipelago');
  assert.equal(matched.layout.mirror, false);
  assert.equal(matched.myTeam, 2);
  const recovered = matchLayout({ bounds: null, objects, layouts });
  assert.equal(recovered.layout.id, 'archipelago');
  assert.equal(recovered.layout.mirror, false);
  assert.equal(recovered.myTeam, 2);
  const mirror = layouts.find(layout => layout.id === 'archipelago' && layout.mirror);
  const mirrorBounds = boundsFromLayout(mirror);
  const mirrorObjects = mirror.airfields.map(airfield => {
    const pos = worldToNormalized(mirrorBounds, airfield.xKm, airfield.zKm);
    return {
      type: 'airfield',
      color: airfield.team === 1 ? '#185AFF' : '#FA3200',
      icon: 'none',
      sx: pos.x - 0.002, sy: pos.y, ex: pos.x + 0.002, ey: pos.y,
    };
  });
  const mirrorMatch = matchLayout({ bounds: mirrorBounds, objects: mirrorObjects, layouts });
  assert.equal(mirrorMatch.layout.id, 'archipelago');
  assert.equal(mirrorMatch.layout.mirror, false);
  assert.equal(mirrorMatch.myTeam, 2);
  const hintedMirror = matchLayout({ bounds: mirrorBounds, objects: mirrorObjects, layouts, playerTeamHint: 1 });
  assert.equal(hintedMirror.layout.id, 'archipelago');
  assert.equal(hintedMirror.layout.mirror, true);
  assert.equal(hintedMirror.myTeam, 1);
  assert.equal(inferTeamFromCraft('f_15ex'), 2);
  assert.equal(inferTeamFromCraft('su_30sm2'), 1);
  assert.equal(inferTeamFromCraft('unknown_craft'), 0);
  assert.equal(matchLayout({ bounds: null, objects: [{ type: 'aircraft', icon: 'Player', x: 0.5, y: 0.5 }], layouts }), null);
});

test('QR pairing modal endpoints expose LAN URLs, QR SVG and cookie pairing', async () => {
  const original = createServer((_req, res) => res.end('game'));
  const origin = await listen(original);
  const addresses = [
    { ip: '192.168.1.50', iface: 'en0', kind: 'lan', recommended: true },
    { ip: '10.0.0.8', iface: 'tun0', kind: 'vpn', recommended: false },
  ];
  const viewer = createViewer({ upstream: origin, secret: 'fixture-secret', bindHost: '0.0.0.0', lanAddresses: addresses, platform: 'linux' });
  const url = await listen(viewer);
  const headers = { Authorization: 'Basic ' + Buffer.from('viewer:fixture-secret').toString('base64') };
  try {
    assert.equal((await fetch(url + '/viewer/network')).status, 401);
    const network = await (await fetch(url + '/viewer/network', { headers })).json();
    const port = Number(new URL(url).port);
    assert.equal(network.lanEnabled, true);
    assert.equal(network.port, port);
    assert.equal(network.primaryIp, '192.168.1.50');
    assert.equal(network.primaryUrl, 'http://192.168.1.50:' + port + '/viewer');
    assert.equal(network.addresses.length, 2);
    assert.equal(network.addresses[0].recommended, true);
    assert.match(network.firewallCommand, new RegExp(String(port)));
    const qr = await fetch(url + '/viewer/qr.svg?ip=192.168.1.50', { headers });
    assert.equal(qr.status, 200);
    assert.equal(qr.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
    const qrBody = await qr.text();
    assert.match(qrBody, /<svg\b/);
    assert.match(qrBody, /<path\b/);
    assert.ok(qrBody.length > 1000);
    assert.equal((await fetch(url + '/viewer/qr.svg?ip=8.8.8.8', { headers })).status, 400);
    const qrDefault = await fetch(url + '/viewer/qr.svg', { headers });
    assert.equal(qrDefault.status, 200);
    assert.equal(qrDefault.headers.get('cache-control'), 'no-store');
    const pair = await fetch(url + '/viewer?pair=fixture-secret', { redirect: 'manual' });
    assert.equal(pair.status, 302);
    assert.equal(pair.headers.get('location'), '/viewer');
    const cookie = pair.headers.get('set-cookie');
    assert.match(cookie, /wt_viewer=fixture-secret; Path=\/; HttpOnly; SameSite=Lax/);
    const cookieHeaders = { Cookie: 'wt_viewer=fixture-secret' };
    const pairedPage = await fetch(url + '/viewer', { headers: cookieHeaders });
    assert.equal(pairedPage.status, 200);
    assert.match(pairedPage.headers.get('set-cookie'), /wt_viewer=fixture-secret; Path=\/; HttpOnly; SameSite=Lax/);
    assert.equal((await fetch(url + '/map_info.json', { headers: cookieHeaders })).status, 200);
    assert.equal((await fetch(url + '/viewer?pair=wrong-secret', { redirect: 'manual' })).status, 401);
    const localViewer = createViewer({ upstream: origin, secret: 'fixture-secret' });
    const localUrl = await listen(localViewer);
    try {
      const localNetwork = await (await fetch(localUrl + '/viewer/network', { headers })).json();
      assert.equal(localNetwork.lanEnabled, false);
      assert.equal(localNetwork.addresses.length, 0);
      assert.equal((await fetch(localUrl + '/viewer/qr.svg', { headers })).status, 409);
    } finally { await close(localViewer); }
    const manualViewer = createViewer({ upstream: origin, secret: 'fixture-secret', platform: 'plan9' });
    const manualUrl = await listen(manualViewer);
    try {
      const result = await fetch(manualUrl + '/viewer/network/firewall', { method: 'POST', headers });
      assert.equal(result.status, 200);
      assert.equal((await result.json()).ok, false);
      assert.equal((await fetch(manualUrl + '/viewer/network/firewall', { headers })).status, 405);
    } finally { await close(manualViewer); }
  } finally { await close(viewer); await close(original); }
});

test('built-in QR encoder renders the pairing URL as a valid QR matrix', () => {
  const short = makeQrMatrix('http://192.168.1.50:8788/viewer?pair=0123456789abcdef01234567');
  assert.equal(short.version, 4);
  assert.equal(short.size, 33);
  assert.ok(short.mask >= 0 && short.mask <= 7);
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 7; x++) {
      const expected = x === 0 || x === 6 || y === 0 || y === 6 || (x >= 2 && x <= 4 && y >= 2 && y <= 4) ? 1 : 0;
      assert.equal(short.modules[y][x], expected);
    }
  }
  assert.equal(short.modules[7][7], 0);
  const long = makeQrMatrix('http://192.168.100.200:8788/viewer?pair=0123456789abcdef01234567');
  assert.equal(long.version, 5);
  assert.equal(long.size, 37);
});

test('WT-TAC and Majorlier map artwork plus icons are served read-only', async () => {
  let upstreamRequests = 0;
  const original = createServer((_req, res) => { upstreamRequests++; res.end('game'); });
  const origin = await listen(original);
  const viewer = createViewer({ upstream: origin, secret: 'fixture-secret' });
  const url = await listen(viewer);
  const headers = { Authorization: 'Basic ' + Buffer.from('viewer:fixture-secret').toString('base64') };
  try {
    const { layouts } = await (await fetch(url + '/viewer/maps', { headers })).json();
    const imageUrls = new Map(layouts.map(layout => [layout.id, layout.imageUrl]));
    assert.equal(imageUrls.get('city'), '/viewer/map-image/air_south_eastern_city_map.png');
    assert.equal(imageUrls.get('archipelago'), '/viewer/map-image/map_4k.png');
    assert.equal(imageUrls.get('kamchatka'), '/viewer/map-image/air_kamchatka_map.png');
    assert.equal(imageUrls.get('northern_islands'), '/viewer/map-image/air_northern_islands_map.png');
    assert.equal((await fetch(url + '/viewer/map-image/map_4k.png')).status, 401);
    const mapImage = await fetch(url + '/viewer/map-image/map_4k.png', { headers });
    assert.equal(mapImage.status, 200);
    assert.equal(mapImage.headers.get('content-type'), 'image/png');
    assert.ok((await mapImage.arrayBuffer()).byteLength > 100000);
    assert.equal((await fetch(url + '/viewer/map-image/unknown.png', { headers })).status, 404);
    assert.equal((await fetch(url + '/viewer/map-image/map_4k.png', { method: 'POST', headers })).status, 405);
    assert.equal((await fetch(url + '/viewer/icons/nato/def_nato_enemy_sam_radar.svg')).status, 401);
    const icon = await fetch(url + '/viewer/icons/nato/def_nato_enemy_sam_radar.svg', { headers });
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
    assert.match(await icon.text(), /<svg\b/);
    assert.equal((await fetch(url + '/viewer/icons/vanilla/def_spaa_radar.svg', { headers })).status, 200);
    assert.equal((await fetch(url + '/viewer/icons/../server.mjs', { headers })).status, 404);
    assert.equal((await fetch(url + '/viewer/icons/nato/def_nato_enemy_sam_radar.svg', { method: 'POST', headers })).status, 405);
    assert.equal(upstreamRequests, 0);
  } finally { await close(viewer); await close(original); }
});

test('WebSocket state sync mirrors view changes across paired clients', async () => {
  const original = createServer((_req, res) => res.end('game'));
  const origin = await listen(original);
  const viewer = createViewer({ upstream: origin, secret: 'fixture-secret' });
  const url = await listen(viewer);
  const headers = { Authorization: 'Basic ' + Buffer.from('viewer:fixture-secret').toString('base64') };
  const wsUrl = url.replace('http://', 'ws://') + '/ws';
  let a;
  let b;
  let paired;
  try {
    await assert.rejects(openWs(wsUrl), error => error.statusCode === 401);
    a = await openWs(wsUrl, headers);
    const first = await a.next(message => message.type === 'state_sync');
    assert.deepEqual(first.payload, { version: 1, mapKey: '', view: { scale: 1, tx: 0, ty: 0 } });
    b = await openWs(wsUrl, headers);
    const initialB = await b.next(message => message.type === 'state_sync');
    assert.equal(initialB.payload.version, 1);
    a.send({ type: 'setView', payload: { mapKey: 'map-a', scale: 2.5, tx: 120, ty: -45 } });
    const syncA = await a.next(message => message.type === 'state_sync' && message.payload.mapKey === 'map-a');
    const syncB = await b.next(message => message.type === 'state_sync' && message.payload.mapKey === 'map-a');
    assert.deepEqual(syncA.payload, { version: 2, mapKey: 'map-a', view: { scale: 2.5, tx: 120, ty: -45 } });
    assert.deepEqual(syncB.payload, syncA.payload);
    a.send({ type: 'setView', payload: { mapKey: 'bad', scale: 999, tx: 0, ty: 0 } });
    a.send({ type: 'setView', payload: { mapKey: 'bad-2', scale: 2, tx: 'x', ty: 0 } });
    b.send({ type: 'setView', payload: { mapKey: 'map-a', scale: 4, tx: -10, ty: 30 } });
    const syncNext = await a.next(message => message.type === 'state_sync' && message.payload.view.scale === 4);
    assert.equal(syncNext.payload.version, 3);
    assert.deepEqual(syncNext.payload.view, { scale: 4, tx: -10, ty: 30 });
    paired = await openWs(wsUrl, { Cookie: 'wt_viewer=fixture-secret' });
    const pairedInitial = await paired.next(message => message.type === 'state_sync');
    assert.equal(pairedInitial.payload.version, 3);
    paired.send({ type: 'requestSync' });
    const requested = await paired.next(message => message.type === 'state_sync');
    assert.deepEqual(requested.payload, { version: 3, mapKey: 'map-a', view: { scale: 4, tx: -10, ty: 30 } });

    // Aiming points reach every device, malformed ones reach none, and a device that joins later can ask for them.
    a.send({ type: 'setAimPoints', payload: { mapKey: 'map-a', from: 'device-a', points: 'none' } });
    a.send({ type: 'setAimPoints', payload: { from: 'device-a', points: [{ n: 7, x: 0.1, y: 0.1 }] } });
    a.send({ type: 'setAimPoints', payload: { mapKey: 'map-a', from: 'device-a', points: [{ n: 1, x: 0.25, y: 0.5 }, { n: 0, x: 2, y: 0 }] } });
    const shared = { mapKey: 'map-a', from: 'device-a', points: [{ n: 1, x: 0.25, y: 0.5 }] };
    assert.deepEqual((await b.next(message => message.type === 'aim_points')).payload, shared);
    await paired.next(message => message.type === 'aim_points');
    paired.send({ type: 'requestAimPoints' });
    assert.deepEqual((await paired.next(message => message.type === 'aim_points')).payload, shared);
  } finally {
    a?.close();
    b?.close();
    paired?.close();
    await close(viewer);
    await close(original);
  }
});

test('Buk-M3 launchers and radars and the airfield HQ-11s turn green on every map and mirror', () => {
  for (const config of MAP_CONFIGS) {
    for (const mirror of [false, true]) {
      const entries = JSON.parse(readFileSync('assets/nt-map/' + (mirror ? config.mirrorFile : config.file), 'utf8'));
      const layout = buildLayout(config, mirror, entries);
      const listed = (name, categories) => entries.filter(entry => categories(entry.category)).flatMap(entry => entry.units_by_era?.['rank-40-50'] ?? [])
        .filter(unit => name.test(unit.name)).map(unit => ({ xKm: unit.world_pos[0] / 1000, zKm: unit.world_pos[2] / 1000 }));
      const units = [
        ['Buk-M3 · Launcher', listed(/^ussr_buk_m3_launcher$/, category => category !== 'airfield'), 9],
        ['Buk-M3 · Radar', listed(/^ussr_buk_m3_fcs$/, category => category !== 'airfield'), 3],
        ['HQ-11 · Airfield', listed(/^cn_hq_11$/, category => category === 'airfield'), config.id === 'city' ? 10 : 12],
      ];
      for (const [label, positions, count] of units) {
        assert.equal(positions.length, count, `${label} on ${layout.id}, mirror ${mirror}`);
        for (const position of positions) {
          const enemies = layout.targets.filter(target => target.team === 1);
          assert.equal(findBlastHit(position, enemies)?.target.label, label);
          assert.equal(findBlastHit({ xKm: position.xKm + 0.0098, zKm: position.zKm }, enemies)?.target.label, label);
          assert.equal(findBlastHit(position, layout.targets.filter(target => target.team === 2)), null);
        }
      }
      // Each HQ-11 can be told apart, and nothing else at an airfield is a target.
      assert.equal(new Set(layout.targets.map(target => target.id)).size, layout.targets.length);
      assert.deepEqual([...new Set(layout.targets.filter(target => target.airfield).map(target => target.system))], ['HQ-11']);
    }
  }
});

test('a dragged aiming point locks onto the nearest free target in reach', () => {
  const [a, b] = [{ id: 'a', xKm: 0, zKm: 0 }, { id: 'b', xKm: 0.1, zKm: 0 }];
  assert.equal(findSnapTarget({ xKm: 0.01, zKm: 0 }, [a, b], 200), a);
  assert.equal(findSnapTarget({ xKm: 0.01, zKm: 0 }, [a, b], 200, new Set(['a'])), b);
  assert.equal(findSnapTarget({ xKm: 0.01, zKm: 0 }, [a, b], 50, new Set(['a'])), a);
  assert.equal(findSnapTarget({ xKm: 0.3, zKm: 0 }, [a, b], 50), null);
});

test('aiming points get the lowest free number, and bad ones are dropped', () => {
  assert.equal(nextAimNumber([]), 0);
  assert.equal(nextAimNumber([{ n: 0 }, { n: 2 }]), 1);
  assert.equal(nextAimNumber(Array.from({ length: MAX_AIM_POINTS }, (_, n) => ({ n }))), -1);
  assert.equal(cleanAimPoints('x'), null);
  assert.deepEqual(cleanAimPoints([
    { n: 2, x: 0.5, y: 0.123456789 }, { n: 0, x: 0, y: 1 }, { n: 0, x: 0.4, y: 0.4 }, null, 'x', { n: -1, x: 0, y: 0 }, { n: 1.5, x: 0, y: 0 },
    { n: MAX_AIM_POINTS, x: 0, y: 0 }, { n: 3, x: 1.1, y: 0 }, { n: 4, x: '0.5', y: 0 }, { n: 5, x: NaN, y: 0 },
  ]), [{ n: 0, x: 0, y: 1 }, { n: 2, x: 0.5, y: 0.1234568 }]);
});
