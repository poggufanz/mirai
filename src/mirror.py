#!/usr/bin/env python3
"""Lightweight horizontal-flipped webcam mirror frame streamer for Mirai."""
import os
import signal
import struct
import sys

import gi

gi.require_version('Gst', '1.0')
from gi.repository import GLib, Gst

Gst.init(None)

WIDTH = 280
HEIGHT = 158
FPS = 12
MAX_FRAME = 256 * 1024


def build_pipeline(source_desc: str):
    desc = (
        f'{source_desc} ! '
        'videoconvert ! '
        'videoscale ! '
        f'video/x-raw,width={WIDTH},height={HEIGHT} ! '
        'videorate ! '
        f'video/x-raw,framerate={FPS}/1 ! '
        'videoflip method=horizontal-flip ! '
        'jpegenc quality=72 ! '
        'appsink name=sink emit-signals=true max-buffers=1 drop=true sync=false'
    )
    return Gst.parse_launch(desc)


def try_start():
    for src in ('pipewiresrc do-timestamp=true', 'v4l2src'):
        try:
            pipe = build_pipeline(src)
        except Exception:
            continue
        ret = pipe.set_state(Gst.State.PLAYING)
        if ret == Gst.StateChangeReturn.FAILURE:
            pipe.set_state(Gst.State.NULL)
            continue
        state_ret, state, _ = pipe.get_state(2 * Gst.SECOND)
        if state_ret != Gst.StateChangeReturn.FAILURE and state in (Gst.State.PLAYING, Gst.State.PAUSED):
            return pipe
        pipe.set_state(Gst.State.NULL)
    return None


def main():
    pipe = try_start()
    if pipe is None:
        sys.stderr.write('NO_CAMERA\n')
        sys.stderr.flush()
        return 2

    loop = GLib.MainLoop()
    sink = pipe.get_by_name('sink')
    stdout = sys.stdout.buffer

    def stop(*_args):
        if loop.is_running():
            loop.quit()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    def on_sample(appsink):
        sample = appsink.emit('pull-sample')
        if not sample:
            return Gst.FlowReturn.OK
        buf = sample.get_buffer()
        if not buf:
            return Gst.FlowReturn.OK
        ok, mapinfo = buf.map(Gst.MapFlags.READ)
        if not ok:
            return Gst.FlowReturn.OK
        try:
            data = bytes(mapinfo.data)
            if 0 < len(data) <= MAX_FRAME:
                stdout.write(struct.pack('>I', len(data)))
                stdout.write(data)
                stdout.flush()
        except BrokenPipeError:
            GLib.idle_add(stop)
            return Gst.FlowReturn.EOS
        finally:
            buf.unmap(mapinfo)
        return Gst.FlowReturn.OK

    sink.connect('new-sample', on_sample)

    bus = pipe.get_bus()
    bus.add_signal_watch()

    def on_msg(_bus, msg):
        if msg.type in (Gst.MessageType.ERROR, Gst.MessageType.EOS):
            stop()

    bus.connect('message', on_msg)
    try:
        loop.run()
    finally:
        pipe.set_state(Gst.State.NULL)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
