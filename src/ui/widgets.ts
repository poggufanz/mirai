import {column} from './compat';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';

export const center = Clutter.ActorAlign.CENTER;

export function icon(name: string, size = 16) {
  return new St.Icon({icon_name: name, icon_size: size, y_align: center});
}

export function button(name: string, action: () => void, style = 'mirai-button') {
  const b = new St.Button({
    accessible_name: name,
    style_class: style,
    can_focus: true,
    track_hover: true,
    y_align: center,
  });
  b.connect('clicked', action);
  return b;
}

export function iconButton(name: string, glyph: string, action: () => void, style?: string) {
  const b = button(name, action, style);
  b.set_child(icon(glyph));
  return b;
}

export function label(text: string, style = 'mirai-label', wrap = false) {
  const result = new St.Label({text, style_class: style, y_align: center});
  const t = result.clutter_text;
  t.set_ellipsize(Pango.EllipsizeMode.NONE);
  if (wrap) {
    t.set_single_line_mode(false);
    t.set_line_wrap(true);
    t.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
  }
  return result;
}

export function stack(style = 'mirai-stack') {
  return new St.BoxLayout({...column, style_class: style, x_expand: true});
}

export function row(...children: Clutter.Actor[]) {
  const box = new St.BoxLayout({style_class: 'mirai-row'});
  children.forEach((child) => box.add_child(child));
  return box;
}

export function space() {
  return new St.Widget({x_expand: true});
}

export function action(text: string, run: () => void, style = 'mirai-button') {
  const b = button(text, run, style);
  b.label = text;
  return b;
}

export function entry(hint: string, value = '', limit = 160) {
  const box = new St.Entry({
    hint_text: hint,
    accessible_name: hint,
    style_class: 'mirai-entry',
    can_focus: true,
    x_expand: true,
    y_align: center,
  });
  // Clutter updates the IM cursor when a nonempty editable field is painted,
  // even if another field owns the input method. Only the focused field edits.
  const text = box.clutter_text;
  text.set_selectable(true);
  text.set_editable(false);
  text.connect_after('key-focus-in', () => text.set_editable(true));
  text.connect_after('key-focus-out', () => text.set_editable(false));
  text.set_max_length(limit);
  box.text = value;
  return box;
}

export function scrollable(child: St.BoxLayout, maxHeight = 250) {
  const scroll = new St.ScrollView({
    x_expand: true,
    hscrollbar_policy: St.PolicyType.NEVER,
    overlay_scrollbars: true,
  });
  scroll.style = 'max-height: ' + maxHeight + 'px;';
  scroll.set_child(child);
  return scroll;
}

export function copy(text: string) {
  if (text) St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
}

// In an St.Button a non-expanding child is centred by default. Give rows
// the full allocation so dates, event titles and edit targets share an edge.
export function listButton(name: string, run: () => void, child: St.Widget, style = 'mirai-edit') {
  const b = button(name, run, style);
  b.x_expand = child.x_expand = true;
  child.x_align = Clutter.ActorAlign.FILL;
  b.set_child(child);
  return b;
}

export function singleLine(text: string, style = 'mirai-label') {
  const item = label(text.replace(/\s+/g, ' '), style);
  item.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
  item.x_expand = true;
  return item;
}

export function segments(names: [string, string], choose: (second: boolean) => void, second = false) {
  const actor = row();
  actor.add_style_class_name('mirai-segments');
  const buttons = names.map((name, i) =>
    action(
      name,
      () => {
        if (!buttons[i].checked) choose(i === 1);
      },
      'mirai-segment',
    ),
  );
  const select = (value: boolean) => buttons.forEach((b, i) => (b.checked = value === (i === 1)));
  buttons.forEach((b) => actor.add_child(b));
  select(second);
  return {actor, select};
}
