"""Verify the bundled local helper with actual Indonesian text and language data."""
from io import BytesIO
from pathlib import Path
from subprocess import check_output

from PIL import Image, ImageDraw, ImageFont

fonts = Path('/usr/share/fonts/truetype/ubuntu')
font = ImageFont.truetype(str(next(fonts.glob('UbuntuSans[[]*.ttf'))), 48)
sample = 'Selamat pagi, jadwal rapat pukul 10.00'
image = Image.new('RGB', (1080, 110), 'white')
ImageDraw.Draw(image).text((20, 20), sample, font=font, fill='black')
buf = BytesIO()
image.save(buf, 'PNG')
for lang in ['ind', 'eng+ind']:
    result = check_output(['python3', 'dist/ocr.py', lang], input=buf.getvalue(), timeout=20)
    if result.decode().strip() != sample:
        raise SystemExit(f'Unexpected transcription for {lang}')
print('Offline Indonesian and multilingual OCR passed')
