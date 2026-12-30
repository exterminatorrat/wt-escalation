# WT-Escalation

Standalone, dependency-free read-only live map viewer for War Thunder Nuclear Escalation. It relays the game's local `127.0.0.1:8111` map endpoints, renders the Nuclear Escalation map with static target data, highlights the GPS marker when it is inside the 100 m AGM-154A1 JSOW blast radius of a target, and supports LAN mobile pairing plus PC↔iPad view sync.

## Requirements

- Node.js 20 or later
- War Thunder running on the same computer with its local browser-map interface available on `127.0.0.1:8111`
- For mobile pairing: the PC and iPad/phone on the same trusted private Wi-Fi

## Set up on a new PC from scratch

1. Install Git and Node.js 20 or later.
   - Windows (PowerShell): `winget install Git.Git OpenJS.NodeJS.LTS`
   - macOS: `brew install git node`
   - Linux: install `git` and Node.js 20+ from your package manager or [nodejs.org](https://nodejs.org/)
2. Clone the repository and enter it:

   ```sh
   git clone https://github.com/exterminatorrat/wt-escalation.git
   cd wt-escalation
   ```

3. Run the tests:

   ```sh
   node --test lite/server.test.mjs
   ```

4. Start War Thunder and confirm the local map is reachable by opening `http://127.0.0.1:8111` in a browser.
5. Start the viewer with LAN pairing:

   ```sh
   node lite/server.mjs --lan
   ```

   Open `http://127.0.0.1:8788/viewer` on the gaming PC and sign in with username `viewer` and the random password printed at startup. On Windows, allow the private-network firewall prompt or click **Allow LAN** in the Mobile modal.
6. On the iPad/phone (same private Wi-Fi), click **Mobile** in the viewer header and scan the QR code.

## Quick start

From the repository root:

```sh
node lite/server.mjs --lan
```

Open the printed URL on the gaming PC (`http://127.0.0.1:8788/viewer` by default). The startup output prints the Basic-auth username (`viewer`) and a random password. Click **Mobile** in the viewer header and scan the QR code with the iPad/phone camera.

Loopback only (no mobile pairing):

```sh
node lite/server.mjs
```

Custom port:

```sh
node lite/server.mjs --lan --port 9000
```

Use only on a trusted private network; do not expose this HTTP service publicly.

## Verify

```sh
node --test lite/server.test.mjs
```

## Documentation

See [lite/README.md](lite/README.md) for the full feature list, relay restrictions, QR pairing details, and verification notes.

## Attribution

Bundled map artwork, mission data, and icons under `assets/nt-map` come from Majorlier's Nuclear Thunder Interactive Map / WT-TAC. This is an unofficial community project and is not affiliated with Gaijin Entertainment.

## Contributors

- Harry Jin ([@exterminatorrat](https://github.com/exterminatorrat))
