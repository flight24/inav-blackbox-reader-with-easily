"""Generate the original application icon with Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parent.parent
size = 1024
image = Image.new('RGBA', (size, size))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((32, 32, 992, 992), radius=220, fill='#102936', outline='#287e9e', width=18)
for x in range(180, 950, 130):
    draw.line((x, 170, x, 860), fill='#204655', width=4)
for y in range(210, 900, 130):
    draw.line((150, y, 880, y), fill='#204655', width=4)
# Trailing telemetry waveform joins the aircraft's tail, flowing up-right.
trail = [(115, 806), (200, 806), (245, 734), (295, 884), (350, 670),
         (403, 773), (454, 665), (500, 665), (550, 615)]
draw.line(trail, fill='#183e4c', width=64, joint='curve')
draw.line(trail, fill='#36d6ec', width=30, joint='curve')
draw.ellipse((100, 791, 130, 821), fill='#36d6ec')
# Recognizable swept-wing aircraft, rotated 45 degrees from nose-up.
import math
plane = [(0,-260), (25,-230), (30,-80), (170,55), (170,95),
         (28,25), (22,145), (75,195), (75,222), (0,195),
         (-75,222), (-75,195), (-22,145), (-28,25),
         (-170,95), (-170,55), (-30,-80), (-25,-230)]
def project(point):
    x,y=point
    c=math.sqrt(.5)
    return (660+(x-y)*c, 400+(x+y)*c)
draw.polygon([project(p) for p in plane], fill='#ff981f')
draw.polygon([project(p) for p in [(0,-260),(0,195),(-75,222),(-75,195),(-22,145),(-28,25),(-170,95),(-170,55),(-30,-80),(-25,-230)]], fill='#ffc36c')
draw.line([project((0,-180)),project((0,-55))], fill='#183e4c', width=16)
image.resize((512, 512), Image.Resampling.LANCZOS).save(root / 'assets' / 'app-icon.png')
image.save(root / 'assets' / 'app-icon.ico', sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
print('Generated assets/app-icon.ico and app-icon.png')
