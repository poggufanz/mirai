"""Decode the real stage captures and make a contact sheet at native scale."""
from pathlib import Path
import json
import os
from PIL import Image, ImageChops

out = Path(os.getenv('MIRAI_TEST_OUTPUT', '.verification/session'))
if os.getenv('MIRAI_TEST_HIDPI'):
    baseline = Image.open(out / 'baseline.png').convert('RGB')
    if baseline.size != (2880, 1800):
        raise SystemExit('HiDPI monitor does not have 2880 × 1800 physical pixels')
    bottom = 2 * int((out / 'panel-height').read_text())
    band = (0, bottom, baseline.width, bottom + 90)
    if not 48 <= bottom <= 100:
        raise SystemExit('HiDPI panel was not scaled to 200%')
    for mode in ('idle', 'media', 'volume', 'brightness', 'battery', 'notification'):
        with Image.open(out / f'{mode}.png') as capture:
            diff = ImageChops.difference(capture.convert('RGB').crop(band), baseline.crop(band))
            if diff.getbbox():
                raise SystemExit(f'HiDPI {mode} changed pixels below the top bar at {diff.getbbox()}')
    print(f'HiDPI captures passed at 200% scale and 125% text with the panel at {bottom}px.')
    raise SystemExit(0)
sheet = Image.new('RGB', (1104, 1060), '#292d39')
views = ['idle', 'media', 'expanded', 'volume', 'brightness', 'battery',
         'notification', 'live-notification', 'shelf', 'file', 'hover', 'long-track', 'wide-clock', 'calendar', 'focus', 'fullscreen', 'clock-12h', 'task-editor', 'tasks', 'timer', 'water', 'prayer', 'today', 'widgets', 'floating',
         'math', 'ask', 'translate', 'weather', 'ocr', 'ocr-preview',
         'multi', 'selected', 'text-card', 'clipboard', 'lyrics', 'split-lyrics', 'lyric-bar',
         'hub', 'hub-album', 'week', 'moon', 'full-calendar', 'keyboard', 'task-reminder', 'panel-24', 'panel-28', 'panel-36', 'panel-44',
         'warm-album', 'tasks-album', 'shelf-album', 'ask-album',
         'translate-ready', 'nav-rest', 'nav-media', 'nav-hub', 'nav-calendar', 'nav-shelf', 'nav-ai']
height_px = int((out / 'panel-height').read_text())
baseline = Image.open(out / 'baseline.png').convert('RGB')
below = (0, height_px, 1440, height_px + 45)
compact = {'idle', 'media', 'volume', 'brightness', 'battery', 'notification',
           'live-notification', 'wide-clock', 'focus', 'clock-12h', 'floating', 'ocr', 'lyric-bar',
           'keyboard', 'task-reminder'}
crops = []
for i, state in enumerate(views):
    with Image.open(out / (state + '.png')) as image:
        if image.size != (1440, 900):
            raise SystemExit(f'Wrong stage size for {state}')
        region = image.convert('RGB').crop((446, 0, 994, 456))
        if state in compact:
            diff = ImageChops.difference(image.convert('RGB').crop(below), baseline.crop(below))
            if diff.getbbox():
                raise SystemExit(f'{state} changed pixels below the {height_px}px panel at {diff.getbbox()}')
        if state.startswith('panel-'):
            h = int(state.split('-')[1])
            test = (0, h, 1440, h + 45)
            with Image.open(out / f'baseline-{h}.png') as base:
                diff = ImageChops.difference(image.convert('RGB').crop(test), base.convert('RGB').crop(test))
                if diff.getbbox():
                    raise SystemExit(f'{state} changed pixels below the top bar at {diff.getbbox()}')
        if any(not ImageChops.difference(region, other).getbbox() for other in crops):
            raise SystemExit(f'Duplicate capture for {state}')
        crops.append(region)
        if i < 10:
            y, height = [(0, 96), (100, 300), (404, 114), (522, 130), (656, 390)][i // 2]
            sheet.paste(region.crop((0, 0, 548, height)), (2 + 552 * (i % 2), 6 + y))
sheet.save(out.parent / 'views.png')
# Preserve native pixels, including the complete curved outline and both
# halves of Shelf. Crop heights follow Shell/GTK allocations measured in situ.
dimensions = json.loads((out / 'drawers.json').read_text())
for name, entry in dimensions.items():
    if entry['width'] != 488 or not 90 < entry['height'] <= 400:
        raise SystemExit(f'Invalid drawer dimensions for {name} {entry}')


def capture(name):
    return crops[views.index(name)]


# Keep the selected view and native scale identical while comparing each
# disclosure. Changing the clock or a card cannot mask a repeated header.
nav = ['nav-rest', 'nav-media', 'nav-hub', 'nav-calendar', 'nav-shelf', 'nav-ai']
strip = Image.new('RGB', (488, 54 * len(nav) - 2), '#444956')
headers = []
for i, name in enumerate(nav):
    header = capture(name).crop((30, height_px, 518, height_px + 52))
    if any(not ImageChops.difference(header, other).getbbox() for other in headers):
        raise SystemExit(f'Missing navigation change in {name}')
    headers.append(header)
    strip.paste(header, (0, i * 54))
strip.save(out.parent / 'navigation.png')


# A compositor restack can put the blur over the GTK text while leaving
# clicks and drags functional. Check the tray pixels after each transition.
for name in ('shelf', 'shelf-album', 'ocr-preview', 'file', 'reopened-shelf', 'multi', 'selected', 'text-card', 'clipboard'):
    rect = dimensions['multi' if name == 'selected' else name]
    top = height_px + rect['height'] - rect['tray']
    left = (548 - rect['width']) // 2
    # A reopened tray can legitimately match the preceding file view pixel for pixel.
    if name == 'reopened-shelf':
        with Image.open(out / 'reopened-shelf.png') as image:
            frame = image.convert('RGB').crop((446, 0, 994, 456))
    else:
        frame = capture(name)
    tray = frame.crop((left + 10, top + 2, left + rect['width'] - 10, top + rect['tray'] - 19))
    luma = tray.convert('L').histogram()
    light = sum(luma[180:]) > sum(luma[:125])
    ink = sum(luma[:130]) if light else sum(luma[125:])
    if ink < 200:
        raise SystemExit(f'GTK text or controls obscured in {name}')
    # Ignore the toolbar and entry. The drop hint or the first file card
    # must be painted on the initial frame, before any interaction.
    if name in ('shelf', 'shelf-album', 'ocr-preview', 'file', 'reopened-shelf'):
        content = tray.crop((18, 43, 320, 112))
        cluma = content.convert('L').histogram()
        cink = sum(cluma[:130]) if light else sum(cluma[125:])
        if cink < 100:
            raise SystemExit(f'Empty GTK content area in {name}')


def contact(filename, rows):
    heights = [height_px + max(dimensions[metric]['height'] for _, metric in pair) + 22 for pair in rows]
    gallery = Image.new('RGB', (1100, sum(heights) + 4 * (len(rows)-1)), '#444956')
    y = 0
    for pair, height in zip(rows, heights):
        for i, (name, _) in enumerate(pair):
            gallery.paste(capture(name).crop((0, 0, 548, height)), (552 * i, y))
        y += height + 4
    gallery.save(out.parent / filename)


contact('activities.png', [
    [('lyrics', 'lyrics'), ('hub', 'hub')],
    [('week', 'week'), ('ocr-preview', 'ocr-preview')],
    [('ask', 'ask'), ('prayer', 'prayer')],
])
contact('details.png', [
    [('today', 'today'), ('tasks', 'month')],
    [('translate-ready', 'translate-ready'), ('multi', 'multi')],
    [('task-editor', 'task-editor'), ('weather', 'weather')],
])
contact('tints.png', [
    [('warm-album', 'warm-album'), ('lyrics', 'lyrics')],
    [('hub-album', 'hub-album'), ('tasks-album', 'tasks-album')],
    [('shelf-album', 'shelf-album'), ('ask-album', 'ask-album')],
])
panel = Image.new('RGB', (548, 510), '#34343a')
for y, name, height in [(0, 'idle', 68), (70, 'clock-12h', 68), (140, 'wide-clock', 68),
                        (210, 'expanded', 300)]:
    panel.paste(capture(name).crop((0, 0, 548, height)), (0, y))
panel.save(out.parent / 'panel.png')
with Image.open(out / 'restored.png') as restored:
    if ImageChops.difference(restored.convert('RGB').crop(below),baseline.crop(below)).getbbox():
        raise SystemExit('Fullscreen left pixels below the top bar')
print(f'{len(views)} distinct stage captures validated. See .verification/views.png')
