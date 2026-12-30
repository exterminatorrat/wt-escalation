#!/bin/sh
# Starts the map viewer and opens it in your browser (macOS and Linux).
# It installs nothing and changes no firewall or system settings.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed yet. Get the LTS version from https://nodejs.org, then start this again."
  exit 1
fi
exec node lite/server.mjs --lan --open "$@"
