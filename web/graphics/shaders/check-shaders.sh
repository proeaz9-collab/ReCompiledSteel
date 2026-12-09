#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
prelude="${1:?Provide patched XenosRecomp/XenosRecomp/shader_common.h}"
output="${2:-$script_dir/../build/shaders}"
mkdir -p -- "$output"
work_dir="$(mktemp -d)"
trap 'rm -rf -- "$work_dir"' EXIT

{
    echo '#define XENOS_VERTEX_SHADER'
    cat -- "$prelude" "$script_dir/fixture.vert.hlsl"
} > "$work_dir/vertex.hlsl"
cat -- "$prelude" "$script_dir/fixture.frag.hlsl" > "$work_dir/fragment.hlsl"

cat -- "$prelude" "$script_dir/fixture.volume.hlsl" > "$work_dir/volume.hlsl"

for stage in vertex fragment volume; do
    python3 "$script_dir/translate.py" "$work_dir/$stage.hlsl" "$output/$stage.wgsl" \
        --dxc "${DXC:-dxc}" --naga "${NAGA:-naga}"
done
cp -- "$script_dir/"{smoke.html,smoke.mjs} "$output/"
