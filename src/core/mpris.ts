import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {clamp, metadata} from './format';
import {selectPlayer} from './state';
import {Lifetime} from './lifetime';

const busName = 'org.freedesktop.DBus';
const props = busName + '.Properties';
const path = '/org/mpris/MediaPlayer2';
const iface = 'org.mpris.MediaPlayer2.Player';
const prefix = 'org.mpris.MediaPlayer2.';
const now = () => GLib.get_monotonic_time() / 1e6;

export type LoopStatus = 'None' | 'Track' | 'Playlist';

export function nextLoop(status?: LoopStatus): LoopStatus {
  if (status === 'Playlist') return 'Track';
  if (status === 'Track') return 'None';
  return 'Playlist';
}

function asLoop(value: unknown): LoopStatus | undefined {
  return value === 'None' || value === 'Track' || value === 'Playlist' ? value : undefined;
}

export type Media = ReturnType<typeof metadata> & {
  playing: boolean;
  position: number;
  seekable: boolean;
  previous: boolean;
  next: boolean;
  toggle: boolean;
  shuffle?: boolean;
  loop?: LoopStatus;
  canShuffle?: boolean;
  canLoop?: boolean;
  volume?: number;
  canVolume?: boolean;
  rate?: number;
  minRate?: number;
  maxRate?: number;
  canRaise?: boolean;
  desktopEntry?: string;
};
type Player = {
  name: string;
  scope: Lifetime;
  playing: boolean;
  order: number;
  data?: Media;
  identity?: string;
  canRaise?: boolean;
  desktopEntry?: string;
  minRate?: number;
  maxRate?: number;
  stamp: number;
  rate: number;
  revision: number;
  failures: number;
};

export class MprisController {
  private scope = new Lifetime();
  private cancel = new Gio.Cancellable();
  private bus = Gio.DBus.session;
  private players = new Map<string, Player>();
  private active?: Player;
  private order = 0;
  private choice?: string;
  private tracking = false;
  private fastClock = true;

  setTracking(active: boolean, fast = true) {
    if (this.tracking === active && this.fastClock === fast) return;
    const wasTracking = this.tracking;
    this.tracking = active;
    this.fastClock = fast;
    if (!active) {
      this.scope.cancel('clock');
      return;
    }
    if (this.active?.playing) {
      this.publish();
      if (!wasTracking) void this.refresh(this.active);
    }
  }

  get count() {
    return [...this.players.values()].filter((player) => player.data).length;
  }

  get source() {
    return this.active?.name.slice(prefix.length).split('.')[0] ?? '';
  }

  get identity() {
    return this.active?.identity ?? this.source;
  }

  cycle() {
    const choices = [...this.players.values()].filter((player) => player.data);
    if (!this.active || choices.length < 2) return;
    this.choice = choices[(choices.indexOf(this.active) + 1) % choices.length].name;
    this.publish();
  }

  pause() {
    if (this.active?.playing && this.active.data?.toggle) void this.control('Pause');
  }

  constructor(private changed: (media?: Media) => void) {}

  start() {
    const id = this.bus.signal_subscribe(
      busName,
      busName,
      'NameOwnerChanged',
      '/org/freedesktop/DBus',
      null,
      Gio.DBusSignalFlags.NONE,
      (_bus, _sender, _path, _interface, _signal, args) => {
        const [name, old, owner] = args.deepUnpack<[string, string, string]>();
        if (!name.startsWith(prefix) || this.scope.closed) return;
        if (old) {
          this.players.get(name)?.scope.close();
          this.players.delete(name);
          this.publish();
        }
        if (owner) this.watch(name);
      },
    );
    this.scope.own(() => this.bus.signal_unsubscribe(id));
    void this.discover();
  }

  private async discover() {
    try {
      const result = await this.bus.call(
        busName,
        '/org/freedesktop/DBus',
        busName,
        'ListNames',
        null,
        new GLib.VariantType('(as)'),
        Gio.DBusCallFlags.NONE,
        2000,
        this.cancel,
      );
      for (const name of result.deepUnpack()[0]) if (name.startsWith(prefix)) this.watch(name);
    } catch (e) {
      if (!this.scope.closed) console.error(e);
    }
  }

  private watch(name: string) {
    if (this.players.has(name) || this.scope.closed) return;
    const player: Player = {
      name,
      scope: new Lifetime(),
      playing: false,
      order: 0,
      stamp: 0,
      rate: 1,
      revision: 0,
      failures: 0,
    };
    this.players.set(name, player);
    const propId = this.bus.signal_subscribe(
      name,
      props,
      'PropertiesChanged',
      path,
      iface,
      Gio.DBusSignalFlags.NONE,
      (_bus, _sender, _path, _iface, _signal, args) => {
        if (player.scope.closed) return;
        player.failures = 0;
        try {
          const [, changed, invalidated] = args.recursiveUnpack<
            [string, Record<string, unknown>, string[]]
          >();
          if (!player.data || invalidated.length > 0 || !changed || !Object.keys(changed).length) {
            player.scope.after('sync', 35, () => void this.refresh(player));
            return;
          }
          if (changed.PlaybackStatus === 'Stopped') {
            player.scope.cancel('sync');
            player.playing = false;
            player.data = undefined;
            this.publish();
            return;
          }
          const prevPos = this.position(player);
          const nextSong = changed.Metadata
            ? metadata(changed.Metadata as Record<string, unknown>)
            : null;
          const nextPlaying =
            typeof changed.PlaybackStatus === 'string'
              ? changed.PlaybackStatus === 'Playing'
              : player.playing;
          const trackChanged = !!nextSong && nextSong.track !== player.data.track;
          if (nextPlaying !== player.playing || trackChanged) player.order = ++this.order;
          player.playing = nextPlaying;
          if (typeof changed.Rate === 'number') player.rate = changed.Rate;
          const nextPosition =
            typeof changed.Position === 'number'
              ? changed.Position / 1e6
              : trackChanged
                ? 0
                : prevPos;
          player.stamp = now();
          const song = nextSong ?? player.data;
          const canSeek =
            typeof changed.CanSeek === 'boolean' ? changed.CanSeek : player.data.seekable;
          const canPause =
            typeof changed.CanPause === 'boolean'
              ? changed.CanPause
              : player.playing
                ? player.data.toggle
                : true;
          const canPlay =
            typeof changed.CanPlay === 'boolean'
              ? changed.CanPlay
              : !player.playing
                ? player.data.toggle
                : true;
          const nextLoopStatus = asLoop(changed.LoopStatus);
          const nextVolume =
            typeof changed.Volume === 'number' && Number.isFinite(changed.Volume)
              ? clamp(changed.Volume, 0, 1)
              : player.data.volume;
          player.data = {
            ...player.data,
            ...(nextSong ?? {}),
            playing: nextPlaying,
            position: nextPosition,
            seekable: !!canSeek && song.track.startsWith('/') && song.length > 0,
            previous:
              typeof changed.CanGoPrevious === 'boolean' ? changed.CanGoPrevious : player.data.previous,
            next: typeof changed.CanGoNext === 'boolean' ? changed.CanGoNext : player.data.next,
            toggle: !!(nextPlaying ? canPause : canPlay),
            shuffle: typeof changed.Shuffle === 'boolean' ? changed.Shuffle : player.data.shuffle,
            canShuffle: typeof changed.Shuffle === 'boolean' ? true : player.data.canShuffle,
            loop: nextLoopStatus ?? player.data.loop,
            canLoop: nextLoopStatus !== undefined ? true : player.data.canLoop,
            volume: nextVolume,
            canVolume:
              (typeof changed.Volume === 'number' && Number.isFinite(changed.Volume)) ||
              player.data.canVolume,
            rate: player.rate,
            minRate:
              typeof changed.MinimumRate === 'number' && Number.isFinite(changed.MinimumRate)
                ? changed.MinimumRate
                : player.data.minRate,
            maxRate:
              typeof changed.MaximumRate === 'number' && Number.isFinite(changed.MaximumRate)
                ? changed.MaximumRate
                : player.data.maxRate,
            canRaise: player.canRaise,
            desktopEntry: player.desktopEntry,
          };
          player.scope.cancel('sync');
          this.publish();
        } catch {
          player.scope.after('sync', 35, () => void this.refresh(player));
        }
      },
    );
    player.scope.own(() => this.bus.signal_unsubscribe(propId));
    const seekId = this.bus.signal_subscribe(
      name,
      iface,
      'Seeked',
      path,
      null,
      Gio.DBusSignalFlags.NONE,
      (_bus, _sender, _path, _iface, _signal, args) => {
        if (player.scope.closed) return;
        player.failures = 0;
        try {
          const [microseconds] = args.deepUnpack<[number]>();
          if (player.data && typeof microseconds === 'number') {
            player.data = {...player.data, position: Math.max(0, microseconds / 1e6)};
            player.stamp = now();
            player.scope.cancel('sync');
            this.publish();
            return;
          }
        } catch {
          /* fall back to full refresh */
        }
        player.scope.after('sync', 35, () => void this.refresh(player));
      },
    );
    player.scope.own(() => this.bus.signal_unsubscribe(seekId));
    void this.refresh(player);
  }

  private call(player: Player, method: string, args: GLib.Variant | null, type = iface) {
    return this.bus.call(
      player.name,
      path,
      type,
      method,
      args,
      null,
      Gio.DBusCallFlags.NO_AUTO_START,
      2000,
      this.cancel,
    );
  }

  private async refresh(player: Player) {
    const revision = ++player.revision;
    if (player.identity === undefined) {
      player.identity = '';
      void this.call(
        player,
        'GetAll',
        new GLib.Variant('(s)', ['org.mpris.MediaPlayer2']),
        props,
      )
        .then((res) => {
          if (player.scope.closed) return;
          const [base] = res.recursiveUnpack<[Record<string, unknown>]>();
          if (typeof base.Identity === 'string') player.identity = base.Identity;
          if (typeof base.CanRaise === 'boolean') player.canRaise = base.CanRaise;
          if (typeof base.DesktopEntry === 'string') player.desktopEntry = base.DesktopEntry;
          if (player.data) {
            player.data = {
              ...player.data,
              canRaise: player.canRaise,
              desktopEntry: player.desktopEntry,
            };
            this.publish();
          }
        })
        .catch(() => {
          /* Optional base interface properties. */
        });
    }
    try {
      const result = await this.call(player, 'GetAll', new GLib.Variant('(s)', [iface]), props);
      if (player.scope.closed || revision !== player.revision) return;
      const [p] = result.recursiveUnpack<[Record<string, unknown>]>();
      const song = metadata((p.Metadata ?? {}) as Record<string, unknown>);
      const playing = p.PlaybackStatus === 'Playing';
      if (!player.data || playing !== player.playing || player.data.track !== song.track)
        player.order = ++this.order;
      const old = player.data?.track === song.track ? this.position(player) : 0;
      player.playing = playing;
      player.stamp = now();
      player.rate = Number(p.Rate ?? 1);
      if (typeof p.MinimumRate === 'number' && Number.isFinite(p.MinimumRate)) player.minRate = p.MinimumRate;
      if (typeof p.MaximumRate === 'number' && Number.isFinite(p.MaximumRate)) player.maxRate = p.MaximumRate;
      player.failures = 0;
      const loopStatus = asLoop(p.LoopStatus);
      const hasVolume = typeof p.Volume === 'number' && Number.isFinite(p.Volume);
      player.data =
        p.PlaybackStatus === 'Stopped'
          ? undefined
          : {
              ...song,
              playing,
              position: typeof p.Position === 'number' ? p.Position / 1e6 : old,
              seekable: !!p.CanSeek && song.track.startsWith('/') && song.length > 0,
              previous: !!p.CanGoPrevious,
              next: !!p.CanGoNext,
              toggle: !!(playing ? p.CanPause : p.CanPlay),
              shuffle: typeof p.Shuffle === 'boolean' ? p.Shuffle : undefined,
              canShuffle: typeof p.Shuffle === 'boolean',
              loop: loopStatus,
              canLoop: loopStatus !== undefined,
              volume: hasVolume ? clamp(p.Volume as number, 0, 1) : undefined,
              canVolume: hasVolume,
              rate: player.rate,
              minRate: player.minRate,
              maxRate: player.maxRate,
              canRaise: player.canRaise,
              desktopEntry: player.desktopEntry,
            };
    } catch {
      // A player can exit while replying or export the interface after acquiring its name.
      if (!player.scope.closed && revision === player.revision && player.failures < 5) {
        const delay = Math.min(30000, 1500 * 2 ** player.failures++);
        player.scope.after('sync', delay, () => void this.refresh(player));
      }
      return;
    }
    this.publish();
  }

  private position(p: Player) {
    return (p.data?.position ?? 0) + (p.playing ? (now() - p.stamp) * p.rate : 0);
  }

  private publish() {
    const chosen = this.choice && this.players.get(this.choice);
    if (!chosen || !chosen.data) this.choice = undefined;
    const p = (this.active =
      chosen && chosen.data
        ? chosen
        : selectPlayer([...this.players.values()].filter((player) => player.data)));
    this.changed(p?.data ? {...p.data, position: this.position(p)} : undefined);
    this.scope.cancel('clock');
    if (this.tracking && p?.playing)
      this.scope.after('clock', this.fastClock ? 100 : 500, () => {
        if (now() - p.stamp >= 12) void this.refresh(p);
        else this.publish();
      });
  }

  async control(
    method:
      | 'PlayPause'
      | 'Pause'
      | 'Next'
      | 'Previous'
      | 'SetPosition'
      | 'Seek'
      | 'Shuffle'
      | 'Loop'
      | 'Volume'
      | 'Rate'
      | 'Raise',
    value = 0,
  ) {
    const p = this.active;
    if (!p?.data) return;
    let dbusMethod: string = method;
    let targetIface = iface;
    let args: GLib.Variant | null = null;
    if (method === 'SetPosition') {
      if (!p.data.seekable) return;
      args = new GLib.Variant('(ox)', [
        p.data.track,
        Math.round(p.data.length * clamp(value, 0, 1) * 1e6),
      ]);
    } else if (method === 'Seek') {
      if (!p.data.seekable) return;
      args = new GLib.Variant('(x)', [Math.round(value * 1e6)]);
    } else if (method === 'Shuffle') {
      if (!p.data.canShuffle) return;
      dbusMethod = 'Set';
      targetIface = props;
      args = new GLib.Variant('(ssv)', [iface, 'Shuffle', new GLib.Variant('b', !p.data.shuffle)]);
    } else if (method === 'Loop') {
      if (!p.data.canLoop) return;
      dbusMethod = 'Set';
      targetIface = props;
      args = new GLib.Variant('(ssv)', [
        iface,
        'LoopStatus',
        new GLib.Variant('s', nextLoop(p.data.loop)),
      ]);
    } else if (method === 'Volume') {
      if (!p.data.canVolume) return;
      const next = clamp(value, 0, 1);
      dbusMethod = 'Set';
      targetIface = props;
      args = new GLib.Variant('(ssv)', [iface, 'Volume', new GLib.Variant('d', next)]);
    } else if (method === 'Rate') {
      const lo = p.data.minRate ?? 1;
      const hi = p.data.maxRate ?? 1;
      if (lo >= hi) return;
      const next = clamp(value, lo, hi);
      dbusMethod = 'Set';
      targetIface = props;
      args = new GLib.Variant('(ssv)', [iface, 'Rate', new GLib.Variant('d', next)]);
    } else if (method === 'Raise') {
      if (!p.data.canRaise) return;
      targetIface = 'org.mpris.MediaPlayer2';
      dbusMethod = 'Raise';
    }
    try {
      await this.call(p, dbusMethod, args, targetIface);
      p.scope.after('sync', 140, () => void this.refresh(p));
    } catch {
      /* Players can vanish between button press and dispatch. */
    }
  }

  stop() {
    this.scope.close();
    this.cancel.cancel();
    for (const p of this.players.values()) p.scope.close();
    this.players.clear();
    this.active = undefined;
  }
}
