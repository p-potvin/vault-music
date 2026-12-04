"""Round the Vault Music mark's corners (like the Runnables icon) and write the desktop app's icons. Pillow only.

    python desktop/assets/make_icons.py

Source: src/public/vault-music-logo.png (2048 px, square). The mark is inset 1/32 and its corners rounded to
14/60 of its side (the Runnables geometry), outside transparent, so a pinned taskbar icon is the rounded tile.

icon.ico      window, taskbar, installer, shortcuts (16-256)
icon-512.png  window icon on other platforms, docs
logo-64.png   the brand mark in the window (renderer)

The web UI's favicon and header mark (src/public/favicon.*, logo-64.png) get the same rounded tile; its PWA icons
(icon-192 / icon-512 / apple-touch-icon) stay square, since phones mask those themselves.
"""
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).parent
SRC = HERE.parent.parent / "src" / "public" / "vault-music-logo.png"


def rounded(size: int = 1024) -> Image.Image:
    src = Image.open(SRC).convert("RGBA")
    inset = round(size / 32)
    side = size - 2 * inset
    tile = src.resize((side, side), Image.LANCZOS)
    mask = Image.new("L", (side * 4, side * 4), 0)       # drawn 4x then reduced: smooth corners
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, side * 4 - 1, side * 4 - 1], radius=round(side * 4 * 14 / 60), fill=255)
    tile.putalpha(Image.composite(tile.getchannel("A"), Image.new("L", (side, side), 0), mask.resize((side, side), Image.LANCZOS)))
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.alpha_composite(tile, (inset, inset))
    return out


def main() -> None:
    big = rounded()
    big.resize((256, 256), Image.LANCZOS).save(HERE / "icon.ico", sizes=[(p, p) for p in (16, 20, 24, 32, 40, 48, 64, 128, 256)])
    big.resize((512, 512), Image.LANCZOS).save(HERE / "icon-512.png")
    big.resize((64, 64), Image.LANCZOS).save(HERE / "logo-64.png")
    web = HERE.parent.parent / "src" / "public"
    big.resize((64, 64), Image.LANCZOS).save(web / "logo-64.png")
    big.resize((32, 32), Image.LANCZOS).save(web / "favicon.png")
    big.resize((256, 256), Image.LANCZOS).save(web / "favicon.ico", sizes=[(p, p) for p in (16, 24, 32, 48, 64, 128, 256)])
    print("written:", ", ".join(sorted(f.name for f in HERE.iterdir() if f.suffix in (".ico", ".png"))))


if __name__ == "__main__":
    main()
