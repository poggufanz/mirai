import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import {
  answerChunk,
  cachedRates,
  calculate,
  conversion,
  convert,
  convertUnit,
  isLiveExpression,
  question,
  readRates,
  translated,
  UndoBuffer,
  type ChatTurn,
  type Conversion,
  type Rates,
} from '../core/assistant';
import {Lifetime} from '../core/lifetime';
import {modelUrl, Web, WebError} from '../core/web';
import {slideIn, slideX} from './compat';
import {action, copy, entry, iconButton, label, row, scrollable, segments, space, stack} from './widgets';

const format = (n: number) => n.toLocaleString(undefined, {maximumSignificantDigits: 13});

export class Ask {
  readonly actor = stack();
  readonly life = new Lifetime();
  readonly input = entry('Ask a question or try 24 × 1000 =', '', 3000);
  private status = label('', 'mirai-caption', true);
  private answer = label('', 'mirai-answer', true);
  private answerBody = stack('mirai-answer-body');
  private output = scrollable(this.answerBody, 156);
  private inputBody = stack('mirai-stack');
  private inputScroll = scrollable(this.inputBody, 120);
  private languages = label('', 'mirai-muted', true);
  private switchMode = segments(['Ask', 'Translate'], (translate) => this.mode(translate));
  private clear = action('New chat', () => this.reset(false));
  private submit = action('Send', () => this.send(), 'mirai-primary');
  private setupButton;
  private copy = iconButton('Copy answer', 'edit-copy-symbolic', () => {
    copy(this.answer.text);
    this.status.text = 'Copied to clipboard';
  });
  private translate = false;
  private turns: ChatTurn[] = [];
  private undo = new UndoBuffer();
  private restoring = false;
  private busy = false;
  private automatic = false;
  private prompt = '';
  private sideBySide = row();
  private previous = label('', 'mirai-muted', true);
  private lastRatesAttempt = 0;
  private ratesPending = false;
  private alternate?: {
    input: string;
    answer: string;
    status: string;
    languages: string;
    undo: UndoBuffer;
    automatic: boolean;
  };

  constructor(
    private settings: Gio.Settings,
    private web: Web,
    private resize: () => void,
    private focus: () => void,
    preferences: () => void = () => {},
  ) {
    this.setupButton = action('Preferences', preferences, 'mirai-chip');
    this.setupButton.visible = false;
    this.actor.add_child(row(this.switchMode.actor, space(), this.clear));
    this.input.add_style_class_name('mirai-prompt');
    this.input.clutter_text.set_single_line_mode(false);
    this.input.clutter_text.set_line_wrap(true);
    this.input.clutter_text.set_activatable(false);
    this.input.clutter_text.connect('key-focus-in', () => {
      if (this.actor.mapped) this.focus();
    });
    this.inputBody.add_child(this.input);
    this.input.clutter_text.connect('text-changed', () => this.changed());
    this.actor.add_child(this.languages);
    this.actor.add_child(this.previous);
    this.sideBySide.add_child(this.inputScroll);
    this.answerBody.add_child(this.answer);
    this.actor.add_child(this.output);
    this.actor.add_child(this.sideBySide);
    this.actor.add_child(row(this.status, space(), this.setupButton, this.copy, this.submit));
    this.status.x_expand = true;
    this.life.signal(
      settings,
      settings.connect('changed::translate-to', () => {
        if (this.translate) this.languages.text = 'Detect language   →   ' + this.language;
      }),
    );
    this.mode(false);
  }

  private setText(value: string) {
    this.restoring = true;
    this.input.text = value;
    this.input.clutter_text.set_cursor_position(-1);
    this.restoring = false;
  }

  private mode(translate: boolean) {
    const restore = this.alternate;
    const automatic = this.automatic;
    this.cancel();
    // Each segment retains its own draft, result and undo stack. The chat
    // context belongs to Ask only, including after clearing a translation.
    if (translate !== this.translate) {
      this.alternate = {
        input: this.input.text,
        answer: this.copy.visible ? this.answer.text : '',
        status: this.status.text,
        languages: this.languages.text,
        undo: this.undo,
        automatic,
      };
    }
    const switched = translate !== this.translate;
    this.translate = translate;
    this.loading(false);
    this.switchMode.select(translate);
    this.clear.label = this.clear.accessible_name = translate ? 'Clear' : 'New chat';
    this.languages.visible = translate;
    this.languages.text = restore?.languages || 'Detect language   →   ' + this.language;
    this.input.accessible_name = this.input.hint_text = translate
      ? 'Text to translate'
      : 'Ask a question or try 24 × 1000 =';
    this.copy.accessible_name = translate ? 'Copy translation' : 'Copy answer';
    this.restoring = true;
    this.input.clutter_text.set_max_length(translate ? 800 : 3000);
    this.setText(restore?.input ?? '');
    this.undo = restore?.undo ?? new UndoBuffer();
    this.automatic = restore?.automatic ?? false;
    this.inputScroll.width = translate ? 0 : -1;
    this.output.width = translate ? 0 : -1;
    this.output.get_parent()?.remove_child(this.output);
    if (translate) this.sideBySide.add_child(this.output);
    else this.actor.insert_child_below(this.output, this.sideBySide);
    this.previous.visible = !translate && !!this.prompt;
    this.sideBySide.remove_all_transitions();
    this.sideBySide.opacity = 255;
    this.sideBySide.translation_x = 0;
    this.answerBody.remove_all_transitions();
    this.answerBody.opacity = 255;
    this.answerBody.translation_y = 0;
    this.result(restore?.answer ?? '', restore?.status || this.hint);
    if (switched && this.actor.mapped) slideX(this.sideBySide, translate ? 12 : -12, 220);
    if (this.actor.mapped) this.focus();
  }

  private get hint() {
    return this.translate
      ? this.input.text.length + ' / 800  ·  Enter to translate'
      : 'Enter to send  ·  Tab to translate  ·  Shift+Tab to navigate';
  }

  private get language() {
    return this.settings.get_string('translate-to').trim().slice(0, 60) || 'Indonesian';
  }

  private result(value: string, status: string, showSetup = false) {
    const appeared = !this.copy.visible && !!value;
    this.answer.text = value || (this.translate ? 'Translation' : '');
    if (this.translate && !value) this.answer.add_style_class_name('mirai-muted');
    else this.answer.remove_style_class_name('mirai-muted');
    this.status.text = status;
    this.setupButton.visible = showSetup;
    this.copy.visible = !!value;
    this.output.visible = this.translate || !!value;
    if (appeared && this.answerBody.mapped) slideIn(this.answerBody, 5, 200);
    if (this.actor.mapped) this.resize();
  }

  private changed() {
    if (this.restoring) return;
    const value = this.input.text;
    this.undo.push(value);
    this.life.cancel('quick');
    let resized = false;
    if (this.automatic || this.translate) {
      this.automatic = false;
      this.result('', this.hint);
      resized = true;
    }
    if (!this.busy && !this.translate && isLiveExpression(value)) {
      this.life.after('quick', 140, () => this.quick(value.trim()));
    }
    if (!resized && this.actor.mapped) this.resize();
  }

  private quick(value: string) {
    const unit = convertUnit(value);
    if (unit) {
      this.automatic = true;
      this.result(format(unit.value) + ' ' + unit.unit, 'Converted locally');
      return true;
    }
    const request = conversion(value);
    if (request) {
      this.automatic = true;
      this.currency(request);
      return true;
    }
    if (!value.endsWith('=') && !isLiveExpression(value)) return false;
    const number = calculate(value);
    this.automatic = true;
    this.result(
      number === undefined ? '' : format(number),
      number === undefined
        ? 'Check the expression. Use +, −, ×, ÷, %, ^, sqrt() or parentheses.'
        : 'Calculated locally',
    );
    return true;
  }

  private displayRate(request: Conversion, rates: Rates, old = false) {
    const value = convert(request, rates);
    this.result(
      value === undefined ? '' : format(value) + ' ' + request.to,
      value === undefined
        ? 'Currency code unavailable.'
        : (old ? 'Offline rate · ' : '') + rates.source + ' · ' + new Date(rates.time).toLocaleDateString(),
    );
  }

  private currency(request: Conversion) {
    const cached = cachedRates(this.settings.get_string('rates-cache'));
    if (cached && Date.now() - cached.time < 43200000) {
      this.displayRate(request, cached);
      return;
    }
    this.result('', 'Getting exchange rates…');
    if (this.ratesPending) return;
    if (Date.now() - this.lastRatesAttempt < 60000) {
      if (cached) this.displayRate(request, cached, true);
      else this.result('', 'Exchange rates unavailable. Try again in a minute.');
      return;
    }
    this.lastRatesAttempt = Date.now();
    this.ratesPending = true;
    // The providers return the entire table. If the user edited the amount
    // while it was loading, apply it only to the current conversion.
    const current = () => this.automatic && !this.translate && conversion(this.input.text);
    void this.web.run(
      'rates',
      async (cancel) => {
        for (const [source, url] of [
          ['ExchangeRate-API', 'https://open.er-api.com/v6/latest/USD'],
          ['Frankfurter', 'https://api.frankfurter.dev/v1/latest?base=USD'],
        ]) {
          if (cancel.is_cancelled()) break;
          try {
            const data = readRates(JSON.parse(await this.web.get(url, cancel)), source);
            if (data) return data;
          } catch {
            /* The other provider may be reachable. */
          }
        }
        throw new WebError('Exchange rates unavailable.');
      },
      (data) => {
        this.ratesPending = false;
        this.settings.set_string('rates-cache', JSON.stringify(data));
        const latest = current();
        if (latest) this.displayRate(latest, data);
      },
      (message) => {
        this.ratesPending = false;
        const latest = current();
        if (!latest) return;
        if (cached) this.displayRate(latest, cached, true);
        else this.result('', message);
      },
    );
  }

  private loading(value: boolean) {
    this.busy = value;
    this.submit.label = value ? 'Stop' : this.translate ? 'Translate' : 'Send';
    this.submit.accessible_name = this.submit.label;
    this.input.reactive = !value;
  }

  private send() {
    if (this.busy) {
      this.cancel();
      return;
    }
    this.life.cancel('quick');
    const text = this.input.text.trim();
    if (!text || (!this.translate && this.quick(text))) return;
    this.automatic = false;
    const previousAnswer = this.copy.visible ? this.answer.text : '';
    this.loading(true);
    this.result(previousAnswer, 'Connecting to Gemini…');
    const target = this.translate ? this.language : null;
    const body = question(
      text,
      this.turns,
      target,
      new Date(),
      cachedRates(this.settings.get_string('rates-cache')),
    );
    let response = '';
    this.stopRates();
    void this.web.run(
      'answer',
      async (cancel) => {
        const key = await this.web.credential('gemini', cancel);
        if (!key) throw new WebError('Add your Gemini API key under Preferences → Services.');
        const url =
          modelUrl(this.settings.get_string('gemini-model'), this.settings.get_string('gemini-provider')) +
          ':streamGenerateContent?alt=sse';
        await this.web.get(url, cancel, {
          body,
          key,
          event: (event) => {
            response += answerChunk(event);
            if (!this.life.closed && !cancel.is_cancelled() && response) {
              const parsed = target ? translated(response) : null;
              if (parsed?.language) this.languages.text = parsed.language + '   →   ' + target;
              this.result(parsed?.result ?? response, target ? 'Translating…' : 'Writing…');
            }
          },
        });
        if (!response.trim()) throw new WebError('Gemini returned no text. Try rephrasing.');
        return response.trim();
      },
      (value) => {
        this.loading(false);
        if (target) {
          const part = translated(value);
          this.result(part.result, 'Translated by Gemini');
        } else {
          this.turns.push({role: 'user', parts: [{text}]}, {role: 'model', parts: [{text: value}]});
          this.turns = this.turns.slice(-10);
          this.prompt = text;
          this.previous.text = text.length > 120 ? text.slice(0, 120) + '…' : text;
          this.previous.visible = true;
          if (this.input.text.trim() === text) {
            this.setText('');
            this.undo = new UndoBuffer();
          }
          this.result(value, 'Gemini  ·  Ask a follow-up');
        }
        this.focus();
      },
      (message) => {
        this.loading(false);
        this.result(previousAnswer, message, message.includes('Preferences'));
        this.focus();
      },
    );
  }

  key(event: Clutter.Event) {
    const key = event.get_key_symbol();
    const modifiers = event.get_state();
    const shift = !!(modifiers & Clutter.ModifierType.SHIFT_MASK);
    const ctrl = !!(modifiers & Clutter.ModifierType.CONTROL_MASK);
    if (key === Clutter.KEY_Tab && ((ctrl && !shift) || (!shift && global.stage.key_focus === this.input.clutter_text))) {
      this.mode(!this.translate);
      return true;
    }
    if (global.stage.key_focus !== this.input.clutter_text) return false;
    if (ctrl && (key === Clutter.KEY_z || key === Clutter.KEY_Z)) {
      this.setText(this.undo.step(shift ? 1 : -1));
      this.changed();
      return true;
    }
    if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
      if (shift && !this.busy) {
        const text = this.input.clutter_text;
        text.delete_selection();
        text.insert_text('\n', text.get_cursor_position());
      } else this.send();
      return true;
    }
    return false;
  }

  private stopRates() {
    if (this.ratesPending) this.lastRatesAttempt = 0;
    this.ratesPending = false;
    this.web.cancel('rates');
  }

  cancel() {
    this.life.cancel('quick');
    this.web.cancel('answer');
    this.stopRates();
    this.automatic = false;
    if (this.busy || this.status.text === 'Getting exchange rates…') this.status.text = 'Stopped';
    this.loading(false);
  }

  reset(all = true) {
    this.cancel();
    if (all) {
      if (this.translate) this.mode(false);
      this.alternate = undefined;
    }
    if (!this.translate) {
      this.turns = [];
      this.prompt = '';
      this.previous.visible = false;
      this.previous.text = '';
    }
    this.setText('');
    this.languages.text = 'Detect language   →   ' + this.language;
    this.undo = new UndoBuffer();
    this.result('', this.hint);
  }

  destroy() {
    this.cancel();
    this.life.close();
    this.alternate = undefined;
    this.turns = [];
  }
}
