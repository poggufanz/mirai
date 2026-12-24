import {column, motionAllowed, pop, slideIn} from './compat';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import {lyricKaraoke} from '../core/lyrics';
import type {Lyrics} from '../core/services';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {clamp, formatTime} from '../core/format';
import {Lifetime} from '../core/lifetime';
import type {Media, MprisController} from '../core/mpris';
import {matchAppStream} from '../core/state';
import {
  action,
  button,
  center,
  icon,
  iconButton,
  label,
  listButton,
  row,
  scrollable,
  singleLine,
  space,
  stack,
} from './widgets';

class Marquee {
  readonly actor = new St.Widget({
    clip_to_allocation: true,
    x_expand: true,
    layout_manager: new Clutter.BinLayout(),
  });
  private track = new St.BoxLayout({x_expand: true, x_align: Clutter.ActorAlign.FILL});
  private primary: St.Label;
  private spacer = new St.Widget({visible: false});
  private clone: St.Label;
  private life = new Lifetime();
  private timeline?: Clutter.Timeline;
  private scrolling = false;
  private value = '';

  constructor(
    style: string,
    private wrapDefault = false,
  ) {
    this.primary = label('', style, wrapDefault);
    this.clone = label('', style, false);
    this.clone.visible = false;
    this.clone.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
    this.track.add_child(this.primary);
    this.track.add_child(this.spacer);
    this.track.add_child(this.clone);
    this.actor.add_child(this.track);
    this.actor.connect('notify::mapped', () => {
      if (!this.actor.mapped) this.stop();
      else this.life.after('sync', 16, () => this.sync());
    });
    this.actor.connect('notify::allocation', () => {
      if (this.scrolling && this.actor.mapped) this.life.after('sync', 16, () => this.sync());
    });
  }

  get text() {
    return this.value;
  }

  set text(next: string) {
    if (this.value === next) return;
    this.value = next;
    this.primary.text = next;
    this.clone.text = next;
    this.stop();
    if (this.actor.mapped) this.life.after('sync', 16, () => this.sync());
  }

  set visible(show: boolean) {
    this.actor.visible = show;
    if (!show) this.stop();
    else if (this.actor.mapped) this.life.after('sync', 16, () => this.sync());
  }

  setMode(scroll: boolean) {
    if (this.scrolling === scroll) return;
    this.scrolling = scroll;
    this.actor.width = scroll ? 0 : -1;
    this.track.x_align = scroll ? Clutter.ActorAlign.START : Clutter.ActorAlign.FILL;
    this.primary.clutter_text.set_line_wrap(!scroll && this.wrapDefault);
    this.primary.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
    this.stop();
    if (this.actor.mapped) this.life.after('sync', 16, () => this.sync());
  }

  sync() {
    if (this.life.closed || !this.scrolling || !this.actor.mapped || !this.actor.visible || !this.value) {
      this.stop();
      if (!this.scrolling) this.primary.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
      return;
    }
    const available = this.actor.width;
    if (available <= 0) return;
    const textWidth = this.primary.get_preferred_width(-1)[1];
    if (textWidth <= available + 1) {
      this.stop();
      this.primary.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
      return;
    }
    if (!motionAllowed()) {
      this.stop();
      this.primary.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
      return;
    }
    this.primary.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
    const factor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const gap = Math.round(28 * factor);
    const distance = textWidth + gap;
    const pauseMs = 1200;
    const moveMs = Math.max(2500, Math.round((distance / (32 * factor)) * 1000));
    const totalMs = pauseMs + moveMs;
    if (this.timeline && this.spacer.width === gap && this.timeline.get_duration() === totalMs) return;
    this.stop();
    this.spacer.width = gap;
    this.spacer.visible = true;
    this.clone.visible = true;
    const timeline = (this.timeline = Clutter.Timeline.new_for_actor(this.actor, totalMs));
    timeline.set_repeat_count(-1);
    const pauseShare = pauseMs / totalMs;
    timeline.connect('new-frame', () => {
      const progress = timeline.get_progress();
      this.track.translation_x =
        progress <= pauseShare ? 0 : -distance * ((progress - pauseShare) / (1 - pauseShare));
    });
    timeline.start();
  }

  stop() {
    this.life.cancel('sync');
    this.timeline?.stop();
    this.timeline = undefined;
    this.track.translation_x = 0;
    this.spacer.visible = false;
    this.clone.visible = false;
  }

  destroy() {
    this.stop();
    this.life.close();
  }
}

export class MediaCard {
  readonly actor = new St.BoxLayout({style_class: 'mirai-media-split', x_expand: true});
  private leftCol = new St.BoxLayout({
    ...column,
    style_class: 'mirai-player',
    x_expand: true,
    clip_to_allocation: true,
  });
  private divider = new St.Widget({style_class: 'mirai-split-divider', y_expand: true, visible: false});
  private rightCol = new St.BoxLayout({
    ...column,
    style_class: 'mirai-split-right',
    x_expand: true,
    y_align: center,
    clip_to_allocation: true,
    visible: false,
  });
  private headerScroll = new St.ScrollView({
    x_expand: true,
    y_align: center,
    style_class: 'mirai-scroll',
    hscrollbar_policy: St.PolicyType.NEVER,
    overlay_scrollbars: true,
  });
  private art = icon('audio-x-generic-symbolic', 56);
  readonly small = icon('audio-x-generic-symbolic', 20);
  private title = new Marquee('mirai-title', true);
  private artist = new Marquee('mirai-muted', true);
  private seek = new Slider(0);
  private elapsed = label('0:00', 'mirai-caption');
  private duration = label('0:00', 'mirai-caption');
  readonly waves = new St.BoxLayout({style_class: 'mirai-wave', y_align: center, height: 20});
  private transport = new St.BoxLayout({style_class: 'mirai-transport', x_align: center});
  private lyricsToggle = iconButton('Toggle lyrics pane', 'view-dual-symbolic', () => {
    this.showSplitLyrics = !this.showSplitLyrics;
    this.applySplit();
    this.rerenderLyrics();
    this.resize();
  });
  private shuffleBtn = iconButton(
    'Shuffle',
    'media-playlist-shuffle-symbolic',
    () => this.command('Shuffle'),
    'mirai-transport-extra',
  );
  private back15 = iconButton(
    'Skip back 15 seconds',
    'media-seek-backward-symbolic',
    () => this.command('Seek', -15),
    'mirai-transport-extra',
  );
  private previous = iconButton('Previous', 'media-skip-backward-symbolic', () => this.command('Previous'));
  private play = iconButton(
    'Play',
    'media-playback-start-symbolic',
    () => this.command('PlayPause'),
    'mirai-play',
  );
  private next = iconButton('Next', 'media-skip-forward-symbolic', () => this.command('Next'));
  private fwd15 = iconButton(
    'Skip forward 15 seconds',
    'media-seek-forward-symbolic',
    () => this.command('Seek', 15),
    'mirai-transport-extra',
  );
  private loopBtn = iconButton(
    'Repeat',
    'media-playlist-repeat-symbolic',
    () => this.command('Loop'),
    'mirai-transport-extra',
  );
  private speedBtn = action(
    '1×',
    () => this.cycleSpeed(),
    'mirai-speed-chip',
  );
  private scope = new Lifetime();
  private syncing = false;
  private dragging = false;
  private volDragging = false;
  private editing = false;
  private split = false;
  private showSplitLyrics = true;
  private liveSpectrum = false;
  private wave?: Clutter.Timeline;
  private activeLyricLabel?: St.Label;
  private lastLyricsData?: Lyrics;
  private lastLyricsSource = '';
  private lastLyricsEnabled = true;
  private lastMedia?: Media;
  private lastKaraoke = '';
  private lastTrack?: string;
  private lastOutputSig = '';
  private outputsDirty = true;
  private lastInputSig = '';
  private inputsDirty = true;
  private volumeDirty = true;
  private mutedPrevVolume = 0.7;
  private sink = new Lifetime();
  private appSink = new Lifetime();
  private volume = new Slider(0);
  private muteBtn: St.Button;
  private volTargetBtn: St.Button;
  private sound: St.BoxLayout;
  private preferAppVolume = () => false;
  private setPreferAppVolume = (_next: boolean) => {};
  private syncVolumeFn = () => {};
  private updateMprisVolFn = (_level: number) => {};
  private syncOutputsFn = () => {};
  private syncInputsFn = () => {};
  private raisePlayerFn = () => {};
  private lastSource = '';
  private lastIdentity = '';
  private lastCount = 0;
  private outputLabel = singleLine('', 'mirai-caption');
  private outputChevron = icon('pan-down-symbolic', 13);
  private outputList = stack('mirai-output-list');
  private outputToggle: St.Button;
  private outputRow = stack('mirai-output-row');
  private outputsOpen = false;
  private outputIds = new Set<number>();
  private inputLabel = singleLine('', 'mirai-caption');
  private inputChevron = icon('pan-down-symbolic', 13);
  private inputList = stack('mirai-output-list');
  private inputToggle: St.Button;
  private inputRow = stack('mirai-output-row');
  private inputsOpen = false;
  private inputIds = new Set<number>();
  private lastLyricLayout = '';
  private lastOffsetDual?: boolean;
  private offsetSyncBtn?: St.Button;
  private source = new Marquee('mirai-caption', false);
  private cover: St.Button;
  private raiseBtn: St.Button;
  private lyricLines = stack('mirai-lyrics');
  private lyricOffsetRow = row();
  private lyricBody = stack();
  private lyricBox = scrollable(this.lyricBody, 124);
  private wrapLyrics = false;
  private lyricButton = listButton(
    'Wrap lyrics',
    () => {
      this.wrapLyrics = !this.wrapLyrics;
      this.lastLyric = '';
      this.rerenderLyrics();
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
    private retryLyrics: () => void = () => {},
    private shiftLyrics: (delta: number) => void = () => {},
    preferAppVolume: () => boolean = () => false,
    setPreferAppVolume: (next: boolean) => void = () => {},
    raisePlayer: () => void = () => {},
  ) {
    this.preferAppVolume = preferAppVolume;
    this.setPreferAppVolume = setPreferAppVolume;
    this.raisePlayerFn = raisePlayer;
    this.cover = button(
      'Open player',
      () => {
        if (this.lastCount > 1) this.cycle();
        else this.raisePlayerFn();
      },
      'mirai-cover',
    );
    this.raiseBtn = iconButton('Open player window', 'external-link-symbolic', () => this.raisePlayerFn(), 'mirai-small');
    this.raiseBtn.visible = false;
    this.muteBtn = iconButton('Mute', 'audio-volume-high-symbolic', () => this.toggleMute(), 'mirai-small');
    this.volTargetBtn = action(
      'System',
      () => {
        this.setPreferAppVolume(!this.preferAppVolume());
        this.syncVolumeFn();
      },
      'mirai-vol-target',
    );
    this.volTargetBtn.visible = false;
    this.sound = row(this.muteBtn, this.volume, this.volTargetBtn);
    for (let i = 0; i < 5; i++) {
      const bar = new St.Widget({style_class: 'mirai-bar', height: 16, y_align: center});
      bar.set_pivot_point(0.5, 0.5);
      this.waves.add_child(bar);
    }
    const header = new St.BoxLayout({style_class: 'mirai-media-row', clip_to_allocation: true});
    this.art.add_style_class_name('mirai-art');
    this.cover.set_child(this.art);
    header.add_child(this.cover);
    const copy = new St.BoxLayout({...column, style_class: 'mirai-copy', x_expand: true});
    copy.add_child(row(this.title.actor, this.raiseBtn));
    copy.add_child(this.artist.actor);
    copy.add_child(this.source.actor);
    this.headerScroll.set_child(copy);
    header.add_child(this.headerScroll);
    this.leftCol.add_child(header);
    this.lyricOffsetRow.visible = false;
    this.lyricBody.add_child(this.lyricButton);
    this.lyricBody.add_child(this.lyricOffsetRow);
    this.leftCol.add_child(this.lyricBox);
    const timeline = new St.BoxLayout({style_class: 'mirai-media-row'});
    this.seek.y_align = center;
    this.seek.accessible_name = 'Playback position';
    this.seek.add_style_class_name('mirai-seek');
    timeline.add_child(this.elapsed);
    timeline.add_child(this.seek);
    timeline.add_child(this.duration);
    this.leftCol.add_child(timeline);
    this.lyricsToggle.visible = false;
    this.shuffleBtn.visible = false;
    this.back15.visible = false;
    this.fwd15.visible = false;
    this.loopBtn.visible = false;
    this.speedBtn.visible = false;
    this.transport.add_child(this.lyricsToggle);
    this.transport.add_child(this.shuffleBtn);
    this.transport.add_child(this.back15);
    this.transport.add_child(this.previous);
    this.transport.add_child(this.play);
    this.transport.add_child(this.next);
    this.transport.add_child(this.fwd15);
    this.transport.add_child(this.loopBtn);
    this.transport.add_child(this.speedBtn);
    this.leftCol.add_child(this.transport);
    this.outputLabel.x_expand = true;
    this.outputToggle = listButton(
      'Switch audio output',
      () => {
        this.outputsOpen = !this.outputsOpen;
        this.outputList.visible = this.outputsOpen;
        this.outputChevron.icon_name = this.outputsOpen ? 'pan-up-symbolic' : 'pan-down-symbolic';
        if (this.outputsOpen && this.outputsDirty) this.syncOutputsFn();
        this.resize();
      },
      row(icon('audio-speakers-symbolic', 13), this.outputLabel, this.outputChevron),
      'mirai-output-btn',
    );
    this.outputList.visible = false;
    this.outputRow.visible = false;
    this.outputRow.add_child(this.outputToggle);
    this.outputRow.add_child(this.outputList);
    this.inputLabel.x_expand = true;
    this.inputToggle = listButton(
      'Switch microphone',
      () => {
        this.inputsOpen = !this.inputsOpen;
        this.inputList.visible = this.inputsOpen;
        this.inputChevron.icon_name = this.inputsOpen ? 'pan-up-symbolic' : 'pan-down-symbolic';
        if (this.inputsOpen && this.inputsDirty) this.syncInputsFn();
        this.resize();
      },
      row(icon('audio-input-microphone-symbolic', 13), this.inputLabel, this.inputChevron),
      'mirai-output-btn',
    );
    this.inputList.visible = false;
    this.inputRow.visible = false;
    this.inputRow.add_child(this.inputToggle);
    this.inputRow.add_child(this.inputList);
    this.leftCol.add_child(this.sound);
    this.leftCol.add_child(this.outputRow);
    this.leftCol.add_child(this.inputRow);
    this.actor.add_child(this.leftCol);
    this.actor.add_child(this.divider);
    this.actor.add_child(this.rightCol);
    this.actor.connect('notify::visible', () => {
      if (this.actor.visible) {
        if (this.volumeDirty) this.syncVolumeFn();
        if (this.outputsDirty) this.syncOutputsFn();
        if (this.inputsDirty) this.syncInputsFn();
      }
    });
    this.volume.add_style_class_name('mirai-seek');
    this.volume.accessible_name = 'Output volume';
    type MixerStreamLike = {
      id?: number;
      volume: number;
      is_muted: boolean;
      get_application_id?(): string | null;
      get_name?(): string | null;
      get_description?(): string | null;
      set_volume(v: number): boolean;
      push_volume(): void;
      change_is_muted(m: boolean): void;
      connect(signal: string, cb: () => void): number;
      disconnect(id: number): void;
    };
    const mixer = getMixerControl() as ReturnType<typeof getMixerControl> & {
      change_output?(device: unknown): void;
      change_input?(device: unknown): void;
      lookup_output_id?(id: number): {
        get_id?(): number;
        get_description?(): string;
        get_origin?(): string;
        get_stream_id?(): number;
      } | null;
      lookup_input_id?(id: number): {
        get_id?(): number;
        get_description?(): string;
        get_origin?(): string;
        get_stream_id?(): number;
      } | null;
      get_sinks?(): {id?: number; description?: string; name?: string}[];
      get_sources?(): {id?: number; description?: string; name?: string; is_event_stream?: boolean}[];
      get_default_source?(): {id?: number} | null;
      get_sink_inputs?(): MixerStreamLike[];
      lookup_stream_id?(id: number): MixerStreamLike | null;
      set_default_sink?(sink: unknown): void;
      set_default_source?(source: unknown): void;
    };
    let writing = false;
    let boundMode: 'sink' | 'app' | 'mpris' = 'sink';
    let boundAppStream: MixerStreamLike | null = null;
    const setMuteIcon = (level: number, muted: boolean) => {
      const band = muted || level <= 0.001 ? 'muted' : level < 0.34 ? 'low' : level < 0.67 ? 'medium' : 'high';
      (this.muteBtn.get_child() as St.Icon).icon_name = 'audio-volume-' + band + '-symbolic';
      this.muteBtn.accessible_name = muted || level <= 0.001 ? 'Unmute' : 'Mute';
    };
    this.toggleMuteFn = () => {
      if (boundMode === 'mpris') {
        const cur = clamp(this.lastMedia?.volume ?? 0, 0, 1);
        if (cur > 0.01) {
          this.mutedPrevVolume = cur;
          writing = true;
          this.volume.value = 0;
          writing = false;
          setMuteIcon(0, true);
          void this.command('Volume', 0);
        } else {
          const restore = this.mutedPrevVolume > 0.05 ? this.mutedPrevVolume : 0.7;
          writing = true;
          this.volume.value = restore;
          writing = false;
          setMuteIcon(restore, false);
          void this.command('Volume', restore);
        }
        return;
      }
      const stream = boundMode === 'app' ? boundAppStream : mixer.get_default_sink();
      if (!stream) return;
      stream.change_is_muted(!stream.is_muted);
    };
    const findAppStream = (): MixerStreamLike | null => {
      if (!this.lastMedia || this.lastMedia.track === '/preview' || !mixer.get_sink_inputs) return null;
      const inputs = mixer.get_sink_inputs() ?? [];
      const entries = inputs.map((s, idx) => ({
        id: s.id ?? idx,
        appId: s.get_application_id?.() ?? '',
        name: s.get_name?.() ?? '',
        description: s.get_description?.() ?? '',
      }));
      const matched = matchAppStream(this.lastSource, this.lastIdentity, entries);
      if (matched === undefined) return null;
      return inputs.find((s, idx) => (s.id ?? idx) === matched) ?? null;
    };
    const syncOutputs = () => {
      if (!this.actor.visible && !this.outputsOpen) {
        this.outputsDirty = true;
        return;
      }
      this.outputsDirty = false;
      const devices: {label: string; active: boolean; select: () => void}[] = [];
      const activeSink = mixer.get_default_sink();
      const activeSinkId = activeSink?.id ?? -1;
      for (const id of this.outputIds) {
        const dev = mixer.lookup_output_id?.(id);
        if (!dev) continue;
        const desc = dev.get_description?.() ?? 'Output';
        const origin = dev.get_origin?.();
        const text = origin && !desc.includes(origin) ? desc + ' · ' + origin : desc;
        devices.push({
          label: text,
          active: dev.get_stream_id?.() === activeSinkId,
          select: () => {
            mixer.change_output?.(dev);
            this.outputsOpen = false;
            this.outputList.visible = false;
            this.outputChevron.icon_name = 'pan-down-symbolic';
            syncOutputs();
            this.resize();
          },
        });
      }
      if (devices.length < 2 && mixer.get_sinks) {
        const sinks = mixer.get_sinks();
        if (sinks.length > 1) {
          devices.length = 0;
          for (const sink of sinks) {
            devices.push({
              label: sink.description || sink.name || 'Output',
              active: sink.id === activeSinkId,
              select: () => {
                mixer.set_default_sink?.(sink);
                this.outputsOpen = false;
                this.outputList.visible = false;
                this.outputChevron.icon_name = 'pan-down-symbolic';
                syncOutputs();
                this.resize();
              },
            });
          }
        }
      }
      this.outputRow.visible = devices.length > 1;
      if (!this.outputRow.visible) {
        this.lastOutputSig = '';
        this.outputsOpen = false;
        this.outputList.visible = false;
        this.outputList.destroy_all_children();
        return;
      }
      const sig = devices.map((d) => (d.active ? '*' : '') + d.label).join('\n');
      if (sig === this.lastOutputSig) return;
      this.lastOutputSig = sig;
      const current = devices.find((d) => d.active) ?? devices[0];
      this.outputLabel.text = current.label;
      this.outputList.destroy_all_children();
      for (const dev of devices) {
        const item = listButton(
          dev.label,
          dev.select,
          row(
            icon(dev.active ? 'object-select-symbolic' : 'audio-speakers-symbolic', 13),
            singleLine(dev.label, dev.active ? 'mirai-label' : 'mirai-caption'),
          ),
          'mirai-output-btn',
        );
        item.checked = dev.active;
        this.outputList.add_child(item);
      }
    };
    this.syncOutputsFn = syncOutputs;
    const syncInputs = () => {
      if (!this.actor.visible && !this.inputsOpen) {
        this.inputsDirty = true;
        return;
      }
      this.inputsDirty = false;
      const devices: {label: string; active: boolean; select: () => void}[] = [];
      const activeSrc = mixer.get_default_source?.();
      const activeSrcId = activeSrc?.id ?? -1;
      for (const id of this.inputIds) {
        const dev = mixer.lookup_input_id?.(id);
        if (!dev) continue;
        const desc = dev.get_description?.() ?? 'Microphone';
        const origin = dev.get_origin?.();
        const text = origin && !desc.includes(origin) ? desc + ' · ' + origin : desc;
        devices.push({
          label: text,
          active: dev.get_stream_id?.() === activeSrcId,
          select: () => {
            mixer.change_input?.(dev);
            this.inputsOpen = false;
            this.inputList.visible = false;
            this.inputChevron.icon_name = 'pan-down-symbolic';
            syncInputs();
            this.resize();
          },
        });
      }
      if (devices.length < 2 && mixer.get_sources) {
        const sources = mixer.get_sources().filter((s) => !s.is_event_stream && !(s.name ?? '').endsWith('.monitor'));
        if (sources.length > 1) {
          devices.length = 0;
          for (const src of sources) {
            devices.push({
              label: src.description || src.name || 'Microphone',
              active: src.id === activeSrcId,
              select: () => {
                mixer.set_default_source?.(src);
                this.inputsOpen = false;
                this.inputList.visible = false;
                this.inputChevron.icon_name = 'pan-down-symbolic';
                syncInputs();
                this.resize();
              },
            });
          }
        }
      }
      this.inputRow.visible = devices.length > 1;
      if (!this.inputRow.visible) {
        this.lastInputSig = '';
        this.inputsOpen = false;
        this.inputList.visible = false;
        this.inputList.destroy_all_children();
        return;
      }
      const sig = devices.map((d) => (d.active ? '*' : '') + d.label).join('\n');
      if (sig === this.lastInputSig) return;
      this.lastInputSig = sig;
      const current = devices.find((d) => d.active) ?? devices[0];
      this.inputLabel.text = current.label;
      this.inputList.destroy_all_children();
      for (const dev of devices) {
        const item = listButton(
          dev.label,
          dev.select,
          row(
            icon(dev.active ? 'object-select-symbolic' : 'audio-input-microphone-symbolic', 13),
            singleLine(dev.label, dev.active ? 'mirai-label' : 'mirai-caption'),
          ),
          'mirai-output-btn',
        );
        item.checked = dev.active;
        this.inputList.add_child(item);
      }
    };
    this.syncInputsFn = syncInputs;
    this.updateMprisVolFn = (vol: number) => {
      if (boundMode !== 'mpris' || this.volDragging) return;
      const level = clamp(vol, 0, 1);
      writing = true;
      this.volume.value = level;
      writing = false;
      setMuteIcon(level, level <= 0.001);
    };
    const syncVolume = () => {
      if (!this.actor.visible) {
        this.volumeDirty = true;
        return;
      }
      this.volumeDirty = false;
      this.sink.close();
      this.sink = new Lifetime();
      this.appSink.close();
      this.appSink = new Lifetime();
      const sinkStream = mixer.get_default_sink();
      const appStream = findAppStream();
      const canMprisVol = !!(this.lastMedia?.canVolume && this.lastMedia.track !== '/preview');
      const hasPerApp = !!appStream || canMprisVol;
      this.volTargetBtn.visible = hasPerApp;
      const wantApp = hasPerApp && this.preferAppVolume();
      const appLabel = (this.lastIdentity || this.lastSource || 'App').trim().slice(0, 11) || 'App';
      this.volTargetBtn.label = wantApp ? appLabel : 'System';
      this.volTargetBtn.checked = wantApp;
      const backend = appStream ? 'Mixer' : 'MPRIS';
      this.volTargetBtn.accessible_name = wantApp
        ? 'Controlling ' + appLabel + ' (' + backend + '). Switch to system volume'
        : 'Controlling system volume. Switch to ' + appLabel;
      boundAppStream = wantApp && appStream ? appStream : null;
      boundMode = wantApp ? (appStream ? 'app' : 'mpris') : 'sink';
      this.volume.accessible_name = wantApp ? 'Player volume' : 'Output volume';
      this.sound.visible = wantApp || !!sinkStream;
      if (boundMode === 'app' && boundAppStream) {
        const target = boundAppStream;
        const update = () => {
          if (this.volDragging) return;
          const level = clamp(target.is_muted ? 0 : target.volume / mixer.get_vol_max_norm(), 0, 1);
          writing = true;
          this.volume.value = level;
          writing = false;
          setMuteIcon(level, target.is_muted);
        };
        for (const key of ['volume', 'is-muted'] as const)
          this.appSink.signal(target, target.connect(`notify::${key}`, update));
        update();
      } else if (boundMode === 'mpris') {
        if (!this.volDragging) {
          const level = clamp(this.lastMedia?.volume ?? 1, 0, 1);
          writing = true;
          this.volume.value = level;
          writing = false;
          setMuteIcon(level, level <= 0.001);
        }
      } else if (sinkStream) {
        const update = () => {
          if (this.volDragging) return;
          const level = clamp(
            sinkStream.is_muted ? 0 : sinkStream.volume / mixer.get_vol_max_norm(),
            0,
            1,
          );
          writing = true;
          this.volume.value = level;
          writing = false;
          setMuteIcon(level, sinkStream.is_muted);
        };
        for (const key of ['volume', 'is-muted'] as const)
          this.sink.signal(sinkStream, sinkStream.connect(`notify::${key}`, update));
        update();
      }
    };
    this.syncVolumeFn = syncVolume;
    const volDrag: {connect(signal: 'drag-begin' | 'drag-end', fn: () => void): number} =
      this.volume as Slider & {
        connect(signal: 'drag-begin' | 'drag-end', fn: () => void): number;
      };
    volDrag.connect('drag-begin', () => {
      this.volDragging = true;
    });
    volDrag.connect('drag-end', () => {
      this.volDragging = false;
      if (boundMode === 'mpris') void this.command('Volume', clamp(this.volume.value, 0, 1));
    });
    this.volume.connect('notify::value', () => {
      if (writing || !this.volume.reactive) return;
      const next = clamp(this.volume.value, 0, 1);
      setMuteIcon(next, next <= 0.001);
      if (boundMode === 'mpris') {
        this.scope.after('mpris-vol', 80, () => void this.command('Volume', next));
        return;
      }
      const stream = boundMode === 'app' ? boundAppStream : mixer.get_default_sink();
      if (!stream) return;
      const value = Math.round(next * mixer.get_vol_max_norm());
      if (stream.set_volume(value)) stream.push_volume();
      if (stream.is_muted !== !value) stream.change_is_muted(!value);
    });
    this.scope.signal(
      mixer,
      mixer.connect('default-sink-changed', () => {
        syncVolume();
        syncOutputs();
      }),
    );
    this.scope.signal(mixer, mixer.connect('stream-added', syncVolume));
    this.scope.signal(mixer, mixer.connect('stream-removed', syncVolume));
    this.scope.signal(
      mixer,
      mixer.connect('output-added', (_m: unknown, id: number) => {
        this.outputIds.add(id);
        syncOutputs();
      }),
    );
    this.scope.signal(
      mixer,
      mixer.connect('output-removed', (_m: unknown, id: number) => {
        this.outputIds.delete(id);
        syncOutputs();
      }),
    );
    this.scope.signal(
      mixer,
      mixer.connect('active-output-update', () => syncOutputs()),
    );
    this.scope.signal(mixer, mixer.connect('default-source-changed', syncInputs));
    this.scope.signal(
      mixer,
      mixer.connect('input-added', (_m: unknown, id: number) => {
        this.inputIds.add(id);
        syncInputs();
      }),
    );
    this.scope.signal(
      mixer,
      mixer.connect('input-removed', (_m: unknown, id: number) => {
        this.inputIds.delete(id);
        syncInputs();
      }),
    );
    this.scope.signal(
      mixer,
      mixer.connect('active-input-update', () => syncInputs()),
    );
    syncVolume();
    syncOutputs();
    syncInputs();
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

  private toggleMuteFn = () => {};
  private toggleMute() {
    this.toggleMuteFn();
  }

  private cycleSpeed() {
    const m = this.lastMedia;
    if (!m || m.track === '/preview') return;
    const lo = m.minRate ?? 1;
    const hi = m.maxRate ?? 1;
    if (lo >= hi) return;
    const steps = [0.75, 1, 1.25, 1.5, 2].filter((r) => r >= lo - 0.001 && r <= hi + 0.001);
    if (steps.length < 2) return;
    const cur = m.rate ?? 1;
    const idx = steps.findIndex((r) => Math.abs(r - cur) < 0.08);
    const next = steps[(idx + 1) % steps.length];
    this.speedBtn.label = (Number.isInteger(next) ? next : next.toFixed(2).replace(/0$/, '')) + '×';
    void this.command('Rate', next);
  }

  private commit() {
    this.scope.cancel('seek');
    this.editing = false;
    if (this.seek.reactive) void this.command('SetPosition', this.seek.value);
  }

  setSpectrumLive(live: boolean) {
    if (this.liveSpectrum === live) return;
    this.liveSpectrum = live;
    if (live) {
      this.wave?.stop();
      this.wave = undefined;
    }
  }

  setSpectrumLevels(levels: number[]) {
    if (!this.liveSpectrum || !this.waves.visible || !motionAllowed()) return;
    const bars = this.waves.get_children();
    bars.forEach((bar, i) => {
      bar.scale_y = clamp(levels[i] ?? 0.16, 0.16, 1);
    });
  }

  animate(playing: boolean, compact: boolean) {
    if (this.liveSpectrum && playing && compact && motionAllowed()) {
      this.wave?.stop();
      this.wave = undefined;
      return;
    }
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

  private applySplit() {
    const dual = this.split && this.showSplitLyrics;
    this.lyricsToggle.visible = this.split;
    this.lyricsToggle.checked = dual;
    this.divider.visible = dual;
    this.rightCol.visible = dual;
    this.leftCol.style_class = this.split ? 'mirai-split-left' : 'mirai-player';
    this.transport.style_class = this.split ? 'mirai-transport mirai-split-transport' : 'mirai-transport';
    this.lyricLines.style_class = dual ? 'mirai-lyrics mirai-split-lyrics' : 'mirai-lyrics';
    this.leftCol.width = dual ? 0 : -1;
    this.rightCol.width = dual ? 0 : -1;
    this.headerScroll.width = dual ? 0 : -1;
    this.headerScroll.vscrollbar_policy = dual ? St.PolicyType.NEVER : St.PolicyType.AUTOMATIC;
    this.title.setMode(dual);
    this.artist.setMode(dual);
    this.source.setMode(dual);
    this.lyricBox.style = dual ? 'max-height: 158px;' : 'max-height: 124px;';
    // A long wrapped lyric can otherwise win the ScrollView's natural-height
    // negotiation on Mutter 51 and stretch the whole player below its header.
    // Keep the split pane bounded in actor pixels so the body scrolls inside it.
    this.lyricBox.height = dual ? 158 : -1;
    const parent = this.lyricBox.get_parent();
    if (dual) {
      if (parent !== this.rightCol) {
        parent?.remove_child(this.lyricBox);
        this.rightCol.add_child(this.lyricBox);
      }
    } else if (parent !== this.leftCol) {
      parent?.remove_child(this.lyricBox);
      this.leftCol.insert_child_at_index(this.lyricBox, 1);
    }
    if (this.lastMedia) this.syncExtras(this.lastMedia);
  }

  private syncExtras(m: Media) {
    this.shuffleBtn.visible = !!m.canShuffle;
    this.shuffleBtn.checked = !!m.shuffle;
    this.shuffleBtn.accessible_name = m.shuffle ? 'Shuffle on' : 'Shuffle off';
    this.loopBtn.visible = !!m.canLoop;
    this.loopBtn.checked = m.loop === 'Track' || m.loop === 'Playlist';
    (this.loopBtn.get_child() as St.Icon).icon_name =
      m.loop === 'Track' ? 'media-playlist-repeat-song-symbolic' : 'media-playlist-repeat-symbolic';
    this.loopBtn.accessible_name =
      m.loop === 'Track' ? 'Repeat track' : m.loop === 'Playlist' ? 'Repeat playlist' : 'Repeat off';
    const showSkip = m.seekable;
    this.back15.visible = showSkip;
    this.fwd15.visible = showSkip;
  }

  private rerenderLyrics() {
    if (this.lastLyricsData)
      this.lyrics(this.lastLyricsData, this.lastLyricsSource, this.lastCount, this.split, this.lastLyricsEnabled);
  }

  lyrics(data: Lyrics, source: string, count: number, split = false, lyricsEnabled = true) {
    if (this.split !== split) {
      this.split = split;
      if (split) this.showSplitLyrics = true;
      this.lastLyric = '';
    }
    this.applySplit();
    this.lastCount = count;
    this.lastLyricsSource = source;
    this.lastLyricsEnabled = lyricsEnabled;
    this.cover.reactive = this.cover.can_focus = count > 1 || !!(this.lastMedia?.canRaise || this.lastMedia?.desktopEntry);
    this.raiseBtn.visible = count > 1 && !!(this.lastMedia?.canRaise || this.lastMedia?.desktopEntry);
    this.source.visible = count > 1;
    this.source.text = count > 1 ? source + '  ·  Click artwork to switch' : '';

    const {lines, index, status, failed, offset = 0} = data;
    this.lastLyricsData = data;
    const dual = this.split && this.showSplitLyrics;
    const start = Math.max(0, Math.min(index - 1, lines.length - 3));
    const text = lines.slice(start, start + 3);
    const hint = dual && !lines.length && !status && !lyricsEnabled ? 'Turn on Synced lyrics in Preferences.' : '';
    const key = JSON.stringify([text, index, status, !!failed, offset, hint, dual, this.wrapLyrics]);
    if (this.lastLyric === key) return;
    this.lastLyric = key;
    this.lastKaraoke = '';
    this.activeLyricLabel = undefined;
    this.lyricBox.visible = dual || !!(lines.length || status);
    this.lyricBox.vscrollbar_policy = dual && lines.length ? St.PolicyType.NEVER : St.PolicyType.AUTOMATIC;
    this.lyricButton.reactive = this.lyricButton.can_focus = !dual && !!text.length;
    this.lyricButton.accessible_name = this.wrapLyrics ? 'Show three lines' : 'Wrap lyrics';
    this.lyricBody.vadjustment.value = 0;
    const layoutSig = `${Number(dual)}|${Number(this.wrapLyrics)}|${Number(!!(status || hint))}|${text.length}`;
    const canReuseLabels =
      !(status || hint) &&
      text.length > 0 &&
      this.lastLyricLayout === layoutSig &&
      this.lyricLines.get_n_children() === text.length &&
      this.lyricLines.get_children().every((c) => c instanceof St.Label);
    if (canReuseLabels) {
      const existing = this.lyricLines.get_children() as St.Label[];
      text.forEach((line, idx) => {
        const active = line === lines[index];
        const value = line.text || '♪';
        const item = existing[idx];
        item.style_class = dual
          ? active
            ? 'mirai-split-current'
            : 'mirai-split-dim'
          : active
            ? 'mirai-lyric mirai-accent'
            : 'mirai-lyric';
        item.text = value;
        if (active) {
          this.activeLyricLabel = item;
          slideIn(item, 6, 220);
        }
      });
    } else {
      this.lastLyricLayout = layoutSig;
      this.lyricLines.destroy_all_children();
      if (status || hint) {
        const msg = label(status || hint, 'mirai-muted', true);
        msg.x_expand = true;
        this.lyricLines.add_child(
          failed
            ? row(msg, space(), action('Retry lyrics', () => this.retryLyrics(), 'mirai-chip'))
            : msg,
        );
      }
      for (const line of text) {
        const active = line === lines[index];
        const value = line.text || '♪';
        const item = dual
          ? label(value, active ? 'mirai-split-current' : 'mirai-split-dim', true)
          : this.wrapLyrics
            ? label(value, active ? 'mirai-lyric mirai-accent' : 'mirai-lyric', true)
            : singleLine(value, active ? 'mirai-lyric mirai-accent' : 'mirai-lyric');
        this.lyricLines.add_child(item);
        if (active) {
          this.activeLyricLabel = item;
          slideIn(item, 6, 220);
        }
      }
    }
    this.lyricOffsetRow.visible = lines.length > 0;
    if (lines.length) {
      const tag = (offset > 0 ? '+' : '') + offset.toFixed(1) + 's';
      const syncText = offset === 0 ? 'Sync' : tag;
      if (this.offsetSyncBtn && this.lastOffsetDual === dual && this.lyricOffsetRow.get_n_children() > 0) {
        if (this.offsetSyncBtn.label !== syncText) this.offsetSyncBtn.label = syncText;
      } else {
        this.lastOffsetDual = dual;
        this.lyricOffsetRow.destroy_all_children();
        if (dual) this.lyricOffsetRow.add_child(space());
        this.lyricOffsetRow.add_child(action('−0.5s', () => this.shiftLyrics(-0.5), 'mirai-lyric-offset'));
        this.offsetSyncBtn = action(syncText, () => this.shiftLyrics(0), 'mirai-lyric-offset');
        this.lyricOffsetRow.add_child(this.offsetSyncBtn);
        this.lyricOffsetRow.add_child(action('+0.5s', () => this.shiftLyrics(0.5), 'mirai-lyric-offset'));
        if (!dual) this.lyricOffsetRow.add_child(space());
      }
    }
  }

  updateKaraoke(position: number, trackLength: number) {
    const data = this.lastLyricsData;
    const item = this.activeLyricLabel;
    if (!data || !item || data.index < 0 || !data.lines.length) return;
    const {spoken, upcoming} = lyricKaraoke(data.lines, data.index, position, trackLength);
    if (!spoken && !upcoming) return;
    const key = spoken + '|' + upcoming;
    if (key === this.lastKaraoke) return;
    this.lastKaraoke = key;
    if (!upcoming) {
      item.clutter_text.set_markup(GLib.markup_escape_text(spoken, -1));
      return;
    }
    const head = GLib.markup_escape_text(spoken, -1);
    const tail = GLib.markup_escape_text((spoken ? ' ' : '') + upcoming, -1);
    item.clutter_text.set_markup(head + '<span alpha="78%">' + tail + '</span>');
  }

  artwork(cover: Gio.Icon) {
    const fallback = new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});
    for (const art of [this.small, this.art]) {
      art.set_fallback_gicon(fallback);
      art.set_gicon(cover);
    }
  }

  setPlayerInfo(source: string, identity: string) {
    if (this.lastSource === source && this.lastIdentity === identity) return;
    this.lastSource = source;
    this.lastIdentity = identity;
    this.syncVolumeFn();
  }

  refreshVolumeTarget() {
    this.syncVolumeFn();
  }

  update(m: Media) {
    const prevVol = this.lastMedia?.volume;
    const prevCanVol = this.lastMedia?.canVolume;
    this.lastMedia = m;
    const canOpen = !!(m.canRaise || m.desktopEntry);
    this.cover.reactive = this.cover.can_focus = this.lastCount > 1 || canOpen;
    this.raiseBtn.visible = this.lastCount > 1 && canOpen;
    this.volume.reactive = this.volume.can_focus = m.track !== '/preview';
    const track = JSON.stringify([m.track, m.title, m.artist]);
    if (track !== this.lastTrack || prevCanVol !== m.canVolume) {
      this.syncVolumeFn();
    } else if (this.preferAppVolume() && prevVol !== m.volume) {
      this.updateMprisVolFn(m.volume ?? 1);
    }
    if (track !== this.lastTrack) {
      this.lastTrack = track;
      this.wrapLyrics = false;
      this.lastLyric = '';
      this.scope.cancel('seek');
      this.editing = false;
      this.title.text = m.title;
      this.artist.text = m.artist;
      slideIn(this.title.actor, 6, 210);
      slideIn(this.artist.actor, 6, 230);
      pop(this.art, 1.035, 210);
    }
    const nextPlay = m.playing ? 'Pause' : 'Play';
    const playChanged = this.play.accessible_name !== nextPlay;
    this.play.accessible_name = nextPlay;
    (this.play.get_child() as St.Icon).icon_name = m.playing
      ? 'media-playback-pause-symbolic'
      : 'media-playback-start-symbolic';
    if (playChanged) pop(this.play, 1.06, 200);
    for (const [b, enabled] of [
      [this.play, m.toggle],
      [this.previous, m.previous],
      [this.next, m.next],
    ] as const) {
      b.reactive = b.can_focus = enabled;
      b.opacity = enabled || m.track === '/preview' ? 255 : 92;
    }
    const canSpeed = m.track !== '/preview' && (m.minRate ?? 1) < (m.maxRate ?? 1);
    this.speedBtn.visible = canSpeed;
    if (canSpeed) {
      const rate = m.rate ?? 1;
      this.speedBtn.label = (Number.isInteger(rate) ? rate : rate.toFixed(2).replace(/0$/, '')) + '×';
    }
    this.syncExtras(m);
    this.seek.reactive = this.seek.can_focus = m.seekable;
    if (!this.dragging && !this.editing) {
      this.syncing = true;
      this.seek.value = clamp(m.position / m.length, 0, 1);
      this.syncing = false;
    }
    const current = this.dragging ? m.length * this.seek.value : m.position;
    this.elapsed.text = formatTime(current);
    this.duration.text = m.length
      ? this.split
        ? '-' + formatTime(Math.max(0, m.length - current))
        : formatTime(m.length)
      : 'Live';
  }

  destroy() {
    this.scope.close();
    this.sink.close();
    this.appSink.close();
    this.title.destroy();
    this.artist.destroy();
    this.source.destroy();
    this.animate(false, false);
  }
}
