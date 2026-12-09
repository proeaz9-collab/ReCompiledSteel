#!/usr/bin/env python3
"""Build a local WGSL cache from the player's extracted game and title update."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from translate import translate


TOOLS = Path(__file__).resolve().parents[3] / "tools"
sys.path.insert(0, str(TOOLS / "pac"))
import extract_shaders  # noqa: E402


def compile_container(container, work, output, xenosrecomp, prelude, dxc, naga):
    shader = work / (container.stem + ".hlsl")
    wgsl = output / (container.stem + ".wgsl")
    subprocess.run([xenosrecomp, str(container), str(shader), str(prelude)],
                   check=True, capture_output=True, text=True)
    translate(shader.read_text(encoding="utf-8"), wgsl, dxc, naga)
    stage, identity = container.stem.split("_", 1)
    return {
        "stage": "vertex" if stage == "vs" else "fragment",
        "containerFNV64": identity.lower(),
        "wgsl": wgsl.name,
        "bindings": wgsl.with_suffix(".json").name,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game", type=Path, required=True, help="extracted game folder containing pac/")
    parser.add_argument("--tu", type=Path, help="extracted title update folder containing pac/")
    parser.add_argument("--xenosrecomp", required=True)
    parser.add_argument("--prelude", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="local output directory")
    parser.add_argument("--dxc", default="dxc")
    parser.add_argument("--naga", default="naga")
    parser.add_argument("--jobs", default=min(8, os.cpu_count() or 1), type=int)
    args = parser.parse_args()

    roots = [args.game] + ([args.tu] if args.tu else [])
    for root in roots:
        if not (root / "pac").is_dir():
            parser.error(f"Expected pac/ in {root}")
    if not args.prelude.is_file():
        parser.error("Shader prelude file does not exist")
    if args.jobs < 1:
        parser.error("--jobs must be positive")
    executables = []
    for program in (args.xenosrecomp, args.dxc, args.naga):
        resolved = shutil.which(program)
        if not resolved:
            parser.error(f"Executable not found: {program}")
        executables.append(str(Path(resolved).resolve()))
    xenosrecomp, dxc, naga = executables
    args.out.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="realsteel-wgsl-cache-") as path:
        work = Path(path)
        container_dir = work / "containers"
        count = extract_shaders.extract([str(root) for root in roots], str(container_dir), verbose=False)
        if count == 0:
            parser.error("No Xenos shader containers found in the supplied files")
        print(f"Translating {count} Xenos containers", flush=True)

        entries, failures = [], []
        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            containers = sorted(container_dir.glob("*.xpu"))
            futures = [pool.submit(compile_container, container, work, args.out,
                                   xenosrecomp, args.prelude.resolve(), dxc, naga)
                       for container in containers]
            for container, future in zip(containers, futures):
                try:
                    entries.append(future.result())
                except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
                    detail = str(error)
                    if isinstance(error, subprocess.CalledProcessError):
                        messages = (error.stderr or error.stdout or "").strip()
                        if messages:
                            detail = messages
                    failures.append({"container": container.stem, "error": detail})
                    print(f"{container.stem}: {detail}", file=sys.stderr)

    index = args.out / "index.json"
    temporary_index = index.with_suffix(".tmp")
    summary = {"version": 1, "complete": not failures, "shaders": entries, "failures": failures}
    temporary_index.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    temporary_index.replace(index)
    print(f"Translated {len(entries)}/{count} shaders. Index: {index}")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
