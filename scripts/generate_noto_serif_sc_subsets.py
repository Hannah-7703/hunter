"""Build reproducible, locally hosted Noto Serif SC WOFF2 font subsets.

Requires the local development-only dependency: fonttools[woff].
The resulting files cover common Simplified Chinese, English, digits,
punctuation and symbols. Rare characters remain available through the
CSS fallback stack.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

from fontTools.ttLib import TTFont


WEB_ROOT = Path(__file__).resolve().parents[1]
SOURCE_FONT = WEB_ROOT / "assets" / "fonts" / "Noto_Serif_SC" / "NotoSerifSC-VariableFont_wght.ttf"
SOURCE_LICENSE = WEB_ROOT / "assets" / "fonts" / "Noto_Serif_SC" / "OFL.txt"
OUTPUT_DIR = WEB_ROOT / "public" / "fonts" / "noto-serif-sc"

# The CJK Unified Ideographs block is split into contiguous ranges so a browser
# downloads only the slices needed by the text currently rendered on the page.
SUBSETS = (
    (
        "latin-symbols",
        "U+0020-007E,U+00A0-00FF,U+2000-206F,U+2100-214F,U+2190-22FF,"
        "U+2300-23FF,U+2460-24FF,U+2500-257F,U+25A0-27BF,U+2E00-2FFF,"
        "U+3000-303F,U+3040-30FF,U+3100-312F,U+31A0-31BF,U+3200-33FF,"
        "U+FE10-FE6F,U+FF00-FFEF",
    ),
    ("cjk-ext-a", "U+3400-4DBF"),
    ("cjk-01", "U+4E00-5FFF"),
    ("cjk-02", "U+6000-6FFF"),
    ("cjk-03", "U+7000-7FFF"),
    ("cjk-04", "U+8000-8FFF"),
    ("cjk-05", "U+9000-9FFF"),
    ("cjk-compat", "U+F900-FAFF"),
)


def parse_ranges(specification: str) -> set[int]:
    codepoints: set[int] = set()
    for part in specification.split(","):
        start, *end = part.removeprefix("U+").split("-")
        first = int(start, 16)
        last = int(end[0], 16) if end else first
        codepoints.update(range(first, last + 1))
    return codepoints


def build_subset(name: str, ranges: str) -> tuple[Path, set[int]]:
    output = OUTPUT_DIR / f"noto-serif-sc-{name}.woff2"
    subprocess.run(
        [
            sys.executable,
            "-m",
            "fontTools.subset",
            str(SOURCE_FONT),
            f"--unicodes={ranges}",
            "--layout-features=*",
            "--flavor=woff2",
            f"--output-file={output}",
        ],
        check=True,
    )
    return output, parse_ranges(ranges)


def verify_subset(path: Path, requested: set[int], source_codepoints: set[int]) -> dict[str, int | str]:
    font = TTFont(path)
    cmap = set(font.getBestCmap())
    expected = requested & source_codepoints
    missing = expected - cmap
    if missing:
        examples = ", ".join(f"U+{codepoint:04X}" for codepoint in sorted(missing)[:12])
        raise RuntimeError(f"{path.name} is missing {len(missing)} requested glyphs: {examples}")
    if "fvar" not in font:
        raise RuntimeError(f"{path.name} lost the variable font axis")
    return {
        "file": path.name,
        "unicodeRange": next(ranges for name, ranges in SUBSETS if path.name == f"noto-serif-sc-{name}.woff2"),
        "glyphCount": len(cmap),
        "byteSize": path.stat().st_size,
    }


def main() -> None:
    if not SOURCE_FONT.is_file() or not SOURCE_LICENSE.is_file():
        raise FileNotFoundError("Noto Serif SC source font or OFL.txt is missing")

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    source_font = TTFont(SOURCE_FONT)
    source_codepoints = set(source_font.getBestCmap())
    generated: list[dict[str, int | str]] = []

    for name, ranges in SUBSETS:
        output = OUTPUT_DIR / f"noto-serif-sc-{name}.woff2"
        requested = parse_ranges(ranges)
        if not output.is_file():
            output, requested = build_subset(name, ranges)
        generated.append(verify_subset(output, requested, source_codepoints))

    shutil.copy2(SOURCE_LICENSE, OUTPUT_DIR / "OFL.txt")
    manifest = {
        "family": "Aha Noto Serif SC",
        "source": SOURCE_FONT.name,
        "sourceSha256": hashlib.sha256(SOURCE_FONT.read_bytes()).hexdigest(),
        "license": "SIL Open Font License 1.1",
        "fallbackPolicy": "Use the CSS system fallback stack for emoji, rare extension ideographs and scripts outside these ranges.",
        "subsets": generated,
    }
    (OUTPUT_DIR / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    total_size = sum(int(item["byteSize"]) for item in generated)
    print(f"Generated {len(generated)} WOFF2 subsets ({total_size / 1024 / 1024:.2f} MiB total).")


if __name__ == "__main__":
    main()
