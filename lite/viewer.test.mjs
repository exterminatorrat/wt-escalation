// Runs the real viewer page script on stand-in devices against a made-up game.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAP_CONFIGS, boundsFromLayout, worldToNormalized } from './core.mjs';
import { createViewer } from './server.mjs';
import { startFakeGame } from './test-support/fake-game.mjs';
import { openDevice } from './test-support/device.mjs';

let game; let viewer; let url; let pc; let ipad; let target;
const cookie = 'wt_viewer=s';
const onScreen = state => state.live && state.markers.length === 1;
const listen = (server, port = 0) => new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
const stop = server => new Promise(resolve => { server.closeWs(); server.closeAllConnections(); server.close(resolve); });

before(async () => {
  game = await startFakeGame();
  // An S-300 radar with no other target near the edge of its circle to the east.
  target = game.enemies.find(item => item.label === 'S-300 · Radar' && [9.8, 10.2, 50, 150].every(meters =>
    game.enemies.every(other => other === item || Math.hypot(other.xKm - item.xKm - meters / 1000, other.zKm - item.zKm) > 0.011)));
  viewer = createViewer({ upstream: game.origin, secret: 's' });
  await listen(viewer);
  url = `http://127.0.0.1:${viewer.address().port}/viewer`;
  game.aimAt(target, 150);
  pc = openDevice({ url, cookie, width: 1920, height: 1000, dpr: 1 });
  ipad = openDevice({ url, cookie, width: 1180, height: 820, dpr: 2 });
  await Promise.all([pc.until(onScreen, 10000), ipad.until(onScreen, 10000)]);
});
after(async () => { await pc?.close(); await ipad?.close(); await stop(viewer); await game.close(); });

test('the aiming point is yellow just outside 10 m of a target and green just inside, on both devices', async () => {
  for (const [meters, green] of [[10.2, false], [9.8, true], [10.2, false], [0, true], [50, false], [150, false]]) {
    game.aimAt(target, meters);
    for (const device of [pc, ipad]) {
      const state = await device.until(now => onScreen(now) && now.markers[0].green === green);
      assert.match(state.markers[0].label, green ? /S-300 · Radar/ : /GPS marker/);
      assert.equal(state.map, 'Kamchatka');
    }
  }
});

test('the marker turns green on every Buk-M3 launcher and radar, airfield HQ-11 and S-300 radar, on all maps and mirrors', async () => {
  const kinds = [
    { unit: 'ussr_buk_m3_launcher', label: 'Buk-M3 · Launcher', count: () => 9 },
    { unit: 'ussr_buk_m3_fcs', label: 'Buk-M3 · Radar', count: () => 3 },
    { unit: 'cn_hq_11', label: 'HQ-11 · Airfield', count: map => (map === 'city' ? 10 : 12) },
    { unit: 'ussr_ai_sam_radar_5n63s', label: 'S-300 · Radar', count: () => 5 },
    { unit: 'ussr_ai_sam_radar_5n64s', label: 'S-300 · Search radar', count: () => 5 },
  ];
  await Promise.all(MAP_CONFIGS.flatMap(config => [false, true].map(async mirror => {
    const name = `${config.id}, mirror ${mirror}`;
    // Where the units stand comes straight from the mission file, not from the viewer's own target list.
    const units = JSON.parse(readFileSync(`assets/nt-map/${mirror ? config.mirrorFile : config.file}`, 'utf8'))
      .flatMap(entry => entry.units_by_era?.['rank-40-50'] ?? [])
      .map(unit => ({ ...kinds.find(kind => kind.unit === unit.name), xKm: unit.world_pos?.[0] / 1000, zKm: unit.world_pos?.[2] / 1000 }))
      .filter(unit => unit.label);
    for (const { label, count } of kinds) assert.equal(units.filter(unit => unit.label === label).length, count(config.id), `${label} on ${name}`);

    const ownGame = await startFakeGame({ map: config.id, mirror });
    const ownViewer = createViewer({ upstream: ownGame.origin, secret: 's' });
    await listen(ownViewer);
    const device = openDevice({ url: `http://127.0.0.1:${ownViewer.address().port}/viewer`, cookie });
    try {
      // One aiming point, as in a match, on one unit of each kind.
      for (const { label } of kinds) {
        const unit = units.find(item => item.label === label);
        for (const [meters, green] of [[10.2, false], [9.8, true], [0, true]]) {
          ownGame.aimAt(unit, meters);
          const state = await device.until(now => onScreen(now) && now.markers[0].green === green && (!green || now.markers[0].label.startsWith(label)), 10000);
          assert.equal(/Mirror/.test(state.mode), mirror, name);
        }
      }
      // Then a point on every one of them at once, just inside and just outside 10 m.
      ownGame.state.poi = null;
      const bounds = boundsFromLayout(ownGame.layout);
      const round = value => Math.round(value * 1e6) / 1e6;
      for (const [meters, green] of [[9.8, true], [10.2, false], [0, true]]) {
        ownGame.state.extra = units.map(unit => {
          const { x, y } = worldToNormalized(bounds, unit.xKm - meters / 1000, unit.zKm);
          return { type: 'point_of_interest', icon: 'point_of_interest', color: '#fa0C00', x: round(x), y: round(y) };
        });
        const { markers } = await device.until(now => now.live && now.markers.length === units.length && now.markers.every(marker => marker.green === green), 10000);
        if (green) markers.forEach((marker, index) => assert.ok(marker.label.startsWith(units[index].label), `${marker.label} on ${name}`));
      }
    } finally {
      await device.close();
      await stop(ownViewer);
      await ownGame.close();
    }
  })));
});

test('friendly targets never turn the marker green', async () => {
  const friendly = game.layout.targets.find(item => item.team === 2 && game.enemies.every(enemy => Math.hypot(enemy.xKm - item.xKm, enemy.zKm - item.zKm) > 1));
  const moved = ipad.markerChange(change => change.count === 1);
  game.aimAt(friendly);
  assert.equal((await moved).green, false);
});

test('Sync shows the same place on screens of different sizes, and Solo does not follow', async () => {
  game.aimAt(target, 0);
  const place = async (device, width, height) => {
    const [marker] = (await device.read()).markers;
    return [parseFloat(marker.left) - width / 2, parseFloat(marker.top) - height / 2].map(value => value / Math.min(width, height));
  };
  await ipad.until(state => state.markers[0]?.green);
  for (let i = 0; i < 5; i++) await pc.wheel({ x: 700, y: 650, deltaY: -400 });
  await pc.drag({ from: [900, 500], to: [840, 470] });
  await new Promise(resolve => setTimeout(resolve, 500));
  const [a, b] = [await place(pc, 1920, 1000), await place(ipad, 1180, 820)];
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.005, `PC ${a} and iPad ${b} should match`);
  await ipad.click('#sync-mode');
  await pc.click('#fit');
  await new Promise(resolve => setTimeout(resolve, 400));
  const solo = await place(ipad, 1180, 820);
  assert.ok(Math.hypot(b[0] - solo[0], b[1] - solo[1]) < 1e-6);
  assert.equal((await ipad.read()).sync, 'Solo');
  await ipad.click('#sync-mode');
  await pc.click('#fit');
  await ipad.until(state => state.sync === 'Sync' && state.live);
});

test('two devices on different maps do not answer each other without end', async () => {
  const other = new WebSocket(url.replace('http', 'ws').replace('/viewer', '/ws'), { headers: { Cookie: cookie } });
  await new Promise(resolve => { other.onopen = resolve; });
  let answers = 0;
  const show = scale => other.send(JSON.stringify({ type: 'setView', payload: { mapKey: 'another-map', scale, tx: 0, ty: 0 } }));
  other.onmessage = event => { if (JSON.parse(event.data).payload.mapKey !== 'another-map') { answers++; show(1 + answers / 10); } };
  show(2);
  await new Promise(resolve => setTimeout(resolve, 500));
  other.close();
  assert.ok(answers <= 4, `${answers} answers`);
});

test('a hidden viewer stops asking the game, and catches up when shown', async () => {
  await pc.hide(true);
  await ipad.hide(true);
  await new Promise(resolve => setTimeout(resolve, 400));
  const before = game.counts['/map_obj.json'];
  await new Promise(resolve => setTimeout(resolve, 800));
  assert.equal(game.counts['/map_obj.json'], before);
  game.aimAt(target, 0);
  await pc.hide(false);
  await ipad.hide(false);
  await ipad.until(state => state.live && state.markers[0]?.green);
});

test('the waiting screen says what is missing, and the map comes back by itself', async () => {
  game.state.mode = 'hangar';
  assert.match((await ipad.until(state => !state.live)).waitingTitle, /Waiting for battle/);
  game.state.mode = 'battle';
  await ipad.until(state => state.live);

  const port = viewer.address().port;
  await stop(viewer);
  assert.match((await ipad.until(state => !state.live)).waitingTitle, /reach the viewer/);
  viewer = createViewer({ upstream: game.origin, secret: 'restarted' });
  await listen(viewer, port);
  assert.match((await ipad.until(state => /Pair/.test(state.waitingTitle))).waitingCopy, /scan the new QR code/);
  await stop(viewer);
  viewer = createViewer({ upstream: game.origin, secret: 's' });
  await listen(viewer, port);
  await ipad.until(state => state.live && state.markers[0]?.green);
  await game.close();
  assert.match((await ipad.until(state => !state.live)).waitingTitle, /Waiting for War Thunder/);
});

test('the Mobile panel explains how to turn on pairing', async () => {
  await pc.click('#mobile-open');
  const state = await pc.until(now => now.modalOpen && now.warning);
  assert.match(state.warning, /Start WT-Escalation/);
  assert.equal(state.allowLanHidden, true);
});
