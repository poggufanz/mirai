import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {Notch} from './ui/notch';

export default class MiraiExtension extends Extension {
  private notch?: Notch;

  override enable() {
    this.notch = new Notch(this.getSettings(), this.path, () => {
      try {
        void Promise.resolve(this.openPreferences()).catch(() => {});
      } catch {
        /* Preferences window is already open. */
      }
    });
    try {
      this.notch.start();
    } catch (error) {
      this.disable();
      throw error;
    }
  }

  override disable() {
    this.notch?.destroy();
    this.notch = undefined;
  }
}
