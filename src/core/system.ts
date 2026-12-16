import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Urgency, type Notification} from 'resource:///org/gnome/shell/ui/messageTray.js';
import {Lifetime} from './lifetime';
import {batteryEvent, type Power, type HudKind} from './state';

export type Hud = {
  kind: HudKind;
  icon: string;
  title: string;
  detail: string;
  level?: number;
  activate?: () => void;
  action?: () => void;
};
type Osd51 = {
  _showOsdWindow(
    index: number,
    icon: Gio.Icon,
    label: string | null,
    level: number | null,
    max: number,
  ): void;
};
type Tray51 = typeof Main.messageTray & {_bannerBin: St.Widget; _notification: Notification | null};

export function meter(kind: 'volume' | 'brightness', level: number, muted = false): Hud {
  const audio = kind === 'volume';
  const band = muted || !level ? 'muted' : level < 0.34 ? 'low' : level < 0.67 ? 'medium' : 'high';
  return {
    kind,
    icon: audio ? 'audio-volume-' + band + '-symbolic' : 'display-brightness-symbolic',
    title: audio ? 'Volume' : 'Brightness',
    detail: muted ? 'Muted' : Math.round(level * 100) + '%',
    level,
  };
}

export class SystemController {
  private scope = new Lifetime();
  private sink = new Lifetime();
  private restoreBanner?: () => void;

  constructor(
    private show: (hud: Hud) => boolean,
    private dismiss: () => void,
  ) {}

  start() {
    const injection = new InjectionManager();
    const manager: Osd51 = Main.osdWindowManager;
    const show = this.show;
    this.scope.own(() => injection.clear());
    // GNOME 51 routes showOne, showAll and monitor-specific brightness through this method.
    injection.overrideMethod(
      manager,
      '_showOsdWindow',
      (original) =>
        function (index, icon, label, level, max) {
          const name = icon instanceof Gio.ThemedIcon ? icon.get_names()[0] : '';
          const kind = name?.startsWith('audio-volume-')
            ? 'volume'
            : name?.startsWith('display-brightness')
              ? 'brightness'
              : null;
          if (kind && level !== null && level >= 0 && show(meter(kind, level, name.includes('muted'))))
            return;
          original.call(manager, index, icon, label, level, max);
        },
    );

    const mixer = getMixerControl();
    const connectSink = () => {
      this.sink.close();
      this.sink = new Lifetime();
      const stream = mixer.get_default_sink();
      if (!stream) return;
      const update = () =>
        this.sink.after('volume', 30, () => {
          const level = stream.is_muted ? 0 : stream.volume / mixer.get_vol_max_norm();
          this.show(meter('volume', level, stream.is_muted));
        });
      for (const key of ['volume', 'is-muted'] as const)
        this.sink.signal(stream, stream.connect(`notify::${key}`, update));
    };
    this.scope.signal(mixer, mixer.connect('default-sink-changed', connectSink));
    connectSink();
    this.watchBanners();
    this.watchKeyboard();
  }

  private watchBanners() {
    // Listen after Shell has applied the user's banner, privacy and interruption policies.
    const tray = Main.messageTray as Tray51;
    const bin = tray._bannerBin;
    this.scope.signal(
      bin,
      bin.connect('child-added', () => {
        const n = tray._notification;
        if (!n || n.urgency === Urgency.CRITICAL || n.actions.length || n.source?.policy.forceExpanded)
          return;
        const preview: Hud = {
          kind: 'notification',
          icon: 'mail-unread-symbolic',
          title: n.title ?? '',
          detail: (n.body ?? '').replace(/<[^>]+>/g, ''),
          activate: () => {
            if (tray._notification === n) n.activate();
          },
        };
        if (!this.show(preview)) return;
        // Preserve the native queue, timeout, sound and history. Only move the simple banner.
        const saved = bin.translation_y;
        bin.translation_y = -global.stage.height * 2;
        this.restoreBanner = () => {
          bin.translation_y = saved;
          this.restoreBanner = undefined;
          this.dismiss();
        };
      }),
    );
    this.scope.signal(
      bin,
      bin.connect('child-removed', () => this.restoreBanner?.()),
    );
  }

  private watchKeyboard() {
    // Listen to changes of keyboard state, never to the user's character input.
    const backend =
      global.stage.context?.get_backend() ??
      (Clutter as unknown as {get_default_backend(): Clutter.Backend}).get_default_backend();
    const keymap = backend.get_default_seat().get_keymap();
    let caps = keymap.get_caps_lock_state();
    this.scope.signal(
      keymap,
      keymap.connect('state-changed', () => {
        const current = keymap.get_caps_lock_state();
        if (caps === current) return;
        caps = current;
        this.show({
          kind: 'keyboard',
          title: 'Caps Lock',
          icon: 'input-keyboard-symbolic',
          detail: caps ? 'On' : 'Off',
        });
      }),
    );
    type SourceManager = {
      currentSource?: {displayName: string; shortName: string};
      connect(signal: 'current-source-changed', callback: () => void): number;
      disconnect(id: number): void;
    };
    const source = (Keyboard as unknown as {getInputSourceManager(): SourceManager}).getInputSourceManager();
    this.scope.signal(
      source,
      source.connect('current-source-changed', () => {
        const layout = source.currentSource;
        if (layout)
          this.show({
            kind: 'keyboard',
            title: layout.shortName,
            icon: 'input-keyboard-symbolic',
            detail: layout.displayName,
          });
      }),
    );
  }

  releaseBanner() {
    this.restoreBanner?.();
  }

  stop() {
    this.releaseBanner();
    this.sink.close();
    this.scope.close();
  }
}

export class PowerMonitor {
  private scope = new Lifetime();
  power?: Power;

  constructor(
    private show: (hud: Hud) => void,
    private changed: () => void,
  ) {}

  start() {
    const cancel = new Gio.Cancellable();
    this.scope.own(() => cancel.cancel());
    Gio.DBusProxy.new_for_bus(
      Gio.BusType.SYSTEM,
      Gio.DBusProxyFlags.DO_NOT_AUTO_START,
      null,
      'org.freedesktop.UPower',
      '/org/freedesktop/UPower/devices/DisplayDevice',
      'org.freedesktop.UPower.Device',
      cancel,
      (_source, result) => {
        let proxy: Gio.DBusProxy;
        try {
          proxy = Gio.DBusProxy.new_for_bus_finish(result);
        } catch {
          return;
        }
        if (this.scope.closed) return;
        const read = () => {
          const value = (key: string) => proxy.get_cached_property(key)?.deepUnpack();
          if (!value('IsPresent')) {
            if (this.power) {
              this.power = undefined;
              this.changed();
            }
            return;
          }
          const next = {
            state: Number(value('State')),
            percent: Math.round(Number(value('Percentage'))),
            seconds: Number(value(Number(value('State')) === 1 ? 'TimeToFull' : 'TimeToEmpty')),
          };
          const alert = batteryEvent(this.power, next);
          const changed = next.state !== this.power?.state || next.percent !== this.power?.percent;
          this.power = next;
          if (changed) this.changed();
          if (!alert) return;
          const charging = next.state === 1;
          this.show({
            kind: 'battery',
            icon: charging ? 'battery-good-charging-symbolic' : 'battery-good-symbolic',
            title: charging
              ? 'Charging'
              : next.state === 4
                ? 'Fully charged'
                : next.percent <= 20
                  ? 'Low battery'
                  : 'On battery',
            detail: next.percent + '%',
            level: next.percent / 100,
          });
        };
        read();
        this.scope.signal(proxy, proxy.connect('g-properties-changed', read));
      },
    );
  }

  stop() {
    this.scope.close();
  }
}
