"""Dark appearance check without a picture library: decode a PNG screenshot (8 bit, not interlaced) with the standard
library and count bright pixels (white text) in the area below the top bar. No bright pixels = text not visible.
Usage: python3 scripts/dark-check.py <file.png> [min fraction]   Exit 0 = text found."""
import struct
import sys
import zlib

path = sys.argv[1]
need = float(sys.argv[2]) if len(sys.argv) > 2 else 0.0015
data = open(path, "rb").read()
assert data[:8] == b"\x89PNG\r\n\x1a\n", "not a PNG"
pos, idat, w, h, depth, ctype = 8, b"", 0, 0, 8, 2
while pos < len(data):
    n, t = struct.unpack(">I4s", data[pos:pos + 8])
    body = data[pos + 8:pos + 8 + n]
    if t == b"IHDR":
        w, h, depth, ctype, _, _, il = struct.unpack(">IIBBBBB", body)
        assert depth == 8 and il == 0, "unsupported PNG"
    elif t == b"IDAT":
        idat += body
    pos += 12 + n
bpp = {2: 3, 6: 4, 0: 1, 4: 2}[ctype]
raw = zlib.decompress(idat)
stride = w * bpp
prev = bytearray(stride)
bright = total = 0
p = 0
for y in range(h):
    f = raw[p]
    line = bytearray(raw[p + 1:p + 1 + stride])
    p += 1 + stride
    for i in range(stride):
        a = line[i - bpp] if i >= bpp else 0
        b = prev[i]
        c = prev[i - bpp] if i >= bpp else 0
        if f == 1:
            line[i] = (line[i] + a) & 255
        elif f == 2:
            line[i] = (line[i] + b) & 255
        elif f == 3:
            line[i] = (line[i] + ((a + b) >> 1)) & 255
        elif f == 4:
            pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
            pr = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
            line[i] = (line[i] + pr) & 255
    prev = line
    if y < h * 0.12:
        continue  # status bar and clock
    for x in range(0, w, 2):
        r, g, bl = line[x * bpp], line[x * bpp + 1 if bpp > 1 else 0], line[x * bpp + 2 if bpp > 2 else 0]
        if min(r, g, bl) > 190:
            bright += 1
        total += 1
frac = bright / max(total, 1)
print(f"{path}: bright pixel fraction {frac:.5f} (need {need})")
sys.exit(0 if frac >= need else 1)
