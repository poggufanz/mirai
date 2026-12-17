import GLib from 'gi://GLib';

// Disconnect before destroying the objects the callbacks can reach.
export class Lifetime {
  private cleanup: (() => void)[] = [];
  private timers = new Map<string, number>();
  closed = false;

  own(release: () => void) {
    if (this.closed) release();
    else this.cleanup.push(release);
  }

  signal(object: {disconnect(id: number): void}, id: number) {
    this.own(() => object.disconnect(id));
  }

  has(key: string) {
    return this.timers.has(key);
  }

  cancel(key: string) {
    const id = this.timers.get(key);
    if (id !== undefined) GLib.Source.remove(id);
    this.timers.delete(key);
  }

  after(key: string, ms: number, fn: () => void) {
    if (this.closed) return;
    this.cancel(key);
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      this.timers.delete(key);
      fn();
      return GLib.SOURCE_REMOVE;
    });
    this.timers.set(key, id);
  }

  close() {
    this.closed = true;
    for (const key of this.timers.keys()) this.cancel(key);
    for (const release of this.cleanup.splice(0).reverse()) {
      try {
        release();
      } catch (error) {
        console.error(error);
      }
    }
  }
}
