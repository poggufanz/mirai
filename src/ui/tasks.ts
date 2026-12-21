import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {
  calendarDays,
  clock,
  colors,
  day,
  nextRecurrenceDate,
  overdueTasks,
  parseDate,
  reorder,
  shift,
  sortedTasks,
  taskError,
  taskRepeats,
  type Task,
  type TaskRepeat,
  type CalendarEvent,
} from '../core/agenda';
import {Lifetime} from '../core/lifetime';
import type {Planner} from '../core/planner';
import {pop, slideIn, slideX} from './compat';
import {
  action,
  button,
  center,
  entry,
  iconButton,
  label,
  listButton,
  row,
  scrollable,
  segments,
  singleLine,
  space,
  stack,
} from './widgets';

export function eventRow(event: CalendarEvent) {
  const time = event.allDay ? 'All day' : clock(new Date(event.start)) + ' – ' + clock(new Date(event.end));
  const title = label(event.title, 'mirai-label', true);
  title.x_expand = true;
  const info = stack();
  info.x_expand = true;
  info.add_child(title);
  if (event.calendar) info.add_child(label(event.calendar, 'mirai-caption'));
  const line = row(info, label(time, 'mirai-muted'));
  if (event.link) {
    const uri = event.link;
    line.add_child(
      action(
        'Join',
        () => {
          try {
            Gio.AppInfo.launch_default_for_uri(uri, null);
          } catch {
            /* ignore missing browser handler */
          }
        },
        'mirai-chip',
      ),
    );
  }
  line.add_style_class_name('mirai-event');
  if (event.color !== undefined) line.add_style_class_name('mirai-event-color-' + (event.color % 5));
  if (event.calendar) line.accessible_name = event.calendar + ': ' + event.title;
  return line;
}

export class Tasks {
  readonly actor = stack();
  private life = new Lifetime();
  private selected = new Date();
  private month = false;
  private editing = false;
  private highlighted?: string;
  private error = '';
  private undo?: {task: Task; index: number};
  private editDrafts = new Map<string, Task>();
  private lastDayKey = '';
  private lastScrollY = 0;
  private lastDrawSig = '';

  constructor(
    private planner: Planner,
    private resize: () => void,
    private focus: (entry?: St.Entry) => void,
    private retryCalendar: () => void = () => {},
    private openPreferences: () => void = () => {},
  ) {}

  leave() {
    this.editing = false;
  }

  escape() {
    if (!this.editing) return false;
    this.editing = false;
    this.draw('mode');
    return true;
  }

  destroy() {
    this.life.close();
  }

  open(date?: string, id?: string) {
    if (date) {
      this.selected = parseDate(date) ?? new Date();
      this.editing = false;
    }
    this.highlighted = id;
    this.draw();
  }

  private items() {
    return sortedTasks(
      this.planner.tasks,
      day(this.selected),
      this.planner.settings.get_boolean('manual-order'),
    );
  }

  private save(tasks: Task[]) {
    if (!this.planner.storeTasks(tasks)) {
      this.error = 'Storage full. Remove completed tasks before adding more.';
      return false;
    }
    this.error = '';
    this.editing = false;
    this.lastDrawSig = '';
    this.draw();
    return true;
  }

  private edit(task?: Task) {
    this.editing = true;
    const draftKey = task ? task.id : '__new__';
    const cached = this.editDrafts.get(draftKey);
    const base: Task = cached
      ? {...cached}
      : task
        ? {...task}
        : {
            id: GLib.uuid_string_random(),
            date: day(this.selected),
            title: '',
            start: '',
            end: '',
            color: 0,
            done: false,
            repeat: 'none',
          };
    const draft: Task = base;
    this.actor.destroy_all_children();
    const title = entry('Task title', draft.title, 220);
    const date = entry('YYYY-MM-DD', draft.date, 10);
    const start = entry('Start', draft.start, 5);
    const end = entry('End', draft.end, 5);
    const error = label('', 'mirai-error', true);
    error.visible = false;
    const syncDraft = () => {
      this.editDrafts.set(draftKey, {
        ...draft,
        title: title.text,
        date: date.text,
        start: start.text,
        end: end.text,
      });
    };
    for (const field of [title, date, start, end]) {
      field.clutter_text.connect('text-changed', () => {
        syncDraft();
        if (!error.visible) return;
        error.visible = false;
        this.resize();
      });
    }
    const repeatLabels: Record<TaskRepeat, string> = {
      none: 'No repeat',
      daily: 'Daily',
      weekdays: 'Weekdays',
      weekly: 'Weekly',
      monthly: 'Monthly',
    };
    const repeatRow = row(label('Repeat', 'mirai-caption'));
    const pickRepeat = (val: TaskRepeat) => {
      draft.repeat = val;
      syncDraft();
      repeatRow.get_children().slice(1).forEach((item, i) => {
        const w = item as St.Widget;
        if (taskRepeats[i] === val) w.add_style_class_name('mirai-primary');
        else w.remove_style_class_name('mirai-primary');
      });
    };
    for (const rep of taskRepeats) {
      repeatRow.add_child(action(repeatLabels[rep], () => pickRepeat(rep), 'mirai-preset'));
    }
    pickRepeat(draft.repeat ?? 'none');
    const swatches = row();
    const pick = (index: number) => {
      draft.color = index;
      syncDraft();
      swatches.get_children().forEach((item, i) => {
        (item as St.Button).label = i === index ? '✓' : '';
      });
    };
    colors.forEach((_, i) =>
      swatches.add_child(button('Color ' + (i + 1), () => pick(i), 'mirai-swatch mirai-task-color-' + i)),
    );
    pick(draft.color);
    const commit = () => {
      Object.assign(draft, {
        title: title.text.trim(),
        date: date.text.trim(),
        start: start.text.trim(),
        end: end.text.trim(),
        repeat: draft.repeat && draft.repeat !== 'none' ? draft.repeat : undefined,
      });
      delete draft.snooze;
      error.text = taskError(draft);
      if (!error.text) {
        this.editDrafts.delete(draftKey);
        this.selected = parseDate(draft.date)!;
        const next = task
          ? this.planner.tasks.map((t) => (t.id === draft.id ? draft : t))
          : [...this.planner.tasks, draft];
        if (this.save(next)) return;
        error.text = this.error;
      }
      error.visible = true;
      this.resize();
    };
    title.clutter_text.connect('activate', commit);
    this.actor.add_child(
      row(
        label(task ? 'Edit task' : 'New task', 'mirai-title'),
        space(),
        action('Cancel', () => {
          this.editDrafts.delete(draftKey);
          this.editing = false;
          this.lastDrawSig = '';
          this.draw('mode');
        }),
      ),
    );
    if (cached) this.actor.add_child(label('Unsaved draft restored', 'mirai-caption'));
    this.actor.add_child(title);
    this.actor.add_child(row(date, start, end));
    this.actor.add_child(repeatRow);
    this.actor.add_child(
      label('Times are optional. Use 24-hour time, for example 09:30.', 'mirai-caption', true),
    );
    this.actor.add_child(error);
    this.actor.add_child(row(swatches, space(), action('Save', commit, 'mirai-primary')));
    slideIn(this.actor, 6, 210);
    this.resize();
    this.focus(title);
  }

  private completeTask(task: Task) {
    const nextDone = !task.done;
    let updated = this.planner.tasks.map((t) =>
      task.id === t.id ? {...task, done: nextDone, snooze: undefined} : t,
    );
    if (nextDone && task.repeat && task.repeat !== 'none') {
      const nextDate = nextRecurrenceDate(task.date, task.repeat);
      if (
        nextDate &&
        !updated.some((t) => !t.done && t.title === task.title && t.date === nextDate && t.start === task.start)
      ) {
        updated = [
          ...updated,
          {
            ...task,
            id: GLib.uuid_string_random(),
            date: nextDate,
            done: false,
            snooze: undefined,
          },
        ];
      }
    }
    this.save(updated);
  }

  private taskRow(task: Task, index: number, items: Task[], overdue = false) {
    const set = (next: Task) => this.save(this.planner.tasks.map((t) => (task.id === t.id ? next : t)));
    const mark = iconButton(
      task.done ? 'Mark incomplete' : 'Complete task',
      task.done ? 'checkbox-checked-symbolic' : 'checkbox-symbolic',
      () => this.completeTask(task),
      'mirai-button mirai-task-color-' + task.color,
    );
    const title = singleLine(task.title, task.done ? 'mirai-muted' : 'mirai-label');
    const body = stack('mirai-copy');
    body.add_child(title);
    const metaParts: string[] = [];
    if (overdue) metaParts.push('Overdue · ' + task.date);
    if (task.snooze && task.snooze > Date.now()) metaParts.push('Snoozed to ' + clock(new Date(task.snooze)));
    else if (task.start) metaParts.push(task.start + (task.end ? ' – ' + task.end : ''));
    if (task.repeat && task.repeat !== 'none') metaParts.push('↻ ' + task.repeat);
    if (metaParts.length) body.add_child(label(metaParts.join('  ·  '), overdue ? 'mirai-error' : 'mirai-caption'));
    const edit = listButton('Edit ' + task.title, () => this.edit(task), body);
    const controls = row(mark, edit);
    if (overdue) {
      controls.add_child(
        action(
          'Today',
          () => set({...task, date: day(new Date()), snooze: undefined}),
          'mirai-chip',
        ),
      );
    } else {
      if ((!task.done && task.start) || task.id === this.highlighted)
        controls.add_child(
          iconButton('Snooze 10 minutes', 'alarm-symbolic', () =>
            set({...task, snooze: Math.floor(Date.now() / 60000) * 60000 + 600000}),
          ),
        );
      const move = (delta: number) => {
        const remaining = this.planner.tasks.filter((t) => t.date !== task.date);
        if (this.planner.storeTasks([...remaining, ...reorder(items, index, index + delta)])) {
          this.planner.settings.set_boolean('manual-order', true);
          this.lastDrawSig = '';
          this.draw();
        }
      };
      if (index > 0) controls.add_child(iconButton('Move up', 'pan-up-symbolic', () => move(-1)));
      if (index < items.length - 1)
        controls.add_child(iconButton('Move down', 'pan-down-symbolic', () => move(1)));
    }
    controls.add_child(
      iconButton('Remove task', 'edit-delete-symbolic', () => {
        const idx = this.planner.tasks.findIndex((t) => t.id === task.id);
        this.undo = {task, index: Math.max(0, idx)};
        this.life.after('undo', 6000, () => {
          this.undo = undefined;
          if (!this.editing) {
            this.lastDrawSig = '';
            this.draw();
          }
        });
        this.save(this.planner.tasks.filter((t) => t.id !== task.id));
      }),
    );
    controls.add_style_class_name('mirai-task');
    if (task.id === this.highlighted) controls.add_style_class_name('mirai-highlight');
    return controls;
  }

  private calendar(transition?: 'mode' | 'date' | 'prev' | 'next') {
    const move = (n: number) => {
      this.selected = this.month
        ? new Date(this.selected.getFullYear(), this.selected.getMonth() + n, 1, 12)
        : shift(this.selected, 7 * n);
      this.draw(n < 0 ? 'prev' : 'next');
    };
    const title = this.selected.toLocaleDateString(undefined, {month: 'long', year: 'numeric'});
    const modes = segments(
      ['Week', 'Month'],
      (month) => {
        if (this.month === month) return;
        this.month = month;
        this.draw('mode');
      },
      this.month,
    );
    const titleLabel = label(title, 'mirai-title');
    const header = row(
      listButton(
        'Jump to today',
        () => {
          this.selected = new Date();
          this.draw('date');
        },
        titleLabel,
      ),
      iconButton('Previous', 'go-previous-symbolic', () => move(-1)),
      iconButton('Next', 'go-next-symbolic', () => move(1)),
      modes.actor,
    );
    this.actor.add_child(header);
    const grid = stack(this.month ? 'mirai-calendar mirai-month' : 'mirai-calendar');
    const days = calendarDays(this.selected, this.month);
    const headings = row();
    for (const date of days.slice(0, 7)) {
      const name = label(date.toLocaleDateString(undefined, {weekday: 'short'}), 'mirai-weekday');
      name.x_align = center;
      const slot = new St.Bin({x_expand: true, width: 0});
      slot.set_child(name);
      headings.add_child(slot);
    }
    grid.add_child(headings);
    let line = row();
    let selectedButton: St.Button | undefined;
    const busy = new Set<string>();
    const first = days[0];
    const last = days[days.length - 1];
    const startKey = day(first);
    const endKey = day(last);
    for (const t of this.planner.tasks) {
      if (t.date >= startKey && t.date <= endKey) busy.add(t.date);
    }
    const byDay = this.planner.eventsByDay();
    for (const date of days) {
      const key = day(date);
      if ((byDay.get(key)?.length ?? 0) > 0) busy.add(key);
    }
    const todayKey = day(new Date());
    const selectedKey = day(this.selected);
    for (const [i, date] of days.entries()) {
      if (i % 7 === 0) {
        if (i > 0) line = row();
        grid.add_child(line);
      }
      const key = day(date);
      const hasData = busy.has(key);
      const b = action(
        String(date.getDate()),
        () => {
          const changed = key !== day(this.selected);
          this.selected = date;
          this.highlighted = undefined;
          this.draw(changed ? 'date' : undefined);
        },
        'mirai-day',
      );
      b.accessible_name = date.toDateString();
      b.width = 0;
      b.x_expand = true;
      b.checked = key === selectedKey;
      if (b.checked) selectedButton = b;
      if (hasData) b.add_style_class_name('mirai-busy');
      if (key === todayKey) b.add_style_class_name('mirai-now');
      if (this.month && date.getMonth() !== this.selected.getMonth())
        b.add_style_class_name('mirai-adjacent');
      line.add_child(b);
    }
    this.actor.add_child(grid);
    if (transition === 'mode') slideIn(grid, 6, 220);
    else if (transition === 'prev' || transition === 'next') {
      const dir = transition === 'next' ? 1 : -1;
      slideX(grid, dir * 14, 220);
      slideX(titleLabel, dir * 8, 200);
    } else if (transition === 'date' && selectedButton) {
      pop(selectedButton, 1.06, 200);
    }
  }

  draw(transition?: 'mode' | 'date' | 'prev' | 'next') {
    if (this.editing) return;
    const nowMs = Date.now();
    const todayKey = day(new Date(nowMs));
    const curDayKey = day(this.selected);
    const settings = this.planner.settings;
    const manual = settings.get_boolean('manual-order');
    const hideAllDay = settings.get_boolean('hide-all-day');
    const items = this.items();
    const overdue = curDayKey === todayKey ? overdueTasks(this.planner.tasks, todayKey) : [];
    const dayEvents = this.planner.eventsOnDay(this.selected).filter((e) => !hideAllDay || !e.allDay);
    const nextSig = JSON.stringify([
      todayKey,
      curDayKey,
      this.month,
      manual,
      hideAllDay,
      this.highlighted ?? '',
      this.error,
      this.planner.calendarStatus,
      this.undo?.task.id ?? '',
      items,
      overdue,
      dayEvents.map((e) => [e.title, e.start, e.end, e.calendar, e.link]),
    ]);
    if (!transition && nextSig === this.lastDrawSig && this.actor.get_n_children() > 0) return;
    this.lastDrawSig = nextSig;
    const prevScroll = this.actor.get_last_child();
    const preserveScroll = !transition && curDayKey === this.lastDayKey && prevScroll instanceof St.ScrollView;
    if (preserveScroll) this.lastScrollY = prevScroll.vadjustment.value;
    else this.lastScrollY = 0;
    this.lastDayKey = curDayKey;
    this.focus();
    this.actor.remove_all_transitions();
    this.actor.opacity = 255;
    this.actor.translation_y = 0;
    this.actor.destroy_all_children();
    this.calendar(transition);
    const done = items.filter((t) => t.done).length;
    const allDayToggle = action(
      hideAllDay ? 'All-day off' : 'All-day',
      () => {
        settings.set_boolean('hide-all-day', !hideAllDay);
        this.draw('date');
      },
      hideAllDay ? 'mirai-chip' : 'mirai-chip mirai-primary',
    );
    allDayToggle.checked = !hideAllDay;
    allDayToggle.accessible_name = hideAllDay ? 'Show all-day events' : 'Hide all-day events';
    this.actor.add_child(
      row(
        label('Tasks', 'mirai-title'),
        label(done + ' / ' + items.length, 'mirai-muted'),
        space(),
        allDayToggle,
        action(manual ? 'Manual' : 'By time', () => {
          settings.set_boolean('manual-order', !manual);
          this.draw('date');
        }),
        action('Add task', () => this.edit(), 'mirai-primary'),
      ),
    );
    const list = stack('mirai-list');
    if (this.undo) {
      const saved = this.undo;
      const undoRow = row(
        label('Removed "' + saved.task.title + '"', 'mirai-caption'),
        space(),
        action(
          'Undo',
          () => {
            this.life.cancel('undo');
            this.undo = undefined;
            const restored = [...this.planner.tasks];
            restored.splice(Math.min(saved.index, restored.length), 0, saved.task);
            this.save(restored);
          },
          'mirai-chip',
        ),
      );
      list.add_child(undoRow);
    }
    const isToday = curDayKey === todayKey;
    let scrollTarget: St.Widget | undefined;
    if (overdue.length) {
      list.add_child(label('Overdue · ' + overdue.length, 'mirai-error'));
      for (const task of overdue) list.add_child(this.taskRow(task, 0, overdue, true));
    }
    for (const e of dayEvents) {
      const rowActor = eventRow(e);
      list.add_child(rowActor);
      if (isToday && !scrollTarget && !e.allDay && e.end > nowMs) scrollTarget = rowActor;
    }
    items.forEach((task, i) => {
      const rowActor = this.taskRow(task, i, items);
      list.add_child(rowActor);
      if (isToday && !scrollTarget && !task.done && task.start) {
        const hhmm = new Date(nowMs);
        const cur =
          String(hhmm.getHours()).padStart(2, '0') + ':' + String(hhmm.getMinutes()).padStart(2, '0');
        if ((task.end || task.start) >= cur) scrollTarget = rowActor;
      }
    });
    if (!list.get_n_children()) list.add_child(label('No tasks or events for this day.', 'mirai-muted', true));
    if (this.error) list.add_child(label(this.error, 'mirai-error', true));
    if (this.planner.calendarStatus) {
      const statusLabel = label(this.planner.calendarStatus, 'mirai-caption', true);
      statusLabel.x_expand = true;
      const isError = !this.planner.calendarStatus.startsWith('Updating');
      list.add_child(
        isError
          ? row(
              statusLabel,
              action('Retry', () => this.retryCalendar(), 'mirai-chip'),
              action('Settings', () => this.openPreferences(), 'mirai-chip'),
            )
          : statusLabel,
      );
    }
    const agenda = scrollable(list, this.month ? 94 : 168);
    // Keep the scrollbar out of the hit area of remove and snooze buttons.
    agenda.overlay_scrollbars = false;
    this.actor.add_child(agenda);
    if (preserveScroll && this.lastScrollY > 0) {
      const savedY = this.lastScrollY;
      this.life.after('autoscroll', 24, () => {
        if (this.life.closed || !agenda.mapped) return;
        const adj = agenda.vadjustment;
        adj.value = Math.max(0, Math.min(adj.upper - adj.page_size, savedY));
      });
    } else if (isToday && scrollTarget) {
      const target = scrollTarget;
      this.life.after('autoscroll', 40, () => {
        if (this.life.closed || !agenda.mapped || !target.mapped) return;
        const adj = agenda.vadjustment;
        if (adj.upper <= adj.page_size) return;
        adj.value = Math.max(0, Math.min(adj.upper - adj.page_size, target.y));
      });
    }
    if (transition === 'date' || transition === 'mode') slideIn(agenda, 5, 210);
    this.resize();
  }
}
