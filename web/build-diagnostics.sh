#!/usr/bin/env bash
set -euo pipefail

web_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
output="${1:-$web_dir/build/recompiled-steel-browser-diagnostics.tar.gz}"
mkdir -p -- "$(dirname -- "$output")"
archive="$(mktemp -- "${output}.XXXXXX")"
staging="$(mktemp -d)"
trap 'rm -rf -- "$staging"; rm -f -- "$archive"' EXIT

name=recompiled-steel-browser-diagnostics
bundle="$staging/$name"
mkdir -p -- "$bundle/lobby/public"
"$web_dir/setup/build.sh" "$bundle/diagnostics/setup"
"$web_dir/graphics/replay/build-smoke-test.sh" "$bundle/diagnostics/replay"

mkdir -p "$bundle/lobby/setup"
cp "$web_dir/setup/controller.mjs" "$bundle/lobby/setup/"
cp -- "$web_dir/"{package.json,package-lock.json,server.mjs} "$bundle/lobby/"
cp -- "$web_dir/public/"{index.html,lobby.js,style.css} "$bundle/lobby/public/"
cp -- "$web_dir/../LICENSE" "$bundle/"
cp -- "$web_dir/diagnostics-readme.md" "$bundle/README.md"

tar -czf "$archive" -C "$staging" "$name"
mv -- "$archive" "$output"
printf '%s\n' "$output"
