# 给 Demo 版图标加「DEMO」标记：PNG 在下部（圆形裁切的安全区内，不挡住图标主体）画一条红底白字横条，SVG 加同样的图形。
# 用法：python3 tools/demo/badge.py <图标文件>...（直接改写文件；只在 Demo 版的构建目录里运行）
import re, sys
from PIL import Image, ImageDraw, ImageFont

RED = (225, 29, 72, 255)

def png(path):
    im = Image.open(path).convert("RGBA"); w, h = im.size
    d = ImageDraw.Draw(im)
    top, bot = int(h * 0.72), int(h * 0.88)
    d.rectangle([0, top, w, bot], fill=RED)
    size = int((bot - top) * 0.72)
    try: font = ImageFont.load_default(size=size)
    except TypeError: font = ImageFont.load_default()
    box = d.textbbox((0, 0), "DEMO", font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    d.text(((w - tw) / 2 - box[0], top + (bot - top - th) / 2 - box[1]), "DEMO", fill="white", font=font)
    im.convert("RGB").save(path)

def svg(path):
    s = open(path, encoding="utf-8").read()
    m = re.search(r'viewBox="\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)\s*"', s)
    if not m: raise SystemExit(f"badge.py: {path} 没有 viewBox")
    x, y, w, h = map(float, m.groups())
    top, bh = y + h * 0.72, h * 0.16
    mark = (f'<g><rect x="{x}" y="{top}" width="{w}" height="{bh}" fill="#E11D48"/>'
            f'<text x="{x + w / 2}" y="{top + bh * 0.76}" font-family="Arial, Helvetica, sans-serif" font-weight="700" '
            f'font-size="{bh * 0.7}" fill="#fff" text-anchor="middle">DEMO</text></g>')
    i = s.rfind("</svg>")
    if i < 0: raise SystemExit(f"badge.py: {path} 不是完整的 SVG")
    open(path, "w", encoding="utf-8").write(s[:i] + mark + s[i:])

for p in sys.argv[1:]:
    png(p) if p.endswith(".png") else svg(p)
print(f"badge.py: 已给 {len(sys.argv) - 1} 个图标加 DEMO 标记")
