#!/usr/bin/env python3
"""Stream 5 smoothed musical frequency bands (0.16..1.00) from the desktop output monitor."""
import re
import signal
import subprocess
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
SINK_RE = re.compile(r'^[A-Za-z0-9._:@-]+$')


def find_pulse_monitor():
    try:
        sink = subprocess.check_output(
            ['pactl', 'get-default-sink'], text=True, stderr=subprocess.DEVNULL, timeout=1.0
        ).strip()
        if not sink or not SINK_RE.match(sink) or sink.endswith('.monitor'):
            return None
        monitor = sink + '.monitor'
        sources = subprocess.check_output(
            ['pactl', 'list', 'short', 'sources'], text=True, stderr=subprocess.DEVNULL, timeout=1.0
        )
        for row in sources.splitlines():
            cols = row.split()
            if len(cols) >= 2 and cols[1] == monitor:
                return monitor
    except Exception:
        return None
    return None


def make_source():
    # Prefer native passive PipeWire sink-monitor capture:
    # - stream.capture.sink=true + node.dont-fallback=true guarantees we NEVER open a
    #   microphone (no GNOME orange mic privacy icon, no Bluetooth HFP/HSP quality drop).
    # - node.passive=true prevents forcing PipeWire's audio sink to a small quantum/latency,
    #   eliminating speaker/headphone crackling and buffer underruns.
    if Gst.ElementFactory.find('pipewiresrc') is not None:
        src = Gst.ElementFactory.make('pipewiresrc', 'src')
        if src is not None:
            props = Gst.Structure.new_empty('props')
            for key, value in (
                ('media.type', 'Audio'),
                ('media.category', 'Capture'),
                ('media.role', 'DSP'),
                ('stream.capture.sink', 'true'),
                ('stream.monitor', 'true'),
                ('node.passive', 'true'),
                ('node.dont-fallback', 'true'),
                ('node.autoconnect', 'true'),
                ('application.name', 'Mirai'),
            ):
                props.set_value(key, value)
            src.set_property('do-timestamp', True)
            src.set_property('stream-properties', props)
            return src
    # PulseAudio fallback: require an explicitly verified *.monitor source so pulsesrc
    # can never silently fall back to the default microphone, and use relaxed buffering
    # (50ms latency / 120ms buffer) so the hardware sink quantum stays untouched.
    if Gst.ElementFactory.find('pulsesrc') is not None:
        monitor = find_pulse_monitor()
        if monitor:
            src = Gst.ElementFactory.make('pulsesrc', 'src')
            if src is not None:
                props = Gst.Structure.new_empty('props')
                props.set_value('media.role', 'abstract')
                props.set_value('application.name', 'Mirai')
                src.set_property('device', monitor)
                src.set_property('buffer-time', 120000)
                src.set_property('latency-time', 50000)
                src.set_property('stream-properties', props)
                return src
    return None


def build_pipeline():
    src = make_source()
    if src is None:
        return None
    pipe = Gst.Pipeline.new('mirai-spectrum')
    # Keep upstream at native sink sample rates (>= 44.1 kHz) so GStreamer downsamples
    # locally instead of negotiating 16 kHz on PipeWire/PulseAudio.
    native_caps = Gst.ElementFactory.make('capsfilter', 'native')
    native_caps.set_property('caps', Gst.Caps.from_string('audio/x-raw,rate=[44100,192000]'))
    conv = Gst.ElementFactory.make('audioconvert', 'conv')
    resamp = Gst.ElementFactory.make('audioresample', 'resamp')
    fft_caps = Gst.ElementFactory.make('capsfilter', 'fft')
    fft_caps.set_property('caps', Gst.Caps.from_string('audio/x-raw,channels=1,rate=16000'))
    spec = Gst.ElementFactory.make('spectrum', 'spec')
    spec.set_property('bands', 32)
    spec.set_property('threshold', -72)
    spec.set_property('interval', 33000000)
    spec.set_property('post-messages', True)
    spec.set_property('message-magnitude', True)
    sink = Gst.ElementFactory.make('fakesink', 'sink')
    sink.set_property('sync', False)
    elements = (src, native_caps, conv, resamp, fft_caps, spec, sink)
    if any(el is None for el in elements):
        return None
    for el in elements:
        pipe.add(el)
    for a, b in zip(elements, elements[1:]):
        if not a.link(b):
            return None
    return pipe


pipeline = build_pipeline()
if pipeline is None:
    sys.exit(1)
bus = pipeline.get_bus()
bus.add_signal_watch()
loop = GLib.MainLoop()

levels = [0.18] * 5
peak_db = -18.0


def stop(*_args):
    loop.quit()


def extract_magnitudes(struct):
    try:
        vals = struct.get_value('magnitude')
        if isinstance(vals, (list, tuple)):
            return [float(x) for x in vals]
        size = Gst.ValueList.get_size(vals)
        if size >= 28:
            return [float(Gst.ValueList.get_value(vals, i)) for i in range(size)]
    except Exception:
        pass
    match = MAG_RE.search(struct.to_string())
    if not match:
        return None
    return [float(x) for x in match.group(1).split(',')]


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
    bins = extract_magnitudes(struct)
    if not bins or len(bins) < 28:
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
