#!/usr/bin/env python3
"""Stream 5 smoothed musical frequency bands (0.16..1.00) from the desktop output monitor."""
import re
import signal
import sys

import gi

gi.require_version('Gst', '1.0')
from gi.repository import GLib, Gst  # noqa: E402

Gst.init(None)

FLOOR_DB = -62.0
SILENCE_DB = -64.0
GROUPS = (
    (1, 3),    # Outer left: low-mid punch (250-750 Hz)
    (0, 2),    # Inner left: sub-bass & kick (0-500 Hz)
    (0, 5),    # Center: full beat + vocal core (0-1250 Hz)
    (3, 10),   # Inner right: vocals & lead (750-2500 Hz)
    (10, 28),  # Outer right: hi-hat & sparkle (2500-7000 Hz)
)
MAG_RE = re.compile(r'magnitude=\(float\)\{([^}]+)\}')

pipeline = Gst.parse_launch(
    'pulsesrc device=@DEFAULT_MONITOR@ ! audioconvert ! audioresample ! '
    'audio/x-raw,channels=1,rate=16000 ! '
    'spectrum bands=32 threshold=-72 interval=33000000 post-messages=true message-magnitude=true ! '
    'fakesink sync=false'
)
bus = pipeline.get_bus()
bus.add_signal_watch()
loop = GLib.MainLoop()

levels = [0.18] * 5
peak_db = -18.0


def stop(*_args):
    loop.quit()


def on_message(_bus, msg):
    global peak_db
    if msg.type == Gst.MessageType.ERROR or msg.type == Gst.MessageType.EOS:
        loop.quit()
        return
    if msg.type != Gst.MessageType.ELEMENT:
        return
    struct = msg.get_structure()
    if not struct or struct.get_name() != 'spectrum':
        return
    match = MAG_RE.search(struct.to_string())
    if not match:
        return
    bins = [float(x) for x in match.group(1).split(',')]
    if len(bins) < 28:
        return
    raw = [max(bins[lo:hi]) for lo, hi in GROUPS]
    frame_peak = max(raw)
    if frame_peak <= SILENCE_DB:
        targets = [0.16] * 5
        peak_db = max(-24.0, peak_db - 0.15)
    else:
        peak_db = max(frame_peak, peak_db * 0.985 + frame_peak * 0.015, -28.0)
        span = max(14.0, peak_db - FLOOR_DB)
        targets = []
        for i, db in enumerate(raw):
            norm = max(0.0, min(1.0, (db - FLOOR_DB) / span))
            # Slight dynamic curve makes kicks and snare hits pop cleanly.
            shaped = norm ** 1.15
            boost = 1.0 if i == 2 else 0.92 if i in (1, 3) else 0.82
            targets.append(0.16 + 0.84 * min(1.0, shaped * boost))
    for i in range(5):
        alpha = 0.68 if targets[i] > levels[i] else 0.22
        levels[i] += (targets[i] - levels[i]) * alpha
    try:
        sys.stdout.write(','.join(f'{v:.3f}' for v in levels) + '\n')
        sys.stdout.flush()
    except BrokenPipeError:
        loop.quit()


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
bus.connect('message', on_message)
if pipeline.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
    sys.exit(1)
try:
    loop.run()
finally:
    pipeline.set_state(Gst.State.NULL)
