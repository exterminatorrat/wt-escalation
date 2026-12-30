// Runs the real viewer page script on stand-in devices against a made-up game.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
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
