# WT-Escalation

Live second-screen map for War Thunder's Nuclear Escalation. It streams your map from the game's own localhost feed to an iPad or phone, overlays every target, and turns your aiming point green when it is within 100 m of one.

Read-only, with nothing to install besides Node.js.

![Two views of the viewer. On the left the aiming point is 150 m from an S-300 radar and yellow. On the right it is 50 m away and green.](docs/sample.webp)

*Sample data from a made-up game, not a real match.*

## Set up

You need a Windows, macOS or Linux PC that runs War Thunder, and an iPad or phone on the same home Wi-Fi.

1. Install [Node.js](https://nodejs.org) (the LTS version). You only do this once.
2. [Download this project](https://github.com/exterminatorrat/wt-escalation/archive/refs/heads/initial-import.zip) and extract the ZIP.
3. Open **Start WT-Escalation** in the extracted folder. On macOS or Linux, run `sh start.command` in a terminal there. The map opens in your browser, already signed in.
4. Click **Mobile** and scan the code with the iPad's camera.

If Windows asks about Node.js and your network, allow **Private networks** only. If the page doesn't open on the iPad, use **Allow LAN** in the same Mobile panel. The starter itself changes no settings.

Start it before or after the game. The map appears when a battle loads. Keep the starter's window open while you play.

## Use it in a match

1. Join a Nuclear Escalation battle. The viewer works out the map and your side by itself.
2. Set your aiming point in the game, as you normally do. It shows on the iPad as a yellow marker.
3. Move it towards a target. Within 100 m the marker turns green and names the target.
4. Drop as usual.

**Sync** keeps the PC and iPad on the same view. **Solo** lets one device move on its own.

> **Green means "within 100 m", not "certain kill".** We found no source for 100 m as the AGM-154A1's kill radius. Our reading of the game's public data puts its blast damage at roughly 20 m, with thinning fragments out to about 120 m. The closer to the middle of the ring, the better.

## What it reads, and what it doesn't do

It reads the map data that War Thunder itself serves on your PC at `127.0.0.1:8111`: your map, the objects on it, your aiming point and your aircraft type. Target positions are fixed ones from the bundled mission files, not detected in your match.

It never sends anything to the game, presses keys, reads game memory or changes game files.

### War Thunder's rules

This is an unofficial fan project. Gaijin has not approved, reviewed or endorsed it, and using it is your own decision.

- Gaijin staff have said that tools using the localhost data are [generally allowed](https://forum.warthunder.com/t/custom-localhost-map-for-air-sim/331827/8) as long as they don't act like an ESP overlay. They also say they don't approve individual tools.
- We found no staff statement about showing target positions together with live data, or about a marker that turns green near a target. Those are the parts most open to question under the [EULA](https://legal.gaijin.net/eula)'s ban on software that gives an unfair advantage.

### Want Gaijin's own app?

The official WT Assistant app can show the game's tactical map. In War Thunder, press **Show QR for Assistant** on the spawn screen or in the in-game settings and scan that code. It doesn't show this project's targets, and we found no documented way for other viewers to use that connection.

## If something doesn't work

| What you see | What to do |
| --- | --- |
| The starter says Node.js is missing | Install the LTS version from [nodejs.org](https://nodejs.org), then open the starter again. |
| Windows asks whether to trust the downloaded starter | It is a short text file. Read it in Notepad first if you like, then decide. |
| "Waiting for War Thunder" | Start the game. To check, open <http://127.0.0.1:8111> on the PC. |
| "Waiting for battle" | Normal in the hangar. The map appears when the battle loads. |
| The iPad can't open the page | Put both devices on the same Wi-Fi (guest networks often block this), then use **Allow LAN** on the PC. |
| "Pair this device again" | The viewer was restarted. Scan the new code. |
| The port is already in use | Close the other viewer window, or run `node lite/server.mjs --lan --open --port 9000`. |

The connection to the iPad is not encrypted. Use it on your home network only, and never forward its port to the internet.

## Credits

- [Majorlier's Nuclear Thunder Interactive Map](https://majorlier.github.io/nuclear-thunder-interactive-map/): map pictures, mission data and icons.
- [WT-TAC](https://github.com/neuroZ68/wt-tac): the idea, and the code that tells your side from your aircraft.

[NOTICE.md](NOTICE.md) lists what came from where, and on what terms. Technical details are in [lite/README.md](lite/README.md).

Made by Harry Jin ([@exterminatorrat](https://github.com/exterminatorrat)). War Thunder belongs to Gaijin, which is not connected to this project.
