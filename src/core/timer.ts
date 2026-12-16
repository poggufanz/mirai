// Store milliseconds across pauses. A delayed main-loop tick never extends a session.
export class FocusTimer {
  private left: number;
  private deadline: number | null = null;

  constructor(readonly duration = 25 * 60) {
    this.left = duration * 1000;
  }

  get running() {
    return this.deadline !== null;
  }

  start(now: number) {
    if (!this.running) this.deadline = now + (this.left || this.duration * 1000);
  }

  pause(now: number) {
    this.snapshot(now);
    this.deadline = null;
  }

  reset() {
    this.deadline = null;
    this.left = this.duration * 1000;
  }

  snapshot(now: number) {
    if (this.deadline !== null) {
      this.left = Math.max(0, this.deadline - now);
      if (!this.left) this.deadline = null;
    }
    return {remaining: Math.ceil(this.left / 1000), running: this.running};
  }
}

export type Phase = 'focus' | 'short' | 'long';
export type Durations = {focus: number; short: number; long: number; rounds: number};

export class Pomodoro {
  phase: Phase = 'focus';
  completed = 0;
  timer: FocusTimer;

  constructor(readonly options: Durations) {
    this.timer = new FocusTimer(options.focus * 60);
  }

  advance(completed = true) {
    if (this.phase === 'focus') {
      if (completed) this.completed++;
      this.phase = this.completed && this.completed % this.options.rounds === 0 ? 'long' : 'short';
    } else {
      this.phase = 'focus';
    }
    this.timer = new FocusTimer(this.options[this.phase] * 60);
  }

  get progress() {
    return this.phase === 'long' ? this.options.rounds : this.completed % this.options.rounds;
  }
}
