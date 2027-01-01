#!/usr/bin/env python3
"""
The depot's review sheets, into shots/port/depots/ (run from the repo root):

  python3 tools/depot-sheets/make.py assets          asset viewer, close range: 2 seeds, day and night,
                                                     ultra (full) and standard (medium) side by side
  python3 tools/depot-sheets/make.py sheet           only the sheet, from the shots already there
  python3 tools/depot-sheets/make.py city <before>   the depot-frontage play (saves/plays/depot-frontage.play)
                                                     here and in the <before> checkout, day and night, each shot side by side

`before` is a worktree of the commit to compare against, with its node_modules. Needs Pillow.
"""
import os
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path("shots/port/depots")
# A fresh seed 42 (`yarn new-save shots/port/depots/seed42.json --seed 42`): the play's clicks are on it.
SAVE = os.environ.get("DEPOT_SAVE", "shots/port/depots/seed42.json")
TILE = (800, 500)


def label(image, text):
    draw = ImageDraw.Draw(image)
    x = image.width // 2 - 4 * len(text)
    draw.rectangle([x - 4, 0, x + 8 * len(text), 20], fill=(0, 0, 0))
    draw.text((x, 4), text, fill=(255, 255, 255))
    return image


def assets():
    OUT.mkdir(parents=True, exist_ok=True)
    rows = []
    for seed in (1, 2):
        for when in ("day", "night"):
            row = []
            for detail, name in (("full", "ultra"), ("medium", "standard")):
                png = OUT / f"asset-{seed}-{when}-{name}.png"
                args = ["yarn", "shot", "asset", "depot", "--seed", str(seed), "--distance", "56",
                        "--yaw=-35", "--pitch", "30", "--detail", detail, "--out", str(png)]
                if when == "day":
                    args.append("--day")
                subprocess.run(args, check=True, capture_output=True)
                row.append(label(Image.open(png).convert("RGB").resize(TILE), f"seed {seed} {when} {name}"))
            rows.append(row)
    sheet = Image.new("RGB", (TILE[0] * 2, TILE[1] * len(rows)))
    for y, row in enumerate(rows):
        for x, tile in enumerate(row):
            sheet.paste(tile, (x * TILE[0], y * TILE[1]))
    sheet.save(OUT / "sheet-assets.png")


def city(before, rerun=True):
    play = "saves/plays/depot-frontage.play"
    here = Path.cwd()
    after_dir, before_dir = OUT / "play-after", OUT / "play-before"
    for checkout, directory in ((here, after_dir), (Path(before), before_dir)) if rerun else ():
        if checkout != here:
            subprocess.run(["cp", str(here / play), str(checkout / play)], check=True)
            subprocess.run(["cp", str(here / "packages/shot/src/play.ts"), str(checkout / "packages/shot/src/play.ts")], check=True)
        for night in (False, True):
            target = directory.with_name(directory.name + ("-night" if night else ""))
            target.mkdir(parents=True, exist_ok=True)
            args = ["yarn", "shot", "play", SAVE, play, "--out", str((here / target).resolve())]
            subprocess.run(args + (["--night"] if night else []), cwd=checkout, check=True, capture_output=True)
    names = sorted(p.name for p in after_dir.glob("*.png"))
    tile = (800, 500)
    sheet = Image.new("RGB", (tile[0] * 2, tile[1] * len(names) * 2))
    for y, name in enumerate(names):
        for n, suffix in enumerate(("", "-night")):
            for x, (directory, what) in enumerate(((before_dir, "before"), (after_dir, "after"))):
                shots = directory.with_name(directory.name + suffix)
                image = Image.open(shots / name).convert("RGB").resize(tile)
                text = f"{name[len('depot-frontage-'):-4]}{suffix} {what}"
                sheet.paste(label(image, text), (x * tile[0], (y * 2 + n) * tile[1]))
    sheet.save(OUT / "sheet-city.png")


if __name__ == "__main__":
    if sys.argv[1:2] == ["assets"]:
        assets()
    elif sys.argv[1:2] == ["city"] and len(sys.argv) == 3:
        city(sys.argv[2])
    elif sys.argv[1:2] == ["sheet"]:
        city("", rerun=False)
    else:
        sys.exit(__doc__)
