"""Bundle the private release files without bundling any user game packages."""
import hashlib
import sys
import zipfile
from pathlib import Path

directory = Path(sys.argv[1]).resolve()
if directory.is_relative_to(Path(__file__).resolve().parents[2]):
    sys.exit("Use a private build directory outside the repository")
output = directory / "SteelArena-2P-PPC32.zip"
with zipfile.ZipFile(output, "w") as archive:
    for name in ("guest.mjs", "guest.wasm", "texture_decoder.mjs",
                 "texture_decoder.wasm", "load-texture.mjs"):
        archive.writestr(zipfile.ZipInfo(name), (directory / name).read_bytes(),
                         compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    archive.writestr(zipfile.ZipInfo("README.txt"), "SteelArena-Web private LTO runtime. Select this intact ZIP in the first field of v32, then your original game and TU3. Keep this file private.\n")
print(hashlib.sha256(output.read_bytes()).hexdigest(), output)
