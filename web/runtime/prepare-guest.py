"""Adapt stock rexglue 0.10.0 generated code in a separate web-only directory."""
import re
import sys
from pathlib import Path

src, dst = map(Path, sys.argv[1:])
dst.mkdir(parents=True, exist_ok=True)
if src.resolve() == dst.resolve():
    sys.exit('Use a separate web output directory')
for file in src.iterdir():
    if file.suffix not in ('.h', '.cpp'):
        continue
    text = file.read_text()
    if file.name == 'realsteel_pch.h':
        first = text.index('// Memory Access')
        last = text.index('// Function Dispatch', first)
        text = text[:first] + '#include "rexglue_memory.h"\n\n' + text[last:]
        start = text.index('#define REX_LOOKUP_FUNC(')
        end = text.index('\n\n', start)
        text = text[:start] + '#define REX_LOOKUP_FUNC(x, y) (nullptr)' + text[end:]
    if file.suffix == '.cpp':
        def raw(match):
            line = match.group()
            if 'memset(' in line:
                width = int(re.search(r', 0, (32|128)\);', line)[1])
            elif 'simde__m128i' in line:
                width = 16
            elif 'uint32_t' in line or 'uint64_t' in line:
                width = 4 if 'uint32_t' in line else 8
            else:
                raise ValueError(line)
            return re.sub(r'REX_RAW_ADDR\((ea|temp\.u32 & ~0xF)\)', rf'REX_RAW_ADDR(\1, {width})', line)
        text = re.sub(r'(?m)^.*REX_RAW_ADDR\(.*$', raw, text)
        text = text.replace('.setFromMask(', '.setFromFloatMask(')
    (dst / file.name).write_text(text)
