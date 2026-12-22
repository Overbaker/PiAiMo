"""Renders the NSIS wizard bitmaps from the launcher icon and its navy brand colors.

Usage: python3 scripts/windows-installer-art.py  (writes deploy/workbench/windows/art/*.bmp)
Bitmaps are drawn at 2x so MUI's FitControl stretch stays sharp on high-DPI displays.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'deploy/workbench/windows/art'
FONT = '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc'
# Sampled from AiMo.Launcher/Aimo.ico: its gradient runs #012849 (top-left) to #063C62.
PRIMARY, PRIMARY_DARK, ON_PRIMARY = (0x06, 0x3C, 0x62), (0x01, 0x28, 0x49), (255, 255, 255)
PRIMARY_CONTAINER, SURFACE = (0xCF, 0xE4, 0xFF), (0xFF, 0xFF, 0xFF)


def gradient(size, top, bottom):
    image = Image.new('RGB', size)
    draw = ImageDraw.Draw(image)
    for y in range(size[1]):
        t = y / (size[1] - 1)
        draw.line([(0, y), (size[0], y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)))
    return image


def icon(size):
    return Image.open(ROOT / 'AiMo.Launcher/Aimo.ico').convert('RGBA').resize((size, size), Image.LANCZOS)


def welcome():
    image = gradient((328, 628), PRIMARY_DARK, PRIMARY)
    # Soft concentric arcs as a quiet brand motif.
    arcs = Image.new('RGBA', image.size, (0, 0, 0, 0))
    for radius in (420, 330, 240):
        ImageDraw.Draw(arcs).ellipse([164 - radius, 628 - radius * 0.55, 164 + radius, 628 + radius * 1.45],
                                     outline=(255, 255, 255, 38), width=2)
    image = Image.alpha_composite(image.convert('RGBA'), arcs).convert('RGB')
    draw = ImageDraw.Draw(image)
    badge = Image.new('RGBA', (136, 136), (0, 0, 0, 0))
    ImageDraw.Draw(badge).rounded_rectangle([0, 0, 135, 135], radius=32, fill=(255, 255, 255, 255))
    badge.alpha_composite(icon(96), (20, 20))
    image.paste(badge, (96, 150), badge)
    draw.text((164, 330), 'AiMo', font=ImageFont.truetype(FONT, 56), fill=ON_PRIMARY, anchor='mm')
    draw.text((164, 385), 'AEC Connector', font=ImageFont.truetype(FONT, 22), fill=PRIMARY_CONTAINER, anchor='mm')
    draw.text((164, 416), 'AEC 连接器', font=ImageFont.truetype(FONT, 20), fill=PRIMARY_CONTAINER, anchor='mm')
    image.save(OUT / 'wizard.bmp')


def header():
    image = Image.new('RGB', (300, 114), SURFACE)
    image.paste(icon(72), (214, 21), icon(72))
    ImageDraw.Draw(image).text((200, 57), 'AiMo', font=ImageFont.truetype(FONT, 34), fill=PRIMARY, anchor='rm')
    image.save(OUT / 'header.bmp')


if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    welcome()
    header()
