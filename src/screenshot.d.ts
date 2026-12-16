// Publicly exported by ui/screenshot.js on GNOME 46, 50 and 51.
declare module 'resource:///org/gnome/shell/ui/screenshot.js' {
  import St from 'gi://St';
  export class SelectArea extends St.Widget {
    selectAsync(): Promise<{x: number; y: number; width: number; height: number} | null>;
    _grabHelper: {ungrab(): void};
  }
}
