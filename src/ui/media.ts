import {column, motionAllowed} from './compat';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import type {Lyrics} from '../core/services';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {clamp, formatTime} from '../core/format';
import {Lifetime} from '../core/lifetime';
import type {Media, MprisController} from '../core/mpris';
import {
  button,
  center,
  icon,
  iconButton,
  label,
  listButton,
  row,
  scrollable,
  singleLine,
  stack,
} from './widgets';

export class MediaCard {
  readonly actor = new St.BoxLayout({...column, style_class: 'mirai-player'});
  private art = icon('audio-x-generic-symbolic', 56);
  readonly small = icon('audio-x-generic-symbolic', 20);
  private title = label('', 'mirai-title', true);
  private artist = label('', 'mirai-muted', true);
  private seek = new Slider(0);
  private elapsed = label('0:00', 'mirai-caption');
  private duration = label('0:00', 'mirai-caption');
  readonly waves = new St.BoxLayout({style_class: 'mirai-wave', y_align: center, height: 20});
  private transport = new St.BoxLayout({style_class: 'mirai-transport', x_align: center});
  private previous = iconButton('Previous', 'media-skip-backward-symbolic', () => this.command('Previous'));
  private play = iconButton(
    'Play',
    'media-playback-start-symbolic',
    () => this.command('PlayPause'),
    'mirai-play',
  );
  private next = iconButton('Next', 'media-skip-forward-symbolic', () => this.command('Next'));
  private scope = new Lifetime();
  private syncing = false;
  private dragging = false;
  private editing = false;
  private wave?: Clutter.Timeline;
  private lastTrack?: string;
  private sink = new Lifetime();
  private volume = new Slider(0);
  private sound = row(icon('audio-volume-high-symbolic', 15), this.volume);
  private source = label('', 'mirai-caption');
  private cover = button('Switch player', () => this.cycle(), 'mirai-cover');
  private lyricLines = stack('mirai-lyrics');
  private lyricBody = stack();
  private lyricBox = scrollable(this.lyricBody, 124);
  private wrapLyrics = false;
  private lyricButton = listButton(
    'Wrap lyrics',
    () => {
      this.wrapLyrics = !this.wrapLyrics;
      this.lastLyric = '';
      this.resize();
    },
    this.lyricLines,
    'mirai-lyric-button',
  );
  private lastLyric = '';

  constructor(
    private command: MprisController['control'],
    private cycle: () => void,
    private resize: () => void,
  ) {
    for (let i = 0; i < 5; i++) {
      const bar = new St.Widget({style_class: 'mirai-bar', height: 16, y_align: center});
      bar.set_pivot_point(0.5, 0.5);
      this.waves.add_child(bar);
    }
    const header = new St.BoxLayout({style_class: 'mirai-media-row'});
    this.art.add_style_class_name('mirai-art');
    this.cover.set_child(this.art);
    header.add_child(this.cover);
    const copy = new St.BoxLayout({...column, style_class: 'mirai-copy'});
    copy.add_child(this.title);
    copy.add_child(this.artist);
    copy.add_child(this.source);
    const scroll = new St.ScrollView({
      x_expand: true,
      y_align: center,
      style_class: 'mirai-scroll',
      hscrollbar_policy: St.PolicyType.NEVER,
      overlay_scrollbars: true,
    });
    scroll.set_child(copy);
    header.add_child(scroll);
    this.actor.add_child(header);
    this.lyricBody.add_child(this.lyricButton);
    this.actor.add_child(this.lyricBox);
    const timeline = new St.BoxLayout({style_class: 'mirai-media-row'});
    this.seek.y_align = center;
    this.seek.accessible_name = 'Playback position';
    this.seek.add_style_class_name('mirai-seek');
    timeline.add_child(this.elapsed);
    timeline.add_child(this.seek);
    timeline.add_child(this.duration);
    this.actor.add_child(timeline);
    this.transport.add_child(this.previous);
    this.transport.add_child(this.play);
    this.transport.add_child(this.next);
    this.actor.add_child(this.transport);
    this.actor.add_child(this.sound);
    this.volume.add_style_class_name('mirai-seek');
    this.volume.accessible_name = 'Output volume';
    const mixer = getMixerControl();
    let writing = false;
    const sync = () => {
      this.sink.close();
      this.sink = new Lifetime();
      const stream = mixer.get_default_sink();
      this.sound.visible = !!stream;
      if (!stream) return;
      const update = () => {
        writing = true;
        this.volume.value = clamp(stream.is_muted ? 0 : stream.volume / mixer.get_vol_max_norm(), 0, 1);
        writing = false;
      };
      for (const key of ['volume', 'is-muted'] as const)
        this.sink.signal(stream, stream.connect(`notify::${key}`, update));
      update();
    };
    this.volume.connect('notify::value', () => {
      if (writing || !this.volume.reactive) return;
      const stream = mixer.get_default_sink();
      if (!stream) return;
      const value = Math.round(this.volume.value * mixer.get_vol_max_norm());
      if (stream.set_volume(value)) stream.push_volume();
      if (stream.is_muted !== !value) stream.change_is_muted(!value);
    });
    this.scope.signal(mixer, mixer.connect('default-sink-changed', sync));
    sync();
    // Shell registers these two signals on its Slider subclass in ui/slider.js.
    const drag: {connect(signal: 'drag-begin' | 'drag-end', fn: () => void): number} = this.seek as Slider & {
      connect(signal: 'drag-begin' | 'drag-end', fn: () => void): number;
    };
    drag.connect('drag-begin', () => {
      this.dragging = true;
    });
    drag.connect('drag-end', () => {
      this.dragging = false;
      this.commit();
    });
    this.seek.connect('notify::value', () => {
      if (this.syncing || this.dragging || !this.seek.reactive) return;
      this.editing = true;
      this.scope.after('seek', 140, () => this.commit());
    });
  }

  private commit() {
    this.scope.cancel('seek');
    this.editing = false;
    if (this.seek.reactive) void this.command('SetPosition', this.seek.value);
  }

  animate(playing: boolean, compact: boolean) {
    const moving = playing && compact && motionAllowed();
    if (moving === !!this.wave) return;
    this.wave?.stop();
    this.wave = undefined;
    const bars = this.waves.get_children();
    if (!moving) {
      bars.forEach((bar, i) => {
        bar.scale_y = [0.35, 0.58, 0.88, 0.45, 0.25][i];
      });
      return;
    }
    const timeline = (this.wave = Clutter.Timeline.new_for_actor(this.waves, 1600));
    timeline.set_repeat_count(-1);
    timeline.connect('new-frame', () => {
      const phase = timeline.get_progress() * Math.PI * 2;
      bars.forEach((bar, i) => {
        bar.scale_y = 0.6 + 0.36 * Math.sin(phase * (2 + (i % 3)) + i * 1.7);
      });
    });
    timeline.start();
  }

  lyrics(data: Lyrics, source: string, count: number) {
    this.cover.reactive = this.cover.can_focus = count > 1;
    this.source.visible = count > 1;
    this.source.text = count > 1 ? source + '  ·  Click artwork to switch' : '';

    const {lines, index, status} = data;
    const start = Math.max(0, Math.min(index - 1, lines.length - 3));
    const text = lines.slice(start, start + 3);
    const key = JSON.stringify([text, index, status]);
    if (this.lastLyric === key) return;
    this.lastLyric = key;
    this.lyricLines.destroy_all_children();
    this.lyricBox.visible = !!(lines.length || status);
    this.lyricButton.reactive = this.lyricButton.can_focus = !!text.length;
    this.lyricButton.accessible_name = this.wrapLyrics ? 'Show three lines' : 'Wrap lyrics';
    this.lyricBody.vadjustment.value = 0;
    if (status) this.lyricLines.add_child(label(status, 'mirai-muted', true));
    for (const line of text) {
      const style = line === lines[index] ? 'mirai-lyric mirai-accent' : 'mirai-lyric';
      const value = line.text || '♪';
      this.lyricLines.add_child(this.wrapLyrics ? label(value, style, true) : singleLine(value, style));
    }
  }

  artwork(cover: Gio.Icon) {
    const fallback = new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});
    for (const art of [this.small, this.art]) {
      art.set_fallback_gicon(fallback);
      art.set_gicon(cover);
    }
  }

  update(m: Media) {
    this.volume.reactive = this.volume.can_focus = m.track !== '/preview';
    const track = JSON.stringify([m.track, m.title, m.artist]);
    if (track !== this.lastTrack) {
      this.lastTrack = track;
      this.wrapLyrics = false;
      this.lastLyric = '';
      this.scope.cancel('seek');
      this.editing = false;
      this.title.text = m.title;
      this.artist.text = m.artist;
    }
    this.play.accessible_name = m.playing ? 'Pause' : 'Play';
    (this.play.get_child() as St.Icon).icon_name = m.playing
      ? 'media-playback-pause-symbolic'
      : 'media-playback-start-symbolic';
    for (const [b, enabled] of [
      [this.play, m.toggle],
      [this.previous, m.previous],
      [this.next, m.next],
    ] as const) {
      b.reactive = b.can_focus = enabled;
      b.opacity = enabled || m.track === '/preview' ? 255 : 92;
    }
    this.seek.reactive = this.seek.can_focus = m.seekable;
    if (!this.dragging && !this.editing) {
      this.syncing = true;
      this.seek.value = clamp(m.position / m.length, 0, 1);
      this.syncing = false;
    }
    this.elapsed.text = formatTime(this.dragging ? m.length * this.seek.value : m.position);
    this.duration.text = m.length ? formatTime(m.length) : 'Live';
  }

  destroy() {
    this.scope.close();
    this.sink.close();
    this.animate(false, false);
  }
}
