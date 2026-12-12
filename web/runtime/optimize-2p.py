"""Build a private pre-optimized 2P archive. No game files are downloaded."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]
ORIGINAL = "c16ff530c1daf0491b028a9bb75909befee5ed2321e0fc8d8bbc239e3e00c226"
EXPECTED = "aa7d86b9b29c37068d48232cc0ca3695fabc92bdf3c7c9aa02ce29b20aee53e7"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.resolve().is_relative_to(ROOT):
        parser.error("Keep private output outside the repository")
    if args.output.exists():
        parser.error("Choose a new output path")
    if hashlib.sha256(args.source.read_bytes()).hexdigest() != ORIGINAL:
        parser.error("Expected the original 2P ZIP")
    if "version 125 " not in subprocess.check_output(["wasm-opt", "--version"], text=True) + " ":
        parser.error("Use Binaryen version 125")

    adapter = (ROOT / "web/setup/mesh-compat.mjs").read_text()
    with tempfile.TemporaryDirectory() as tmp, ZipFile(args.source) as original:
        work = Path(tmp)
        (work / "guest.wasm").write_bytes(original.read("guest.wasm"))
        # Apply the version-specific adapter before Binaryen changes offsets.
        subprocess.run(["node", "--input-type=module"], cwd=work, check=True,
                       text=True, input=adapter + """
import fs from 'node:fs'
const source = new Blob([fs.readFileSync('guest.wasm')])
for (const crowd of [true, false]) {
  const result = await meshRuntime(source, crowd)
  if (result === source) throw Error('Unknown guest')
  fs.writeFileSync(crowd + '.wasm', new Uint8Array(await result.arrayBuffer()))
}
""")
        with ZipFile(work / "private.zip", "w") as z:
            def add(name, data):
                z.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED, compresslevel=9)

            for name in ["guest.mjs", "texture_decoder.mjs", "texture_decoder.wasm", "load-texture.mjs"]:
                add(name, original.read(name))
            for flag, name in [("true", "guest.wasm"), ("false", "guest-no-crowd.wasm")]:
                subprocess.run(["wasm-opt", flag + ".wasm", "-O3", "-o", "out.wasm"],
                               check=True, cwd=work)
                add(name, (work / "out.wasm").read_bytes())
            add("README.txt", b"Private optimized 2P runtime for SteelArena-Web. Select this ZIP as the runtime in the launcher. Use your own base game and Title Update 3. Keep this file private.\n")
        data = (work / "private.zip").read_bytes()
        if hashlib.sha256(data).hexdigest() != EXPECTED:
            parser.error("Output differs from the trusted archive. Check tool versions.")
        with args.output.open("xb") as file:
            file.write(data)


if __name__ == "__main__":
    main()
