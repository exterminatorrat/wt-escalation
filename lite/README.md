# WT-TAC · Monochrome map viewer (prototype)

A separate, dependency-free Node.js viewer for the game's own local browser map. It does not run the full WT-TAC server, replay scanner, MCP, 3D engine, or analytics. It does not change game inputs or infer hidden positions, and the existing upstream code remains untouched.

## Live map and target overlay

- The server relays only read-only GET requests for the native game endpoints: `/`, `/map.img`, `/map_info.json`, `/map_obj.json`, and `/indicators` (vehicle type only, used to disambiguate faction and mirrored layouts). Writes, agent endpoints, and unrelated APIs are rejected. It never sends game inputs or automates any action.
- For Nuclear Escalation maps, the viewer uses the bundled WT-TAC / Majorlier 4096×4096 map artwork (`assets/nt-map/map_4k.png`, `air_south_eastern_city_map.png`, `air_kamchatka_map.png`, `air_northern_islands_map.png`) and Majorlier's role icons (`assets/nt-map/images/icons/`), while keeping `/map.img` as the fallback for non-Nuclear-Escalation live maps. Live objects come from `/map_obj.json`; static target locations come from the bundled Majorlier mission data (`map_data_*.json`). Targets include SAM radar/launcher/SHORAD sub-units, AEW radars, and bases for all four maps and their standard/mirrored layouts.
- The yellow `point_of_interest` GPS marker turns green with the target label when it is within **100 m** of a target: the AGM-154A1 JSOW effective destruction radius against unarmored targets in War Thunder weapon data (87.1 kg Comp. H6, 117.59 kg TNT equivalent). A direct 1:1 hit is not required. The matched target gets a green blast-radius ring when zoomed in enough to show it; outside 100 m the marker stays yellow.
- Map, mirror, and team detection use the live airfields/objects plus the `/indicators` faction hint. If `/map_info.json` returns `valid:false` mid-match, bounds are recovered from the matched Majorlier layout using normalized `/map_obj.json` coordinates.

## Mobile pairing and WebSocket mirror sync

- Open **Mobile** in the viewer header to show the pairing modal. It discovers private LAN IPv4 addresses, renders an offline QR code for `http://<PC-IP>:<port>/viewer?pair=<token>`, lists alternate interface addresses, and shows the OS firewall command with a copy button. **Allow LAN** requests the private-network firewall rule on Windows/Linux when the OS permits it; otherwise use the shown manual command.
- Scanning the QR on an iPad or phone opens the viewer, sets an HttpOnly pairing cookie, and redirects to the live map without typing the printed Basic-auth password. The QR URL is only generated when the server is started for LAN use.
- The viewer connects to `/ws` (dependency-free RFC 6455 WebSocket hub) and exchanges `state_sync` view updates. **Sync** mirrors pan/zoom/map view live between the PC and paired devices; **Solo** keeps that device independent. This is display-only mirroring of camera/view state, not game control.
- **Sync/Solo is stored per device** in `localStorage` with a long-lived cookie fallback (`wt_viewer_sync`), so an iPad keeps its chosen mode after reload, sleep/wake, or WebSocket reconnect. Reconnecting clients immediately request the current shared view when in Sync mode.
- Pairing cookies are HttpOnly and scoped to the server's random per-start token (up to 7 days while that server stays running); the Basic-auth username/password printed at startup still works for manual browser/curl access.

## Official War Thunder Assistant QR vs. viewer pairing

The QR shown in the **Mobile pairing** modal is WT-TAC's own pairing code for `http://<PC-IP>:<port>/viewer?pair=<token>`. It is **not** War Thunder's official “Show QR for Assistant” code and it opens this viewer, not the official WT Assistant app.

The game's official QR is created inside the signed-in War Thunder client by `gui.vromfs.bin_u/scripts/assistantmapqr.nut` and `wtassistantdeeplink.nut`: it calls the native `startAssistantMapSession` (or `getAssistantMapSessionInfo`) and encodes a `warthunder.com/<lang>/loginQR/` URL containing a Gaijin SSO short token plus the session's `host`, `port`, and `enettoken` with `stat=TACTICAL_MAP`. The native session token and SSO token are only produced by the game client and are not exposed by the read-only `127.0.0.1:8111` HTTP endpoints used here. Consequently this viewer cannot generate, proxy, or impersonate the official Assistant QR, and does not attempt to reverse-engineer or replay its session transport. Use **Show QR for Assistant** on the War Thunder spawn screen or in Settings with the official WT Assistant app (Tactical Map section) for that flow; use the viewer pairing QR (or the printed URL) for this viewer.

## Try on a trusted private network

Requires Node.js 20 or later. On the computer running War Thunder:

- `node lite/server.mjs` opens the viewer on loopback only.
- For QR pairing on the same trusted Wi-Fi, run `node lite/server.mjs --lan` (binds private/loopback peers only; non-private peers are rejected) or bind one interface with `node lite/server.mjs <your PC's private IPv4 address>`. Open the printed viewer URL on the PC, click **Mobile**, and scan the QR with the iPad camera. Use the printed Basic-auth username and password if Safari asks for manual authentication.
- Do not port-forward this service or run it on a shared/public network: the local HTTP connection is not encrypted.
- Open War Thunder and check that its native map endpoints are reachable. The viewer uses the original map image and object feeds directly; the header's Open map link opens the native page in its own tab. If the game's native page requires additional static assets that are not relayed, the main live viewer still renders from the allowed map endpoints.

## Independent reference map

Use **Reference map** in the live viewer header to open [Majorlier’s interactive Nuclear Escalation map](https://majorlier.github.io/nuclear-thunder-interactive-map/) in a separate browser tab. It is the original reference website, not a copied or combined dataset; the two tabs do not exchange positions or gameplay state. It requires internet access. The native game map remains the live source, while the bundled Majorlier mission data supplies the static target overlay.

## Design preview

The read-only viewer shell follows the approved [Paper design](https://app.paper.design/file/01MB2M2G64TCSEDPC9AP3QK7W9/Pa1/a26). Open `/viewer/preview` on the same authenticated local server for the three illustrative states (Overview, Radar, Launcher). Its map artwork is the Majorlier asset already included in WT-TAC, and the symbols are fixed illustrative layout fixtures. Preview controls only pan and zoom the visual fixture; it makes no live game requests and does not evaluate marker/target overlap.

## Verification

`node --test lite/server.test.mjs` runs 13 tests covering authorization, original relay content, rejection of writes and MCP, offline status, reference-link isolation, preview isolation, static target extraction from the bundled Majorlier data for every map and mirror, the 100 m AGM-154A1 JSOW kill radius, map/mirror/team matching including normalized `valid:false` recovery, LAN/QR pairing and cookie authentication, the built-in QR matrix, map artwork and icon serving, and WebSocket view-state broadcast including reconnect state requests.

A headless-browser check against a synthetic native-map fixture verified Majorlier map artwork and icon loading, canvas and live-object rendering, the yellow GPS marker, green selection inside the JSOW radius (50 m) and yellow outside it (150 m), wheel/buttons/mouse-drag and touch pinch/pan, normalized recovery, disconnect/reconnect recovery, the Mobile pairing modal and QR image, cookie pairing via the scan URL, and live PC↔paired-iPad WebSocket mirror sync including Solo/Sync switching. That run used iPad-sized Chromium viewports with touch emulation, not a live War Thunder client or real iPad Safari. Real game-map rendering against a running War Thunder client, physical iPad Safari, and OS firewall elevation prompts remain unverified here, and this is not a guarantee of Gaijin approval.

[Gaijin's guidance](https://forum.warthunder.com/t/custom-localhost-map-for-air-sim/331827/8) permits ordinary localhost displays that do not act as ESP. The original repository's automatic precision alignment feature is not included in this separate prototype or certified by Gaijin.
