import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {
  answerChunk,
  cachedRates,
  calculate,
  conversion,
  convert,
  convertUnit,
  decodeCalcHistory,
  decodeHistory,
  decodePresets,
  defaultPresets,
  encodeCalcHistory,
  encodeHistory,
  isLiveExpression,
  openaiChunk,
  openaiQuestion,
  question,
  quickLanguages,
  readRates,
  splitCodeBlocks,
  translated,
  UndoBuffer,
  type AiPreset,
  type CalcEntry,
  type ChatTurn,
  type Conversion,
  type Rates,
} from '../core/assistant';
import {Lifetime} from '../core/lifetime';
import {deleteFile, readFileText, writeFileText} from '../core/storage';
import {aiEndpointUrl, modelUrl, Web, WebError, type WebRecovery} from '../core/web';
import {slideIn, slideX} from './compat';
import {action, copy, entry, iconButton, label, row, scrollable, segments, space, stack} from './widgets';

const format = (n: number) => n.toLocaleString(undefined, {maximumSignificantDigits: 13});

function historyPath() {
  return GLib.build_filenamev([GLib.get_user_data_dir(), 'mirai', 'chat-history.json']);
}

function calcHistoryPath() {
  return GLib.build_filenamev([GLib.get_user_data_dir(), 'mirai', 'calc-history.json']);
}

function horizontalScroll(child: St.BoxLayout) {
  const sv = new St.ScrollView({
    x_expand: true,
    hscrollbar_policy: St.PolicyType.EXTERNAL,
    vscrollbar_policy: St.PolicyType.NEVER,
    overlay_scrollbars: true,
  });
  sv.set_child(child);
  sv.connect('scroll-event', (_a, e) => {
    const dir = e.get_scroll_direction();
    let dx = 0;
    if (dir === Clutter.ScrollDirection.SMOOTH) {
      const [sx, sy] = e.get_scroll_delta();
      dx = Math.abs(sx) > Math.abs(sy) ? sx * 24 : sy * 24;
    } else if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.LEFT) {
      dx = -48;
    } else if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.RIGHT) {
      dx = 48;
    }
    if (!dx) return Clutter.EVENT_PROPAGATE;
    const adj = sv.hadjustment;
    if (adj.upper <= adj.page_size) return Clutter.EVENT_PROPAGATE;
    adj.value = Math.max(0, Math.min(adj.upper - adj.page_size, adj.value + dx));
    return Clutter.EVENT_STOP;
  });
  return sv;
}

export class Ask {
  readonly actor = stack();
  readonly life = new Lifetime();
  readonly input = entry('Ask a question or try 24 × 1000 =', '', 3000);
  private status = label('', 'mirai-caption', true);
  private answer = label('', 'mirai-answer', true);
  private answerBlocks = stack('mirai-stack');
  private answerBody = stack('mirai-answer-body');
  private output = scrollable(this.answerBody, 134);
  private inputBody = stack('mirai-stack');
  private inputScroll = scrollable(this.inputBody, 102);
  private languages = label('', 'mirai-muted', true);
  private langPicker: St.Button;
  private langBar = row();
  private langScroll: St.ScrollView;
  private langRow = row();
  private langOpen = false;
  private presetRow = row();
  private presetScroll: St.ScrollView;
  private presetEditor = stack('mirai-card mirai-detail');
  private presetOpen = false;
  private turnNav = row();
  private turnLabel = label('', 'mirai-caption');
  private turnCursor = -1;
  private switchMode = segments(['Ask', 'Translate'], (translate) => this.mode(translate));
  private clear = action('New chat', () => this.reset(false));
  private submit = action('Send', () => this.send(), 'mirai-primary');
  private setupButton;
  private retryButton;
  private refreshRatesButton;
  private undoClearButton;
  private calcHistoryButton;
  private calcHistoryBox = stack('mirai-card mirai-detail');
  private calcHistoryOpen = false;
  private copy = iconButton('Copy answer', 'edit-copy-symbolic', () => {
    copy(this.answer.text);
    this.status.text = 'Copied to clipboard';
  });
  private translate = false;
  private turns: ChatTurn[] = [];
  private undoTurns?: ChatTurn[];
  private prevPresets?: AiPreset[];
  private undo = new UndoBuffer();
  private restoring = false;
  private busy = false;
  private automatic = false;
  private prompt = '';
  private sideBySide = row();
  private previous = label('', 'mirai-muted', true);
  private lastRatesAttempt = 0;
  private ratesPending = false;
  private lastAnswer?: number;
  private calcHistory: CalcEntry[] = [];
  private loadGen = 0;
  private calcLoadGen = 0;
  private lastStreamText = '';
  private lastStreamStatus = '';
  private lastRichSig = '';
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
    this.retryButton = action('Retry', () => this.send(), 'mirai-chip');
    this.retryButton.visible = false;
    this.refreshRatesButton = action(
      'Refresh',
      () => {
        const req = conversion(this.input.text.trim());
        if (!req || this.ratesPending) return;
        this.lastRatesAttempt = 0;
        this.settings.set_string('rates-cache', '');
        this.currency(req);
      },
      'mirai-chip',
    );
    this.refreshRatesButton.visible = false;
    this.undoClearButton = action(
      'Undo',
      () => {
        if (!this.undoTurns) return;
        this.life.cancel('undo-clear');
        this.turns = this.undoTurns;
        this.undoTurns = undefined;
        this.undoClearButton.visible = false;
        this.turnCursor = Math.floor(this.turns.length / 2) - 1;
        this.saveHistory();
        const lastUser = [...this.turns].reverse().find((t) => t.role === 'user')?.parts[0]?.text ?? '';
        const lastModel = [...this.turns].reverse().find((t) => t.role === 'model');
        if (lastUser) {
          this.prompt = lastUser;
          this.previous.text = lastUser.length > 120 ? lastUser.slice(0, 120) + '…' : lastUser;
          this.previous.visible = !this.translate;
        }
        this.syncTurnNav();
        this.result(lastModel?.parts[0]?.text ?? '', (lastModel?.provider ?? this.providerLabel) + '  ·  Chat restored');
      },
      'mirai-chip',
    );
    this.undoClearButton.visible = false;
    this.calcHistoryButton = action(
      'History',
      () => {
        this.calcHistoryOpen = !this.calcHistoryOpen;
        this.calcHistoryBox.visible = !this.translate && this.calcHistoryOpen && this.calcHistory.length > 0;
        if (this.calcHistoryBox.visible) this.buildCalcHistory();
        if (this.actor.mapped) this.resize();
      },
      'mirai-preset',
    );
    this.calcHistoryButton.visible = false;
    this.calcHistoryBox.visible = false;
    this.langPicker = action(
      this.language + ' ▾',
      () => {
        this.langOpen = !this.langOpen;
        this.langScroll.visible = this.translate && this.langOpen;
        if (this.actor.mapped) this.resize();
      },
      'mirai-lang-chip',
    );
    this.langBar.add_style_class_name('mirai-preset-row');
    this.langScroll = horizontalScroll(this.langBar);
    this.langScroll.visible = false;
    this.buildLangBar();
    this.languages.x_expand = true;
    this.langRow.add_child(this.languages);
    this.langRow.add_child(this.langPicker);
    this.presetRow.add_style_class_name('mirai-preset-row');
    this.presetScroll = horizontalScroll(this.presetRow);
    this.presetEditor.visible = false;
    this.buildPresets();
    this.turnNav.add_style_class_name('mirai-turn-nav');
    this.turnNav.add_child(iconButton('Previous turn', 'go-previous-symbolic', () => this.stepTurn(-1), 'mirai-small'));
    this.turnNav.add_child(this.turnLabel);
    this.turnNav.add_child(iconButton('Next turn', 'go-next-symbolic', () => this.stepTurn(1), 'mirai-small'));
    this.turnNav.visible = false;
    this.actor.add_child(row(this.switchMode.actor, space(), this.calcHistoryButton, this.turnNav, this.clear));
    this.actor.add_child(this.presetScroll);
    this.actor.add_child(this.presetEditor);
    this.actor.add_child(this.calcHistoryBox);
    this.input.add_style_class_name('mirai-prompt');
    this.input.clutter_text.set_single_line_mode(false);
    this.input.clutter_text.set_line_wrap(true);
    this.input.clutter_text.set_activatable(false);
    this.input.clutter_text.connect('key-focus-in', () => {
      if (this.actor.mapped) this.focus();
    });
    this.inputBody.add_child(this.input);
    this.input.clutter_text.connect('text-changed', () => this.changed());
    this.actor.add_child(this.langRow);
    this.actor.add_child(this.langScroll);
    this.actor.add_child(this.previous);
    this.sideBySide.add_child(this.inputScroll);
    this.answerBody.add_child(this.answer);
    this.answerBlocks.visible = false;
    this.answerBody.add_child(this.answerBlocks);
    this.actor.add_child(this.output);
    this.actor.add_child(this.sideBySide);
    this.actor.add_child(
      row(
        this.status,
        space(),
        this.undoClearButton,
        this.refreshRatesButton,
        this.setupButton,
        this.retryButton,
        this.copy,
        this.submit,
      ),
    );
    this.status.x_expand = true;
    this.life.signal(
      settings,
      settings.connect('changed::translate-to', () => {
        this.langPicker.label = this.language + ' ▾';
        this.buildLangBar();
        if (this.translate) {
          const source = this.languages.text.split('→')[0]?.trim() || 'Detect language';
          this.languages.text = source + '   →   ' + this.language;
        }
        if (this.alternate) {
          const altSource = this.alternate.languages.split('→')[0]?.trim() || 'Detect language';
          this.alternate.languages = altSource + '   →   ' + this.language;
        }
      }),
    );
    this.life.signal(
      settings,
      settings.connect('changed::ai-presets', () => {
        this.buildPresets();
        if (this.presetOpen) this.buildPresetEditor();
      }),
    );
    this.mode(false);
    this.loadHistory();
    this.loadCalcHistory();
  }

  private get provider() {
    return this.settings.get_string('gemini-provider');
  }

  private get providerLabel() {
    if (this.provider === 'ollama') return 'Ollama';
    if (this.provider === 'openai') return 'AI';
    return 'Gemini';
  }

  private get pairCount() {
    return Math.floor(this.turns.length / 2);
  }

  private syncTurnNav() {
    const count = this.pairCount;
    this.turnNav.visible = !this.translate && count > 1;
    if (!this.turnNav.visible) return;
    if (this.turnCursor < 0 || this.turnCursor >= count) this.turnCursor = count - 1;
    this.turnLabel.text = this.turnCursor + 1 + ' / ' + count;
  }

  private stepTurn(delta: number) {
    const count = this.pairCount;
    if (count < 2) return;
    this.turnCursor = (this.turnCursor + delta + count) % count;
    const user = this.turns[this.turnCursor * 2]?.parts[0]?.text ?? '';
    const modelTurn = this.turns[this.turnCursor * 2 + 1];
    const reply = modelTurn?.parts[0]?.text ?? '';
    this.prompt = user;
    this.previous.text = user.length > 120 ? user.slice(0, 120) + '…' : user;
    this.previous.visible = !!user;
    this.syncTurnNav();
    this.result(
      reply,
      (modelTurn?.provider ?? this.providerLabel) + '  ·  Turn ' + (this.turnCursor + 1) + ' of ' + count,
    );
  }

  private buildLangBar() {
    this.langBar.destroy_all_children();
    for (const lang of quickLanguages) {
      const chip = action(
        lang,
        () => {
          this.settings.set_string('translate-to', lang);
          this.langOpen = false;
          this.langScroll.visible = false;
          if (this.actor.mapped) this.resize();
        },
        lang === this.language ? 'mirai-preset mirai-primary' : 'mirai-preset',
      );
      this.langBar.add_child(chip);
    }
  }

  private buildPresetEditor() {
    this.presetEditor.destroy_all_children();
    const list = decodePresets(this.settings.get_string('ai-presets'));
    for (const [idx, preset] of list.entries()) {
      const name = label(preset.label, 'mirai-caption');
      name.x_expand = true;
      this.presetEditor.add_child(
        row(
          name,
          iconButton(
            'Remove ' + preset.label,
            'edit-delete-symbolic',
            () => {
              const next = list.filter((_, i) => i !== idx);
              this.settings.set_string('ai-presets', next.length ? JSON.stringify(next) : '');
            },
            'mirai-small',
          ),
        ),
      );
    }
    if (list.length < 8) {
      const nameField = entry('Name', '', 24);
      const promptField = entry('Prompt prefix…', '', 500);
      promptField.x_expand = true;
      const saveBtn = action(
        'Add',
        () => {
          const n = nameField.text.trim();
          const p = promptField.text.trim();
          if (!n || !p) return;
          this.settings.set_string('ai-presets', JSON.stringify([...list, {label: n, prompt: p + '\n'}]));
        },
        'mirai-chip',
      );
      this.presetEditor.add_child(row(nameField, promptField, saveBtn));
    }
    const footer = row(
      action(
        'Reset defaults',
        () => {
          this.prevPresets = list;
          this.settings.set_string('ai-presets', JSON.stringify(defaultPresets));
        },
        'mirai-chip',
      ),
    );
    if (this.prevPresets) {
      const saved = this.prevPresets;
      footer.add_child(
        action(
          'Undo reset',
          () => {
            this.prevPresets = undefined;
            this.settings.set_string('ai-presets', JSON.stringify(saved));
          },
          'mirai-chip',
        ),
      );
    }
    footer.add_child(space());
    footer.add_child(
      action(
        'Done',
        () => {
          this.presetOpen = false;
          this.presetEditor.visible = false;
          this.prevPresets = undefined;
          if (this.actor.mapped) this.resize();
        },
        'mirai-chip',
      ),
    );
    this.presetEditor.add_child(footer);
  }

  private buildCalcHistory() {
    this.calcHistoryBox.destroy_all_children();
    if (!this.calcHistory.length) {
      this.calcHistoryBox.visible = false;
      return;
    }
    this.calcHistoryBox.add_child(
      row(
        label('Recent calculations', 'mirai-caption'),
        space(),
        action(
          'Clear',
          () => {
            this.calcHistory = [];
            this.calcHistoryOpen = false;
            this.calcHistoryBox.visible = false;
            this.calcHistoryButton.visible = false;
            this.saveCalcHistory();
            if (this.actor.mapped) this.resize();
          },
          'mirai-chip',
        ),
      ),
    );
    for (const item of this.calcHistory.slice(0, 6)) {
      const exprLabel = label(item.expr + '  =  ' + item.answer, 'mirai-caption');
      exprLabel.x_expand = true;
      this.calcHistoryBox.add_child(
        row(
          exprLabel,
          action(
            'Use',
            () => {
              this.setText(item.answer);
              this.changed();
              if (this.actor.mapped) this.focus();
            },
            'mirai-preset',
          ),
          iconButton(
            'Copy result',
            'edit-copy-symbolic',
            () => {
              copy(item.answer);
              this.status.text = 'Copied ' + item.answer;
            },
            'mirai-small',
          ),
        ),
      );
    }
  }

  private loadCalcHistory() {
    const gen = ++this.calcLoadGen;
    void readFileText(calcHistoryPath()).then((raw) => {
      if (!raw || gen !== this.calcLoadGen || this.life.closed) return;
      const loaded = decodeCalcHistory(raw);
      if (!loaded.length) return;
      this.calcHistory = loaded;
      this.calcHistoryButton.visible = !this.translate;
    });
  }

  private saveCalcHistory() {
    this.calcLoadGen++;
    if (!this.calcHistory.length) void deleteFile(calcHistoryPath());
    else void writeFileText(calcHistoryPath(), encodeCalcHistory(this.calcHistory));
  }

  private buildPresets() {
    this.presetRow.destroy_all_children();
    for (const preset of decodePresets(this.settings.get_string('ai-presets'))) {
      this.presetRow.add_child(
        action(
          preset.label,
          () => {
            if (this.busy || this.translate) return;
            const current = this.input.text.trim();
            this.setText(current ? preset.prompt + current : preset.prompt);
            this.changed();
            if (this.actor.mapped) this.focus();
          },
          'mirai-preset',
        ),
      );
    }
    this.presetRow.add_child(
      action(
        'Manage',
        () => {
          this.presetOpen = !this.presetOpen;
          this.presetEditor.visible = !this.translate && this.presetOpen;
          if (this.presetEditor.visible) this.buildPresetEditor();
          if (this.actor.mapped) this.resize();
        },
        'mirai-preset',
      ),
    );
  }

  private loadHistory() {
    const gen = ++this.loadGen;
    void readFileText(historyPath()).then((raw) => {
      if (!raw || gen !== this.loadGen || this.life.closed || this.turns.length > 0) return;
      const loaded = decodeHistory(raw);
      if (!loaded.length) return;
      this.turns = loaded;
      this.turnCursor = Math.floor(loaded.length / 2) - 1;
      if (!this.translate && !this.copy.visible) {
        const lastUser = [...this.turns].reverse().find((t) => t.role === 'user')?.parts[0]?.text ?? '';
        const lastModel = [...this.turns].reverse().find((t) => t.role === 'model');
        const lastReply = lastModel?.parts[0]?.text ?? '';
        if (lastUser) {
          this.prompt = lastUser;
          this.previous.text = lastUser.length > 120 ? lastUser.slice(0, 120) + '…' : lastUser;
          this.previous.visible = true;
        }
        this.syncTurnNav();
        if (lastReply)
          this.result(lastReply, (lastModel?.provider ?? this.providerLabel) + '  ·  Restored history');
      }
    });
  }

  private saveHistory() {
    this.loadGen++;
    if (!this.turns.length) void deleteFile(historyPath());
    else void writeFileText(historyPath(), encodeHistory(this.turns));
  }

  private setText(value: string) {
    this.restoring = true;
    this.input.text = value;
    this.input.clutter_text.set_cursor_position(-1);
    this.restoring = false;
  }

  private mode(translate: boolean) {
    if (this.busy && translate !== this.translate) {
      this.status.text = 'Stop the current reply before switching modes.';
      this.switchMode.select(this.translate);
      return;
    }
    const restore = this.alternate;
    const automatic = this.automatic;
    this.cancel();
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
    this.presetScroll.visible = !translate;
    this.presetEditor.visible = !translate && this.presetOpen;
    this.calcHistoryButton.visible = !translate && this.calcHistory.length > 0;
    this.calcHistoryBox.visible = !translate && this.calcHistoryOpen && this.calcHistory.length > 0;
    this.langRow.visible = translate;
    this.langScroll.visible = translate && this.langOpen;
    const restoredSource = restore?.languages?.split('→')[0]?.trim() || 'Detect language';
    this.languages.text = restoredSource + '   →   ' + this.language;
    this.langPicker.label = this.language + ' ▾';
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
    this.syncTurnNav();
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

  private renderRichAnswer(value: string) {
    // During active streaming, keep O(1) plain text updates to avoid quadratic widget churn.
    if (this.busy || this.translate || !value.includes('```')) {
      if (this.lastRichSig) {
        this.lastRichSig = '';
        this.answerBlocks.destroy_all_children();
      }
      this.answer.visible = true;
      this.answerBlocks.visible = false;
      return;
    }
    const segments = splitCodeBlocks(value);
    const hasCode = segments.some((s) => s.code);
    if (!hasCode) {
      if (this.lastRichSig) {
        this.lastRichSig = '';
        this.answerBlocks.destroy_all_children();
      }
      this.answer.visible = true;
      this.answerBlocks.visible = false;
      return;
    }
    if (this.lastRichSig === value) return;
    this.lastRichSig = value;
    this.answer.visible = false;
    this.answerBlocks.visible = true;
    this.answerBlocks.destroy_all_children();
    for (const seg of segments) {
      if (!seg.code) {
        this.answerBlocks.add_child(label(seg.text, 'mirai-answer', true));
      } else {
        const card = stack('mirai-code-card');
        card.add_child(
          row(
            label(seg.lang || 'code', 'mirai-caption'),
            space(),
            iconButton(
              'Copy code',
              'edit-copy-symbolic',
              () => {
                copy(seg.text);
                this.status.text = 'Code copied';
              },
              'mirai-small',
            ),
          ),
        );
        const codeLabel = label(seg.text, 'mirai-code-text', true);
        card.add_child(codeLabel);
        this.answerBlocks.add_child(card);
      }
    }
  }

  private result(value: string, status: string, recovery?: WebRecovery, showRateRefresh = false) {
    const appeared = !this.copy.visible && !!value;
    this.answer.text = value || (this.translate ? 'Translation' : '');
    if (this.translate && !value) this.answer.add_style_class_name('mirai-muted');
    else this.answer.remove_style_class_name('mirai-muted');
    this.renderRichAnswer(value);
    this.status.text = status;
    if (recovery) this.status.add_style_class_name('mirai-error');
    else this.status.remove_style_class_name('mirai-error');
    this.setupButton.visible = recovery === 'config';
    this.retryButton.visible = recovery === 'retry';
    this.refreshRatesButton.visible = showRateRefresh;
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
    if (!this.busy && !this.translate && isLiveExpression(value, this.lastAnswer)) {
      this.life.after('quick', 140, () => this.quick(value.trim()));
    }
    if (!resized && this.actor.mapped) this.resize();
  }

  private quick(value: string) {
    const unit = convertUnit(value);
    if (unit) {
      this.automatic = true;
      this.lastAnswer = unit.value;
      this.result(format(unit.value) + ' ' + unit.unit, 'Converted locally · Enter to copy');
      return true;
    }
    const request = conversion(value);
    if (request) {
      this.automatic = true;
      this.currency(request);
      return true;
    }
    if (!value.endsWith('=') && !isLiveExpression(value, this.lastAnswer)) return false;
    const number = calculate(value, this.lastAnswer);
    this.automatic = true;
    if (number !== undefined) this.lastAnswer = number;
    this.result(
      number === undefined ? '' : format(number),
      number === undefined
        ? 'Check the expression. Use +, −, ×, ÷, %, ^, sqrt(), ans, or parentheses.'
        : 'Calculated locally · Enter to copy',
    );
    return true;
  }

  private displayRate(request: Conversion, rates: Rates, old = false) {
    const value = convert(request, rates);
    if (value !== undefined) this.lastAnswer = value;
    this.result(
      value === undefined ? '' : format(value) + ' ' + request.to,
      value === undefined
        ? 'Currency code unavailable.'
        : (old ? 'Offline rate · ' : '') + rates.source + ' · ' + new Date(rates.time).toLocaleDateString(),
      undefined,
      true,
    );
  }

  private currency(request: Conversion) {
    const cached = cachedRates(this.settings.get_string('rates-cache'));
    if (cached && Date.now() - cached.time < 43200000) {
      this.displayRate(request, cached);
      return;
    }
    this.result('', 'Getting exchange rates…', undefined, false);
    if (this.ratesPending) return;
    if (Date.now() - this.lastRatesAttempt < 60000) {
      if (cached) this.displayRate(request, cached, true);
      else this.result('', 'Exchange rates unavailable. Try again in a minute.', undefined, true);
      return;
    }
    this.lastRatesAttempt = Date.now();
    this.ratesPending = true;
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
        throw new WebError('Exchange rates unavailable.', 'retry');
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
        else this.result('', message, undefined, true);
      },
    );
  }

  private loading(value: boolean) {
    this.busy = value;
    this.submit.label = value ? 'Stop' : this.translate ? 'Translate' : 'Send';
    this.submit.accessible_name = this.submit.label;
    this.input.reactive = !value;
  }

  private flushStream() {
    this.life.cancel('stream-ui');
    if (!this.lastStreamText) return;
    const target = this.translate ? this.language : null;
    const parsed = target ? translated(this.lastStreamText) : null;
    if (parsed?.language) this.languages.text = parsed.language + '   →   ' + target;
    this.result(parsed?.result ?? this.lastStreamText, this.lastStreamStatus);
  }

  private send() {
    if (this.busy) {
      this.cancel();
      return;
    }
    this.life.cancel('quick');
    const text = this.input.text.trim();
    if (!text) return;
    if (!this.translate && this.quick(text)) {
      if (this.copy.visible && this.answer.text) {
        copy(this.answer.text);
        const expr = text.replace(/=$/, '').trim();
        this.calcHistory = [
          {expr, answer: this.answer.text, time: Date.now()},
          ...this.calcHistory.filter((c) => c.expr !== expr || c.answer !== this.answer.text),
        ].slice(0, 20);
        this.calcHistoryButton.visible = true;
        if (this.calcHistoryBox.visible) this.buildCalcHistory();
        this.saveCalcHistory();
        this.status.text = 'Copied to clipboard';
      }
      return;
    }
    this.automatic = false;
    const previousAnswer = this.copy.visible ? this.answer.text : '';
    const provider = this.provider;
    const labelName = this.providerLabel;
    this.loading(true);
    this.lastStreamText = '';
    this.lastStreamStatus = '';
    this.result(previousAnswer, 'Connecting to ' + labelName + '…');
    const target = this.translate ? this.language : null;
    const rates = cachedRates(this.settings.get_string('rates-cache'));
    let response = '';
    const onChunk = (chunk: string, cancel: Gio.Cancellable) => {
      response += chunk;
      if (!this.life.closed && !cancel.is_cancelled() && response) {
        this.lastStreamText = response;
        this.lastStreamStatus = target ? 'Translating…' : 'Writing…';
        if (!this.life.has('stream-ui')) {
          this.life.after('stream-ui', 32, () => this.flushStream());
        }
      }
    };
    this.stopRates();
    void this.web.run(
      'answer',
      async (cancel) => {
        if (provider === 'ollama' || provider === 'openai') {
          const url = aiEndpointUrl(provider, this.settings.get_string('ai-endpoint'));
          const model =
            this.settings.get_string('ai-model').trim() ||
            (provider === 'ollama' ? 'llama3.2' : 'gpt-4o-mini');
          const bearer = provider === 'openai' ? await this.web.credential('openai', cancel) : undefined;
          if (provider === 'openai' && !bearer)
            throw new WebError('Add your API key under Preferences → Services.', 'config');
          const body = openaiQuestion(text, this.turns, target, model, new Date(), rates);
          await this.web.get(url, cancel, {
            body,
            bearer: bearer ?? undefined,
            localOnly: provider === 'ollama',
            publicOnly: provider === 'openai',
            event: (event) => onChunk(openaiChunk(event), cancel),
          });
        } else {
          const key = await this.web.credential('gemini', cancel);
          if (!key) throw new WebError('Add your Gemini API key under Preferences → Services.', 'config');
          const body = question(text, this.turns, target, new Date(), rates);
          const url =
            modelUrl(this.settings.get_string('gemini-model'), provider) + ':streamGenerateContent?alt=sse';
          await this.web.get(url, cancel, {
            body,
            key,
            event: (event) => onChunk(answerChunk(event), cancel),
          });
        }
        if (!response.trim()) throw new WebError(labelName + ' returned no text. Try rephrasing.', 'retry');
        return response.trim();
      },
      (value) => {
        this.life.cancel('stream-ui');
        this.loading(false);
        if (target) {
          const part = translated(value);
          this.result(part.result, 'Translated by ' + labelName);
        } else {
          this.turns.push(
            {role: 'user', parts: [{text}]},
            {role: 'model', parts: [{text: value}], provider: labelName},
          );
          this.turns = this.turns.slice(-20);
          this.turnCursor = Math.floor(this.turns.length / 2) - 1;
          this.saveHistory();
          this.prompt = text;
          this.previous.text = text.length > 120 ? text.slice(0, 120) + '…' : text;
          this.previous.visible = true;
          this.syncTurnNav();
          if (this.input.text.trim() === text) {
            this.setText('');
            this.undo = new UndoBuffer();
          }
          this.result(value, labelName + '  ·  Ask a follow-up');
        }
        this.focus();
      },
      (message, recovery) => {
        this.life.cancel('stream-ui');
        this.loading(false);
        this.result(previousAnswer, message, recovery ?? (message.includes('Preferences') ? 'config' : 'retry'));
        this.focus();
      },
    );
  }

  key(event: Clutter.Event) {
    const key = event.get_key_symbol();
    const modifiers = event.get_state();
    const shift = !!(modifiers & Clutter.ModifierType.SHIFT_MASK);
    const ctrl = !!(modifiers & Clutter.ModifierType.CONTROL_MASK);
    if (
      key === Clutter.KEY_Tab &&
      ((ctrl && !shift) || (!shift && global.stage.key_focus === this.input.clutter_text))
    ) {
      if (this.busy) {
        this.status.text = 'Stop the current reply before switching modes.';
        return true;
      }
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
    this.life.cancel('stream-ui');
    this.web.cancel('answer');
    this.stopRates();
    this.automatic = false;
    if (this.busy || this.status.text === 'Getting exchange rates…') this.status.text = 'Stopped';
    this.loading(false);
  }

  reset(all = true) {
    this.cancel();
    this.langOpen = false;
    this.langScroll.visible = false;
    this.presetOpen = false;
    this.presetEditor.visible = false;
    this.calcHistoryOpen = false;
    this.calcHistoryBox.visible = false;
    if (all) {
      if (this.translate) this.mode(false);
      this.alternate = undefined;
      this.undoTurns = undefined;
      this.undoClearButton.visible = false;
      this.life.cancel('undo-clear');
    }
    let clearedWithUndo = false;
    if (!this.translate) {
      if (!all && this.turns.length > 0) {
        this.undoTurns = [...this.turns];
        this.undoClearButton.visible = true;
        clearedWithUndo = true;
        this.life.after('undo-clear', 6000, () => {
          this.undoTurns = undefined;
          this.undoClearButton.visible = false;
        });
      }
      this.turns = [];
      this.turnCursor = -1;
      this.saveHistory();
      this.prompt = '';
      this.previous.visible = false;
      this.previous.text = '';
      this.syncTurnNav();
    }
    this.setText('');
    this.languages.text = 'Detect language   →   ' + this.language;
    this.undo = new UndoBuffer();
    this.result('', clearedWithUndo ? 'Chat cleared' : this.hint);
  }

  destroy() {
    this.cancel();
    this.life.close();
    this.alternate = undefined;
    this.turns = [];
  }
}
