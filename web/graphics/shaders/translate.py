#!/usr/bin/env python3
"""Translate Real Steel XenosRecomp HLSL to WGSL with fixed WebGPU bindings."""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


DIMENSIONS = {"2D": (0, "2d"), "3D": (1, "3d"), "Cube": (2, "cube")}
DESCRIPTORS = re.compile(
    r"^#define[ \t]+(\w+_(?:Texture(?:2D|3D|Cube)|Sampler)DescriptorIndex)"
    r"[ \t]+vk::RawBufferLoad<uint>\(g_PushConstants\.SharedConstants \+ (\d+)\)",
    re.MULTILINE,
)
FETCH = re.compile(
    r"\b(tfetch|getWeights)(2D|3D|Cube)\(\s*"
    r"(\w+_Texture(?:2D|3D|Cube)DescriptorIndex),\s*"
    r"(\w+_SamplerDescriptorIndex),\s*"
)
RAW_TYPES = {
    "uint": "U", "uint2": "U2", "uint4": "U4", "int": "I",
    "float": "F", "float2": "F2", "float3": "F3", "float4": "F4",
}
DISPATCH = re.compile(r"(\t\tswitch \(pc\)\n\t\t\{\n)(.*?)(^\t\t\})", re.MULTILINE | re.DOTALL)
CASES = re.compile(r"^\t\tcase (\d+):$", re.MULTILINE)
MAX_F32_LITERAL = re.compile(r"\b340282350000000000000000000000000000000f\b")
MAX_F32_WGSL = "bitcast<f32>(0x7f7fffffu)"


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f"Expected one XenosRecomp prelude declaration: {old}")
    return source.replace(old, new, 1)


def slot_for(descriptors, texture, sampler, dimension):
    base = DIMENSIONS[dimension][0] * 80
    offset = descriptors.get(texture, -1) - base
    if (not texture.endswith(f"_Texture{dimension}DescriptorIndex")
            or offset < 0 or offset >= 80 or offset % 4
            or descriptors.get(sampler) != 240 + offset):
        raise ValueError(f"Unsupported texture and sampler pairing: {texture}, {sampler}")
    return offset // 4


def remove_dispatch_fallthrough(source):
    # XenosRecomp's PC switch sits in a while loop. Advancing the PC and
    # continuing that loop preserves a fall-through edge without requiring
    # shader-language switch fall-through support.
    def rewrite(dispatch):
        opener, body, closer = dispatch.groups()
        starts = list(CASES.finditer(body))
        parts = [opener]
        begin = 0
        for current, following in zip(starts, starts[1:]):
            parts.append(body[begin:following.start()])
            case_body = body[current.end():following.start()]
            tail = case_body.rstrip().splitlines()
            if not tail or tail[-1] not in ("\t\t\tbreak;", "\t\t\tcontinue;", "\t\t\treturn;"):
                parts.append(f"\t\t\tpc = {following.group(1)};\n\t\t\tcontinue;\n")
            begin = following.start()
        parts.extend((body[begin:], closer))
        return "".join(parts)

    return DISPATCH.sub(rewrite, source)


def lower_hlsl(source):
    """Lower the specific HLSL form written by the repository's XenosRecomp fork."""
    stage = "vertex" if re.search(r"^#define XENOS_VERTEX_SHADER\b", source, re.M) else "fragment"
    group = 2 if stage == "vertex" else 1
    descriptors = {name: int(offset) for name, offset in DESCRIPTORS.findall(source)}
    start = "Texture2D<float4> g_Texture2DDescriptorHeap[]"
    end = "float4 tfetchR11G11B10(uint4 value)"
    if source.count(start) != 1 or source.count(end) != 1:
        raise ValueError("Expected the patched Real Steel shader_common.h prelude")
    before, rest = source.split(start)
    _, after = rest.split(end)
    after = end + after
    textures, samplers, helpers = {}, {}, {}

    def replace_fetch(match):
        operation, dimension, texture_index, sampler_index = match.groups()
        slot = slot_for(descriptors, texture_index, sampler_index, dimension)
        texture = f"rs_texture{dimension}_{slot}"
        sampler = f"rs_sampler_{slot}"
        dim_index, view = DIMENSIONS[dimension]
        textures[(slot, dimension)] = {
            "group": group, "binding": slot * 3 + dim_index, "slot": slot, "dimension": view,
        }
        function = f"rs_{operation}{dimension}_{slot}"
        if operation == "getWeights":
            if dimension != "2D":
                raise ValueError(f"Unsupported weight fetch: {dimension}")
            helpers[function] = (
                f"float2 {function}(float2 uv, float2 offset) {{\n"
                f"    float2 texel = uv * rs_dimensions({texture}) + offset - 0.5;\n"
                "    bool2 isNan = (asuint(uv) & 0x7FFFFFFFu) > 0x7F800000u;\n"
                "    return select(isNan, 0.0, frac(texel));\n}"
            )
        else:
            samplers[slot] = {"group": group, "binding": 60 + slot, "slot": slot}
            signature, coord = {
                "2D": ("float2 uv, float2 offset", f"uv + offset / rs_dimensions({texture})"),
                "3D": ("float3 uv", "uv"),
                "Cube": ("float3 uv, inout CubeMapData data", "data.cubeMapDirections[uint(uv.z)]"),
            }[dimension]
            helpers[function] = (
                f"float4 {function}({signature}) {{\n"
                f"    return XENOS_SAMPLE({texture}, {sampler}, {coord});\n}}"
            )
        return f"{function}("

    after = remove_dispatch_fallthrough(FETCH.sub(replace_fetch, after))
    if re.search(r"\b(?:tfetch|getWeights)(?:[123]D|Cube)\w*\(", after):
        raise ValueError("Unrecognized Xenos texture operation")
    if len(textures) > 16 or len(samplers) > 16:
        raise ValueError("Shader exceeds the default WebGPU per-stage texture or sampler limit")

    declarations = [
        f"[[vk::binding({entry['binding']}, {group})]] Texture{dimension}<float4> rs_texture{dimension}_{slot};"
        for (slot, dimension), entry in sorted(textures.items())
    ] + [
        f"[[vk::binding({entry['binding']}, {group})]] SamplerState rs_sampler_{slot};"
        for slot, entry in sorted(samplers.items())
    ]
    helpers_prefix = """struct CubeMapData { float3 cubeMapDirections[2]; uint cubeMapIndex; };

uint2 rs_dimensions(Texture2D<float4> image) {
    uint2 size;
    image.GetDimensions(size.x, size.y);
    return size;
}
"""
    lowered = before + "\n".join(declarations) + "\n" + helpers_prefix + "\n".join(helpers.values()) + "\n" + after
    lowered = replace_once(lowered, "    uint SharedConstants;\n", "    uint SharedConstants;\n    uint SpecConstants;\n")
    lowered = replace_once(lowered, "[[vk::push_constant]]", "[[vk::binding(0, 0)]]")
    lowered = replace_once(lowered, "[[vk::binding(0, 4)]]", "[[vk::binding(1, 0)]]")
    lowered = replace_once(
        lowered, "[[vk::constant_id(0)]] const uint g_SpecConstants = 0;",
        "",
    )
    lowered = replace_once(lowered, "#define g_SpecConstants() g_SpecConstants",
                           "#define g_SpecConstants() g_PushConstants.SpecConstants")
    lowered = lowered.replace("(1ull << semanticIndex)", "(1u << semanticIndex)")
    lowered = DESCRIPTORS.sub("", lowered)
    lowered = re.sub(r"vk::RawBufferLoad<(\w+)>\(",
                     lambda match: "RsLoad" + RAW_TYPES[match.group(1)] + "(", lowered)
    return lowered, {
        "stage": stage,
        "entryPoint": "main",
        "textures": list(textures.values()),
        "samplers": list(samplers.values()),
    }


def translate(source, output, dxc, naga):
    lowered, bindings = lower_hlsl(source)
    profile = "vs_6_0" if bindings["stage"] == "vertex" else "ps_6_0"
    dxc, naga = (str(Path(path).resolve()) if path else None
                 for path in (shutil.which(dxc), shutil.which(naga)))
    if not dxc or not naga:
        raise ValueError("DXC and Naga must both be installed and executable")
    with tempfile.TemporaryDirectory(prefix="realsteel-shader-") as directory:
        work = Path(directory)
        (work / "shader.hlsl").write_text(lowered, encoding="utf-8")
        subprocess.run(
            [dxc, "-spirv", "-fspv-target-env=vulkan1.1", "-HV", "2021", "-E", "main", "-T", profile,
             "shader.hlsl", "-Fo", "shader.spv"],
            check=True, cwd=work, capture_output=True, text=True,
        )
        subprocess.run([naga, "--keep-coordinate-space", "shader.spv", "shader.wgsl"], check=True, cwd=work, capture_output=True, text=True)
        wgsl = (work / "shader.wgsl").read_text(encoding="utf-8")
        output.write_text(browser_wgsl(wgsl, bindings["stage"]), encoding="utf-8")
    output.with_suffix(".json").write_text(json.dumps(bindings, indent=2) + "\n", encoding="utf-8")


def browser_wgsl(wgsl, stage):
    # Naga prints FLT_MAX slightly above the largest finite f32. Preserve
    # the original finite bit pattern so WGSL parsers accept clamp bounds.
    wgsl = MAX_F32_LITERAL.sub(MAX_F32_WGSL, wgsl)
    # Xbox reciprocal instructions can reach this positive saturation value.
    # Fold the whole clamp so WGSL never evaluates a constant division by zero.
    wgsl = wgsl.replace(f"clamp((1f / abs(0f)), -{MAX_F32_WGSL}, {MAX_F32_WGSL})",
                        MAX_F32_WGSL)
    if stage == "fragment" and "textureSample(" in wgsl:
        # Keep the source shader's implicit-LOD sampling and report
        # derivative-uniformity sites as warnings.
        wgsl = "diagnostic(warning, derivative_uniformity);\n" + wgsl
    return wgsl


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hlsl", type=Path, help="HLSL produced by XenosRecomp single-file mode")
    parser.add_argument("wgsl", type=Path)
    parser.add_argument("--dxc", default="dxc")
    parser.add_argument("--naga", default="naga")
    args = parser.parse_args()
    if args.wgsl.suffix != ".wgsl":
        parser.error("output path must end in .wgsl")
    try:
        translate(args.hlsl.read_text(encoding="utf-8"), args.wgsl, args.dxc, args.naga)
    except subprocess.CalledProcessError as error:
        parser.exit(1, f"{args.hlsl}: {(error.stderr or error.stdout or str(error)).strip()}\n")
    except (ValueError, KeyError, OSError) as error:
        parser.exit(1, f"{args.hlsl}: {error}\n")


if __name__ == "__main__":
    main()
