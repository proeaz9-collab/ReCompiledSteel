#!/usr/bin/env bash
set -euo pipefail
web="$(cd -- "$(dirname -- "$0")/.." && pwd)"
out="${1:?provide output directory}/lobby"
mkdir -p "$out/public" "$out/node_modules"
mkdir -p "$out/setup"
cp "$web/setup/controller.mjs" "$out/setup/"
cp "$web/server.mjs" "$out/"
cp "$web/public/"{index.html,lobby.js,style.css} "$out/public/"
cp -R "$web/node_modules/ws" "$out/node_modules/"
