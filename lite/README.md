# How the viewer works

Technical notes for the viewer in this folder. For setup and use, see the [main README](../README.md).

The server is plain Node.js 20+ with no packages to install. It reads the game's local map service, serves the viewer page, and passes view changes and numbered aiming points between paired devices.

## Starting it by hand

| Command | What it does |
| --- | --- |
| `node lite/server.mjs` | This computer only |
| `node lite/server.mjs --lan` | Also for devices on your home network |
| `node lite/server.mjs --lan --open` | The same, and opens the browser signed in (what the starters run) |
| `node lite/server.mjs <private IPv4>` | One network interface only |
| `--port 9000` | Another port (8788 by default) |

The window prints a user name (`viewer`), a password that changes on every start, and a sign-in link.

## Live data

- The server only sends `GET` requests to `127.0.0.1:8111`, for `/`, `/map.img`, `/map_info.json`, `/map_obj.json` and `/indicators` (aircraft type, to tell your side). It refuses every other path and method.
- `/viewer/live` gives the viewer one combined snapshot. Devices that ask at the same moment share one read of the game. Positions are at most 150 ms old when they leave the server, map information 1 s and aircraft type 2 s.
- The page asks four times a second and stops while it is hidden.
- If `/map_info.json` returns `valid:false` during a match, the map's edges are worked out from the matched mission layout.

## Targets and the green marker

- Target positions come from the mission files in `assets/nt-map` (`map_data_*.json`), for four maps and their mirrored versions. They are fixed starting positions. The game's feed doesn't say whether a target is still alive.
- The marker (`point_of_interest` in the feed) turns green within `GREEN_RADIUS_M`, 10 m, of an enemy target. The closest target wins. Until your side is known, targets of both sides count. Targets on the same side are never closer than 76 m to each other.
- At airfields only the HQ-11s are targets: 12 on each map, 10 on South Eastern City, all on one side. They don't take part in recognising the map.
- If the feed holds more than one `point_of_interest`, each gets its own marker, numbered from 0 in the order of the feed. Two other projects report only the current one in their recordings ([one](https://github.com/n0-0one/Nuclear-Escalation-map-with-localhost/blob/main/docs/limitations.md), [two](https://github.com/A-common-Chinese/WarThunder-8111-HUD)). It is not confirmed with this viewer in a match.
- 10 m is about 4 px on an iPad at full zoom, so the ring around a hit target is drawn at least 16 px in radius. The color follows the real distance, not the ring.

### How precise 10 m is

**The feed.** Published samples of `/map_obj.json` give `x` and `y` with up to six decimals ([one](https://github.com/lucasvmx/WarThunder-localhost-documentation/blob/master/MapObjects/MapObjects.md), [two](https://github.com/NolanMullins/wt-modern-8111/blob/main/docs/localhost-8111-api.md)). A recording of an aiming point in [WarThunder-8111-HUD](https://github.com/A-common-Chinese/WarThunder-8111-HUD) has six decimals too.

| Map | Width | One step of the sixth decimal |
| --- | --- | --- |
| South Eastern City, Kamchatka | 131.072 km | 0.13 m |
| Archipelago, Northern Islands | 262.144 km | 0.26 m |

**The target positions.** The distance from a target's position to the nearest unit or building listed at its site, in the bundled files for all four maps and their mirrors:

| Target | Distance | Why |
| --- | --- | --- |
| SAM radars and launchers, ranks 37 and up | 0 m | The layout for the highest ranks is used. |
| The same, below rank 37 | 0 to 137 m | Sites have other layouts there. Depending on the rank, 10 to 31 of the 84 on a map are more than 10 m off. |
| Buk-M3 launchers and radars | 0 m | Listed for ranks 40 and up. At lower ranks other SAMs stand on the same spots, except ranks 28 to 30, where they are up to 137 m off. |
| HQ-11s at airfields | 0 m | Listed for ranks 37 and up. At lower ranks an Osa, Strela-10 or ZSU-23-4 stands on the same spot. |
| Other short-range defence, early-warning radars | 0 m | |
| Fuel and ammo depots, assembly areas | 0 m | The main building stands on the position. An assembly area's two others are 121 m or more away. |
| Strongpoints | 27.5 m | The position is the middle of the site. The files list only vehicles there, out to 121 m. |
| Tactical missiles (TBM) | Unknown | The position is the middle of a random spawn area. |

Rank 37 is battle rating 13.3, and rank 40 is 14.3, by [WT-TAC](https://github.com/neuroZ68/wt-tac)'s formula. About 28 m would be the smallest radius that also reaches a vehicle at every strongpoint. No radius covers the TBMs reliably.

**The weapon.** The AGM-154A1's warhead is 87.1 kg of Comp. H6, 117.59 kg of TNT equivalent, in the [public datamine](https://github.com/gszabi99/War-Thunder-Datamine) (game version 2.63.0.52, checked December 30, 2026). A reading of the same tables gives blast damage out to about 20 m and fragments, thinning with distance, to about 119 m. None of this was tested in the game.

## Numbered aiming points

- They are the viewer's own, up to 32. The server passes them between paired devices and never sends them to the game.
- While a point is dragged, it locks onto the nearest enemy target within 22 px, first one that no other point holds, and takes its exact position from the mission files. The color then follows the same 10 m rule as the live marker.
- By touch, the point stands 48 px above the finger so that it stays visible. One finger on a point moves the point only; two fingers always zoom the map, and a hand that rests on the map during a drag is ignored.
- A name that would cover another ring or name is hidden until you tap its point or zoom in.
- Each device keeps its points through a reload, for up to 6 hours in the same battle. A new battle starts empty.

## Pairing and Sync

- **Mobile** shows a QR code for `http://<PC address>:<port>/viewer?pair=<token>`. Scanning it sets an HttpOnly cookie, so nothing has to be typed. The token changes each time the server starts.
- `/ws` is a small WebSocket hub that shares pan, zoom, map and numbered points between devices. **Sync** follows what is shared and **Solo** doesn't. Each device remembers its choice.
- Views are shared by the point at the middle of the screen, so screens of different sizes look at the same place.

## Security

- Every page and data request needs the password, the pairing cookie or the one-time link that the starter opens. Only private and local network addresses are answered.
- Requests must name the server by IP address, `localhost` or this computer's own name. Together with a check on where a request comes from, this keeps other websites from reaching the viewer through your browser.
- The firewall button works only on the computer that runs the viewer. The rule it adds lets in your home network only, for this one port.
- Pages carry a content security policy and can't be shown inside another site.
- At most 16 devices can hold a live connection. Silent ones are dropped.
- Traffic is plain HTTP on your own network. Don't expose it to the internet or use it on shared Wi-Fi.

## Official WT Assistant

War Thunder's own **Show QR for Assistant** button ([added on June 24, 2026](https://forum.warthunder.com/t/war-thunder-heavy-cavalry-changelog/335884/1)) links the game's tactical map to the official WT Assistant app. The code in this viewer's Mobile panel is a different one and opens this viewer. No documentation was found for using the Assistant's connection from another program, so this project doesn't try to.

## Design preview

`/viewer/preview` shows three fixed example screens (Overview, Radar, Launcher). It makes no requests to the game.

## Tests

```sh
node --test
```

Run it from the main folder. The tests start a made-up game on your computer and run the real viewer script on stand-in devices. They cover sign-in and pairing, the security checks above, all maps and mirrors, the marker at 9.8 m and 10.2 m, every Buk-M3 and airfield HQ-11, dragging, sharing and removing numbered points, Sync between a PC and an iPad-sized screen, and losing and finding the game, the viewer and the pairing again.

They don't cover a live War Thunder client, a real browser or iPad, or the firewall commands on Windows and Linux.
