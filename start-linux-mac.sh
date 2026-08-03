#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
if [ ! -d node_modules/express ]; then
  npm install
fi
printf '%s\n' 'RevierTatzen startet auf http://localhost:3000'
node server.js
