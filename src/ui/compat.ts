import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import St from 'gi://St';

// Shell 46 exposes vertical. Newer releases use Clutter.Orientation.
export const column =
  'orientation' in St.BoxLayout.prototype ? {orientation: Clutter.Orientation.VERTICAL} : {vertical: true};

export function motionAllowed() {
  const settings = St.Settings.get();
  return (
    settings.enable_animations && (!St.ReducedMotion || settings.reduced_motion !== St.ReducedMotion.REDUCE)
  );
}

// Ubuntu 24.04 still offers GNOME on Xorg. Newer Mutter releases only
// support Wayland and no longer export the compositor query.
const backend = Meta as typeof Meta & {is_wayland_compositor?: () => boolean};
const wayland = backend.is_wayland_compositor?.() ?? true;
export const clientType = wayland ? Meta.WindowClientType.WAYLAND : Meta.WindowClientType.X11;

export function launchTray(launcher: Gio.SubprocessLauncher, argv: string[]) {
  launcher.setenv('GDK_BACKEND', wayland ? 'wayland' : 'x11', true);
  if (!wayland) launcher.setenv('MIRAI_X11_TIME', String(global.display.get_current_time_roundtrip()), true);
  if (wayland && typeof Meta.WaylandClient.new_subprocess === 'function') {
    const client = Meta.WaylandClient.new_subprocess(global.context, launcher, argv);
    return {
      client,
      process: client.get_subprocess(),
      exclude: (win: Meta.Window) => win.hide_from_window_list(),
    };
  }
  // Mutter 46's private client can unmanage windows from the GJS finalizer.
  // Match the spawned process to its window on the existing display instead.
  const process = launcher.spawnv(argv);
  return {
    client: {owns_window: (window: Meta.Window) => String(window.get_pid()) === process.get_identifier()},
    process,
    exclude: (_window: Meta.Window) => {},
  };
}
