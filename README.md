<div align="center">

# WT-Escalation

**War Thunder's Nuclear Escalation map on your iPad, with every target on it.**

Your aiming point turns green when it is within 10 m of one.

[Set up](#set-up) · [In a match](#in-a-match) · [What green means](#what-green-means) · [How it works](#how-it-works) · [Rules](#war-thunders-rules) · [Help](#if-something-doesnt-work)

<img src="docs/map.webp" width="1000" alt="The Northern Islands map with friendly targets in blue, enemy targets in red, and a green marker on an S-300 radar.">

<sub>Drawn by the viewer with a made-up game, not a real match.</sub>

</div>

- **Live.** Your aircraft, your aiming point and the objects on your map, a few times a second.
- **Every target.** Air defences, the HQ-11s at the airfields, radars, depots and strongpoints on all four maps, in both mirrored versions.
- **On any screen.** iPad, phone or a second monitor. Pan and zoom together, or each on its own.
- **Read-only.** It reads the map that War Thunder serves on your own PC and sends nothing back.

## Set up

You need the Windows, macOS or Linux PC that runs War Thunder, and an iPad or phone on the same home Wi-Fi.

1. **Install [Node.js](https://nodejs.org)**, the LTS version. You only do this once, and there is nothing else to install.
2. **[Download WT-Escalation](https://github.com/exterminatorrat/wt-escalation/archive/refs/heads/initial-import.zip)** and extract the ZIP.
3. **Start it** from the extracted folder. The map opens in your browser, already signed in.
   - Windows: open **Start WT-Escalation**.
   - macOS or Linux: open a terminal in the folder and run `sh start.command`.
4. **Click Mobile** and scan the code with the iPad's camera.

If Windows asks about Node.js and your network, allow **Private networks** only. If the page doesn't open on the iPad, click **Allow LAN** in the same Mobile panel.

You can start it before or after the game. Keep its window open while you play.

## In a match

1. **Join a Nuclear Escalation battle.** The viewer works out the map and your side by itself.
2. **Set your aiming point** in the game, as you normally do. It shows as a yellow marker.
3. **Move it onto a target.** Within 10 m the marker turns green and names the target.
4. **Drop as usual.**

![On the left the aiming point is 200 m from an S-300 radar and yellow. On the right it is 5 m away, green, and named.](docs/marker.webp)

**Sync** keeps the PC and iPad on the same view. **Solo** lets one device move on its own.

<details>
<summary><b>What the target icons mean</b></summary>

<br>

<img src="docs/target-key.webp" width="760" alt="Icons for SAM radar, SAM launcher, short-range defence, early-warning radar, assembly area, fuel depot, ammo depot, strongpoint and tactical missiles.">

Red diamonds are enemy targets and blue squares are friendly ones. Only enemy targets turn the marker green.

</details>

## What green means

Green means your aiming point is within 10 m of the target's position in the mission files. It doesn't promise a hit or a kill, and it doesn't know whether the target is still alive.

10 m is a distance we chose, not a weapon's blast radius. Some positions are more exact than others:

| Target | What the 10 m is measured from |
| --- | --- |
| SAM radars and launchers | The unit itself, in battles at BR 13.3 and up. Lower down, sites use other layouts, and some units stand up to 137 m from where the map shows them. |
| Buk-M3 launchers and radars | The unit itself, from BR 14.3. Below that, other SAMs stand on the same spots at most ratings, but the map still says Buk-M3. |
| HQ-11s at the airfields | The unit itself, from BR 13.3. Below that, other air defence stands on the same spots, but the map still says HQ-11. |
| Other short-range defence, early-warning radars | The unit itself. |
| Fuel and ammo depots, assembly areas | The main building. An assembly area has two more, over 100 m away, that don't count. |
| Strongpoints | The middle of the site. The closest vehicle starts 27.5 m away, so **aiming right at one stays yellow**. |
| Tactical missiles | The middle of the area they spawn in. The launcher itself can be somewhere else. |

Only one side has Buk-M3s, S-300s and HQ-11s, so they turn the marker green only when you fly against it. On an airfield, only the HQ-11s are targets.

These numbers come from the bundled mission files. Nobody has checked them in a live match yet.

## How it works

```mermaid
flowchart TD
  game["War Thunder<br>127.0.0.1:8111"] -->|your live map| viewer["WT-Escalation<br>on the same PC"]
  files["Mission files<br>in this project"] -->|targets| viewer
  viewer -->|home Wi-Fi| screens["iPad, phone<br>or PC browser"]
```

1. War Thunder serves its own map at `127.0.0.1:8111` while you play. The viewer reads it and works out which map you are on.
2. It adds the target positions for that map. They are fixed and come with the project; nothing is detected in your match.
3. It sends the result to your paired devices and measures the distance from your aiming point to the nearest enemy target.

It never sends anything to the game, presses keys, reads the game's memory or changes its files.

The whole thing is plain Node.js and one web page, with no packages. Devices pair with a code that changes on every start, and only your home network can connect. [lite/README.md](lite/README.md) has the details: data rates, precision, security, command-line options and tests.

## War Thunder's rules

This is an unofficial fan project. Gaijin has not approved, reviewed or endorsed it, and using it is your own decision.

- **Reading the localhost data:** Gaijin staff have said that tools using it are [generally allowed](https://forum.warthunder.com/t/custom-localhost-map-for-air-sim/331827/8) as long as they don't act like an ESP overlay. They also say they don't approve individual tools.
- **The green marker and the target positions:** we found no staff statement about either. They are the parts most open to question under the [EULA](https://legal.gaijin.net/eula)'s ban on software that gives an unfair advantage, and a marker this precise is closer to aiming help than a plain map is.

**Prefer Gaijin's own app?** The official WT Assistant can show the game's tactical map. Press **Show QR for Assistant** on the spawn screen or in the in-game settings and scan that code. It doesn't show this project's targets, and we found no documented way for other viewers to use that connection.

## If something doesn't work

| What you see | What to do |
| --- | --- |
| The starter says Node.js is missing | Install the LTS version from [nodejs.org](https://nodejs.org), then open the starter again. |
| Windows asks whether to trust the starter | It is a short text file. Read it in Notepad first if you like, then decide. |
| "Waiting for War Thunder" | Start the game. To check, open <http://127.0.0.1:8111> on the PC. |
| "Waiting for battle" | Normal in the hangar. The map appears when the battle loads. |
| The marker stays yellow on a target | Zoom in and aim at the middle of the icon. For strongpoints, see [What green means](#what-green-means). |
| The iPad can't open the page | Put both devices on the same Wi-Fi (guest networks often block this), then click **Allow LAN** on the PC. |
| "Pair this device again" | The viewer was restarted. Scan the new code. |
| The port is already in use | Close the other viewer window, or run `node lite/server.mjs --lan --open --port 9000`. |

The connection to the iPad is not encrypted. Use it on your home network only, and never forward its port to the internet.

## Credits

- **[Majorlier's Nuclear Thunder Interactive Map](https://majorlier.github.io/nuclear-thunder-interactive-map/):** map pictures, mission data and icons.
- **[WT-TAC](https://github.com/neuroZ68/wt-tac):** the idea, and the code that tells your side from your aircraft.

[NOTICE.md](NOTICE.md) lists what came from where, and on what terms.

Made by Harry Jin ([@exterminatorrat](https://github.com/exterminatorrat)). War Thunder belongs to Gaijin, which is not connected to this project.
