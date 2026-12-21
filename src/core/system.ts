import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Urgency, type Notification} from 'resource:///org/gnome/shell/ui/messageTray.js';
import {Lifetime} from './lifetime';
import {
  batteryEvent,
  isAppMuted,
  peripheralIcon,
  type HudKind,
  type PeripheralBattery,
  type Power,
} from './state';

export type HudAction = {label: string; invoke: () => void};

export type Hud = {
  kind: HudKind;
  icon: string;
  title: string;
  detail: string;
  app?: string;
  level?: number;
  activate?: () => void;
  action?: () => void;
  actions?: HudAction[];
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

export function meter(
  kind: 'volume' | 'brightness' | 'keyboard-backlight' | 'microphone',
  level: number,
  muted = false,
): Hud {
  if (kind === 'keyboard-backlight') {
    return {
      kind,
      icon: 'keyboard-brightness-symbolic',
      title: 'Key backlight',
      detail: Math.round(level * 100) + '%',
      level,
    };
  }
  if (kind === 'microphone') {
    return {
      kind,
      icon: muted || !level ? 'microphone-sensitivity-muted-symbolic' : 'audio-input-microphone-symbolic',
      title: 'Microphone',
      detail: muted || !level ? 'Muted' : Math.round(level * 100) + '%',
      level,
    };
  }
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
  private sourceSink = new Lifetime();
  private restoreBanner?: () => void;

  constructor(
    private show: (hud: Hud) => boolean,
    private dismiss: () => void,
    private mutedApps: () => string = () => '',
    private interactiveBanners: () => boolean = () => false,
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
              : name?.startsWith('keyboard-brightness')
                ? 'keyboard-backlight'
                : name?.startsWith('microphone-sensitivity-') || name?.startsWith('audio-input-microphone')
                  ? 'microphone'
                  : null;
          if (kind === 'microphone') {
            const muted = name.includes('muted');
            const norm = level !== null && level >= 0 ? level : muted ? 0 : 1;
            if (show(meter(kind, norm, muted))) return;
          } else if (kind && level !== null && level >= 0 && show(meter(kind, level, name.includes('muted')))) {
            return;
          }
          original.call(manager, index, icon, label, level, max);
        },
    );

    const mixer = getMixerControl() as ReturnType<typeof getMixerControl> & {
      get_default_source?(): {
        is_muted: boolean;
        volume: number;
        connect(s: string, cb: () => void): number;
        disconnect(id: number): void;
      } | null;
    };
    const connectSink = () => {
      this.sink.close();
      this.sink = new Lifetime();
      const stream = mixer.get_default_sink();
      if (!stream) return;
      const update = () =>
        this.sink.after('volume', 30, () => {
          const maxVol = mixer.get_vol_max_norm();
          if (!maxVol) return;
          const level = stream.is_muted ? 0 : stream.volume / maxVol;
          this.show(meter('volume', level, stream.is_muted));
        });
      for (const key of ['volume', 'is-muted'] as const)
        this.sink.signal(stream, stream.connect(`notify::${key}`, update));
    };
    const connectSource = () => {
      this.sourceSink.close();
      this.sourceSink = new Lifetime();
      const stream = mixer.get_default_source?.();
      if (!stream) return;
      const update = () =>
        this.sourceSink.after('mic', 30, () => {
          const maxVol = mixer.get_vol_max_norm();
          if (!maxVol) return;
          const level = stream.is_muted ? 0 : stream.volume / maxVol;
          this.show(meter('microphone', level, stream.is_muted));
        });
      this.sourceSink.signal(stream, stream.connect('notify::is-muted', update));
    };
    this.scope.signal(mixer, mixer.connect('default-sink-changed', connectSink));
    this.scope.signal(mixer, mixer.connect('default-source-changed', connectSource));
    connectSink();
    connectSource();
    this.watchBanners();
    this.watchKeyboard();
    this.watchBluetooth();
  }

  private watchBluetooth() {
    const cancel = new Gio.Cancellable();
    this.scope.own(() => cancel.cancel());
    try {
      const subId = Gio.DBus.system.signal_subscribe(
        'org.bluez',
        'org.freedesktop.DBus.Properties',
        'PropertiesChanged',
        null,
        'org.bluez.Device1',
        Gio.DBusSignalFlags.NONE,
        (_bus, _sender, objPath, _iface, _signal, params) => {
          if (this.scope.closed || !params || !objPath) return;
          try {
            const [, changed] = params.deepUnpack<[string, Record<string, GLib.Variant>]>();
            if (!changed || !('Connected' in changed)) return;
            const connected = Boolean(changed.Connected?.deepUnpack());
            Gio.DBus.system.call(
              'org.bluez',
              objPath,
              'org.freedesktop.DBus.Properties',
              'GetAll',
              new GLib.Variant('(s)', ['org.bluez.Device1']),
              null,
              Gio.DBusCallFlags.NO_AUTO_START,
              1500,
              cancel,
              (bus, res) => {
                if (this.scope.closed || cancel.is_cancelled()) return;
                let name = 'Bluetooth device';
                let icon = connected ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic';
                try {
                  const reply = bus!.call_finish(res);
                  const [props] = reply.deepUnpack<[Record<string, GLib.Variant>]>();
                  const alias = String(props?.Alias?.deepUnpack() || props?.Name?.deepUnpack() || '').trim();
                  if (alias) name = alias.slice(0, 64);
                  const rawIcon = String(props?.Icon?.deepUnpack() || '');
                  if (connected && rawIcon) {
                    if (rawIcon.includes('headset') || rawIcon.includes('headphone') || rawIcon.includes('audio'))
                      icon = 'audio-headphones-symbolic';
                    else if (rawIcon.includes('mouse')) icon = 'input-mouse-symbolic';
                    else if (rawIcon.includes('keyboard')) icon = 'input-keyboard-symbolic';
                    else if (rawIcon.includes('gaming') || rawIcon.includes('joypad'))
                      icon = 'input-gaming-symbolic';
                  }
                } catch {
                  /* fallback to generic Bluetooth name */
                }
                this.show({
                  kind: 'bluetooth',
                  icon,
                  title: name,
                  detail: connected ? 'Connected' : 'Disconnected',
                });
              },
            );
          } catch {
            /* ignore malformed BlueZ signal */
          }
        },
      );
      this.scope.own(() => Gio.DBus.system.signal_unsubscribe(subId));
    } catch {
      /* BlueZ unavailable in headless sessions */
    }
  }

  private watchBanners() {
    // Listen after Shell has applied the user's banner, privacy and interruption policies.
    const tray = Main.messageTray as Tray51;
    const bin = tray._bannerBin;
    this.scope.signal(
      bin,
      bin.connect('child-added', () => {
        const n = tray._notification;
        if (!n || n.urgency === Urgency.CRITICAL || n.source?.policy.forceExpanded) return;
        const rawActions = n.actions ?? [];
        if (rawActions.length > 0 && (!this.interactiveBanners() || rawActions.length > 3)) return;
        const app = n.source?.title || '';
        const title = n.title ?? '';
        if (isAppMuted(app, title, this.mutedApps())) return;
        const notifIcon = (n as Notification & {iconName?: string | null}).iconName;
        const sourceIcon = (n.source as {iconName?: string | null; icon?: Gio.Icon | null} | null);
        const icon =
          (typeof notifIcon === 'string' && notifIcon) ||
          (n.gicon instanceof Gio.ThemedIcon ? n.gicon.get_names()[0] : '') ||
          (typeof sourceIcon?.iconName === 'string' && sourceIcon.iconName) ||
          (sourceIcon?.icon instanceof Gio.ThemedIcon ? sourceIcon.icon.get_names()[0] : '') ||
          'mail-unread-symbolic';
        const actions: HudAction[] | undefined = rawActions.length
          ? rawActions.slice(0, 2).map((act) => {
              const a = act as {label?: string; activate?(): void; callback?(): void};
              return {
                label: String(a.label || 'Action').slice(0, 20),
                invoke: () => {
                  if (tray._notification !== n) return;
                  if (typeof a.activate === 'function') a.activate();
                  else a.callback?.();
                },
              };
            })
          : undefined;
        const preview: Hud = {
          kind: 'notification',
          icon,
          app: app || title,
          title,
          detail: (n.body ?? '').replace(/<[^>]+>/g, ''),
          activate: () => {
            if (tray._notification === n) n.activate();
          },
          ...(actions ? {actions} : {}),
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
    this.sourceSink.close();
    this.scope.close();
  }
}

export class PowerMonitor {
  private scope = new Lifetime();
  private peripheralProxies = new Map<string, Lifetime>();
  private peripheralMap = new Map<string, PeripheralBattery>();
  power?: Power;
  peripherals: PeripheralBattery[] = [];

  constructor(
    private show: (hud: Hud) => void,
    private changed: () => void,
  ) {}

  private publishPeripherals() {
    this.peripherals = [...this.peripheralMap.values()].sort((a, b) => a.name.localeCompare(b.name));
    this.changed();
  }

  private watchPeripheral(path: string, cancel: Gio.Cancellable, announce: boolean) {
    if (
      this.scope.closed ||
      this.peripheralProxies.has(path) ||
      path.endsWith('/DisplayDevice') ||
      path.includes('/line_power_')
    )
      return;
    const deviceScope = new Lifetime();
    this.peripheralProxies.set(path, deviceScope);
    Gio.DBusProxy.new_for_bus(
      Gio.BusType.SYSTEM,
      Gio.DBusProxyFlags.DO_NOT_AUTO_START,
      null,
      'org.freedesktop.UPower',
      path,
      'org.freedesktop.UPower.Device',
      cancel,
      (_source, result) => {
        let proxy: Gio.DBusProxy;
        try {
          proxy = Gio.DBusProxy.new_for_bus_finish(result);
        } catch {
          this.peripheralProxies.delete(path);
          return;
        }
        if (this.scope.closed || deviceScope.closed) return;
        let announced = !announce;
        const read = () => {
          const val = (key: string) => proxy.get_cached_property(key)?.deepUnpack();
          const type = Number(val('Type') ?? 0);
          const present = Boolean(val('IsPresent'));
          const powerSupply = Boolean(val('PowerSupply'));
          const pct = Number(val('Percentage'));
          if (powerSupply || !present || type < 5 || !Number.isFinite(pct)) {
            if (this.peripheralMap.delete(path)) this.publishPeripherals();
            return;
          }
          const percent = Math.round(pct);
          const state = Number(val('State') ?? 0);
          const name = String(val('Model') || val('NativePath') || 'Bluetooth device').slice(0, 64);
          const icon = peripheralIcon(type);
          const prev = this.peripheralMap.get(path);
          this.peripheralMap.set(path, {path, name, icon, percent, state});
          if (!prev || prev.percent !== percent || prev.state !== state || prev.name !== name)
            this.publishPeripherals();
          if (!announced) {
            announced = true;
            this.show({
              kind: 'battery',
              icon,
              title: name,
              detail: percent + '%',
              level: percent / 100,
            });
          } else if (prev && [20, 10].some((n) => prev.percent > n && percent <= n)) {
            this.show({
              kind: 'battery',
              icon,
              title: name + ' low',
              detail: percent + '%',
              level: percent / 100,
            });
          }
        };
        read();
        deviceScope.signal(proxy, proxy.connect('g-properties-changed', read));
      },
    );
  }

  private watchUPowerDevices(cancel: Gio.Cancellable) {
    Gio.DBusProxy.new_for_bus(
      Gio.BusType.SYSTEM,
      Gio.DBusProxyFlags.DO_NOT_AUTO_START,
      null,
      'org.freedesktop.UPower',
      '/org/freedesktop/UPower',
      'org.freedesktop.UPower',
      cancel,
      (_source, result) => {
        let upower: Gio.DBusProxy;
        try {
          upower = Gio.DBusProxy.new_for_bus_finish(result);
        } catch {
          return;
        }
        if (this.scope.closed) return;
        this.scope.signal(
          upower,
          upower.connect('g-signal', (_proxy, _sender, signal, params) => {
            if (this.scope.closed || !params) return;
            try {
              const [objPath] = params.deepUnpack<[string]>();
              if (!objPath) return;
              if (signal === 'DeviceAdded') {
                this.watchPeripheral(objPath, cancel, true);
              } else if (signal === 'DeviceRemoved') {
                this.peripheralProxies.get(objPath)?.close();
                this.peripheralProxies.delete(objPath);
                if (this.peripheralMap.delete(objPath)) this.publishPeripherals();
              }
            } catch {
              /* ignore unexpected UPower signal payload */
            }
          }),
        );
        upower.call(
          'EnumerateDevices',
          null,
          Gio.DBusCallFlags.NONE,
          2000,
          cancel,
          (_obj, res) => {
            try {
              const reply = upower.call_finish(res);
              const [paths] = reply.deepUnpack<[string[]]>();
              if (!this.scope.closed && Array.isArray(paths))
                for (const p of paths) this.watchPeripheral(p, cancel, false);
            } catch {
              /* UPower unavailable in headless session */
            }
          },
        );
      },
    );
  }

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
    this.watchUPowerDevices(cancel);
  }

  stop() {
    for (const devScope of this.peripheralProxies.values()) devScope.close();
    this.peripheralProxies.clear();
    this.peripheralMap.clear();
    this.peripherals = [];
    this.scope.close();
  }
}
