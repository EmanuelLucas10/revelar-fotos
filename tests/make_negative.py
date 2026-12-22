"""Simula a foto de um negativo 35 mm sobre uma luz branca, para testar o app.

Uso: python tests/make_negative.py foto.jpg saida.jpg [color|bw]
"""
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

src, dst, kind = sys.argv[1], sys.argv[2], (sys.argv[3:] or ["color"])[0]
rng = np.random.default_rng(1)
im = Image.open(src).convert("RGB")
W, H = im.size
if W / H > 1.5: im = im.crop(((W - int(H * 1.5)) // 2, 0, (W + int(H * 1.5)) // 2, H))
else: im = im.crop((0, (H - int(W / 1.5)) // 2, W, (H + int(W / 1.5)) // 2))
fw, fh = 1500, 1000
im = im.resize((fw, fh), Image.LANCZOS)
s = np.asarray(im, float) / 255
lin = np.where(s <= .04045, s / 12.92, ((s + .055) / 1.055) ** 2.4)
if kind == "bw": lin = np.repeat((lin @ [.3, .59, .11])[..., None], 3, 2)
logE = np.log10(lin + .004) + 2.4                       # 0..2.4
if kind == "bw":
    dens, base = logE * .55, np.array([.12, .12, .13])
else:
    dens = logE * np.array([.52, .60, .66])             # gama diferente por camada
    dens = dens @ np.array([[.94, .05, .01], [.04, .92, .06], [.01, .06, .93]])
    base = np.array([.22, .58, .92])                    # máscara laranja
CW, CH = 2400, 1800
D = np.zeros((CH, CW, 3))                               # mesa de luz
x, y = 430, 420
strip = Image.new("L", (CW, CH), 0); d = ImageDraw.Draw(strip)
d.rectangle((0, y - 210, CW, y + fh + 210), fill=255)
for k in range(-1, 20):
    for yy in (y - 160, y + fh + 50):
        d.rounded_rectangle((k * 190 + 30, yy, k * 190 + 110, yy + 110), 18, fill=0)
m = np.asarray(strip)[..., None] / 255
D += base * m
D[y:y + fh, x:x + fw] += dens
for nx in (x - fw - 80, x + fw + 80):                   # fotogramas vizinhos
    a, b = max(0, nx), min(CW, nx + fw)
    if b > a: D[y:y + fh, a:b] += dens[:, a - nx:b - nx]
T = 10 ** -D * np.array([1, .97, .9]) * .93
yy, xx = np.mgrid[0:CH, 0:CW]
T *= (1 - .18 * (((xx / CW - .5) ** 2 + (yy / CH - .5) ** 2) / .5))[..., None]
T += rng.normal(0, .003, T.shape) * np.sqrt(T + .05) * 3
T = np.clip(T, 0, 1)
o = np.where(T <= .0031308, T * 12.92, 1.055 * T ** (1 / 2.4) - .055)
Image.fromarray((o * 255 + .5).astype("u1")).filter(ImageFilter.GaussianBlur(.7)).save(dst, quality=93)
