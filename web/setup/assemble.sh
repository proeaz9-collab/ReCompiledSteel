#!/usr/bin/env bash
# Bundle the same lobby UI into the launcher's existing Pages assets.
set -euo pipefail
dir="$(cd -- "$(dirname -- "$0")" && pwd)"
out="${1:?provide output directory}"
mkdir -p "$out"
awk '/<!-- lobby -->/{while ((getline line < file) > 0) {
  if (line ~ /lobby-end/) break
  if (copy) print line
  if (line ~ /lobby-start/) copy=1
} next} {print}' file="$dir/../public/index.html" "$dir/index.html" > "$out/index.html"
{
  cat "$dir/mesh-compat.mjs"
  cat "$dir/private-runtime.mjs"
  cat "$dir/opponent.mjs"
  cat "$dir/setup.mjs"
  printf '\n'
  cat "$dir/controller.mjs"
  cat "$dir/../graphics/live.mjs"
  printf '\n{\n'
  sed '/^import { attachController }/d' "$dir/../public/lobby.js"
  printf '\n}\n'

} > "$out/setup.mjs"
cp "$dir/setup.css" "$out/"
