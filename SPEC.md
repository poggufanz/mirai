# Mirai 2.2 · Visual design and information architecture

## Identity

Mirai extends GNOME’s own clock. Borrow the careful typography and hairline dividers of Linear and the information density and keyboard interaction of Raycast. Use GNOME symbolic icons, the native calendar, Shell focus behavior and system scaling. Mirai’s distinguishing details are the contour joined to the clock, the three-line synchronized lyric display and the solar arc that tracks local time.

In 2.0, nine icons changed position between views. Flat black backgrounds, a brown note card, empty space in Focus and Water and a disconnected Shelf made the views feel unrelated. Mirai uses one navigation row, one surface and inline details. The composition is original to Mirai. In 2.1.0, keeping every tab name visible left little room between controls. The compact navigation below gives those controls room while keeping each name discoverable.

### Project identity

Use **Mirai** in the interface, source, tests, documentation and distribution. The extension UUID is `mirai@local`, the settings schema is `org.gnome.shell.extensions.mirai` and the package is `mirai@local.shell-extension.zip`. Use `mirai-` for Shell actors and style classes, including `mirai-header`. Use `MIRAI_` for project-specific environment variables. Keep upstream attribution and license notices with the distribution.

A change of UUID creates a separate GNOME installation. Preserve existing settings through a one-time import from an explicitly selected previous installation. Copy only compatible, previously set values. Keep existing Mirai choices and skip temporary preview states. Keep secrets in the existing Secret Service schema. Run one copy of the extension at a time.

## Five fixed tabs

Keep the same order, button positions and accessible names in every view, including forms, widget details, Prayer and Translate. Keep Preferences and Collapse in a separate group on the right. Ignore legacy ordering preferences. A disabled activity keeps its position and offers a route to Preferences.

| Order | Tab | Content and interaction |
| --- | --- | --- |
| 1 | Media | MPRIS artwork, metadata, source selection, three lines of lyrics, playback position, transport controls and volume. Artwork adds a subtle tint across the entire surface. |
| 2 | Hub | Focus and Water sit side by side in asymmetric cards with direct controls. Prayer expands inline to the solar arc and full schedule. Two selected widgets, Today, notes and notifications share the same flow. Reminders and indicators open the relevant section. |
| 3 | Calendar | Week and Month modes, date navigation, iCal events, task list and editor. Keep the header easy to reach when lists scroll. |
| 4 | Shelf & OCR | Compact drop target, file and text cards, optional clipboard history and a Smart OCR preview. The GTK window meets the Shell surface without a gap. |
| 5 | Mirai AI | Conversation icon and an internal Ask / Translate selector. Preserve shortcuts, streamed answers, local arithmetic, currency conversion, side-by-side translations and copy actions. |

### Compact navigation

- Open with five symbolic icons. The selected tab has a quiet tinted background even when its label is hidden. Keep the full accessible name on every button at all times.
- Hovering a tab expands its name beside its icon. Leaving the tab collapses the name. Keyboard focus offers the same disclosure. Reveal one name at a time and clear it when the drawer closes.
- A preview never changes the active view. Select with a click, keyboard activation, the wheel or the arrow keys. Selection alone must leave the label compact.
- Keep the pointer targets, adjacent icons, utility buttons, divider and content in place throughout the transition. A quick sweep across the row must leave no stale labels. Honor GNOME’s animation preferences and allow for large text and display scaling.

Clicking the native clock always opens the GNOME calendar. Mirai’s Calendar tab provides a separate agenda and tasks. Wheel and arrow navigation cycle through the five tabs. Individual activities remain configurable in Preferences.

## Shared visual tokens

| Role | Value and behavior |
| --- | --- |
| Surface | Cool charcoal `#191c24` at roughly 90–96% opacity over a blurred background. Use the same base for every tab and the GTK join. Increase opacity when blur is disabled. |
| Ambient tint | Sample artwork asynchronously. Blend a bounded amount of color into the base, falling back to slate blue. Retain the tint across tabs. Avoid neon gradients and glowing outlines. |
| Layers | Cards and inputs use 5–9% white with a one-pixel, 8–12% white border. Separate list rows with fine dividers. Notes use a neutral layer. |
| Typography | GNOME interface font. Primary text `#f4f6fb`, secondary text `#bac2d0`, cool accent `#b6cdff`, active lyrics `#9ce6cf` and sun `#ffd17f`. Use 11–13 px for labels, 16–18 px for headings and 22–26 px for key figures. Target a minimum contrast ratio of 4.5:1 for body text. |
| Layout | Base width of 488 logical pixels across tabs, 16 px insets, 8–12 px gaps, 10–12 px card radii and 16 px bottom corners. Left-align dates, titles and list content. Center calendar cells, buttons and playback controls. |
| Height | Fit the content up to 400 logical pixels below the top bar at 100% scale, or less on a short monitor. Include the GTK tray in the Shelf budget. Scroll long content below the fixed navigation. Avoid empty filler space. |

The default Glass style uses a frosted surface. Classic, Floating, Glass, battery saver and reduced motion share the same color hierarchy. Closing or switching views must leave no stray blur, shadow or input region below the panel.

## Data integrity

- Show a single Prayer location consistent with the coordinates and time zone. Keep the calculation method in Preferences. For Jakarta, show Jakarta and its time zone without a second city label.
- Route widgets, reminders and shortcuts by stable tab and section IDs, independent of legacy preferences.
- Preserve tasks, notes, statistics, credentials, feature preferences, optional clipboard functionality and file transfers when upgrading from 2.0.

## Top bar boundaries

Mirai uses `Main.panel.statusArea.dateMenu` and GNOME’s native clock label. Keep the container in its original slot. Allocate equal space on both sides so the clock stays centered. Measure again when the clock text, calendar indicators, monitor, scale or panel allocation changes.

- Confine the closed background and corners to the panel allocation. The theme determines panel height, clock font and the vertical position of the button’s children. Nothing extends below the panel.
- Apply this to media, lyrics, focus, volume, brightness, battery, input language, Caps Lock, reminders and notifications. When closed, Mirai receives no clicks below the panel.
- Attach the open drawer to the bottom edge of the top bar. Follow the actual clock position when other indicators share the center area.
- Classic, Floating and Glass follow the same boundaries. Ignore obsolete vertical offsets when importing settings.
- Release Mirai’s input region when the calendar or overview opens and when fullscreen hiding is enabled in a fullscreen window. Restore the calendar button and all Shell overrides on disable.

## Interaction

- The date opens GNOME’s calendar. Side buttons open the relevant activity. Clock hover uses a configurable delay. A click pins the drawer. Escape and Collapse close it.
- Disabling an activity stops its work and suppresses stale reminders. Keep all five navigation positions.
- In live mode, transient indicators take priority while the drawer is closed. Restore the current focus countdown or media when the indicator expires. GNOME handles critical and actionable notifications.
- Follow GNOME’s motion settings. Battery saver pauses the waveform and blur while running on battery power.

## Components

| Files | Responsibilities |
| --- | --- |
| `src/ui/dateBar.ts`, `notch.ts` | Native clock, contour, measurement, keyboard focus, fullscreen behavior, interaction and placement |
| `src/core/system.ts`, `mpris.ts`, `src/ui/media.ts` | OSD, notifications, UPower, Gvc, MPRIS, audio controls and lyrics |
| `src/ui/shelf.ts`, `tray.ts`, `src/core/channel.ts` | GTK 4 file and text transfers and a local channel with PID verification |
| `src/core/clipboard.ts`, `ocr.ts`, `src/ocr.py` | Optional clipboard history, screen region selection and local recognition |
| `src/core/agenda.ts`, `planner.ts`, `timer.ts`, `prayer.ts` | Tasks, reminders, daily notes, Pomodoro sessions and prayer times |
| `src/ui/tasks.ts`, `focus.ts`, `dashboard.ts`, `navigation.ts` | Calendar, forms, widgets, daily summary and tab navigation |
| `src/core/services.ts`, `web.ts`, `accounts.ts` | Cancellable HTTPS requests, Secret Service and service status |
| `src/calendar.ts`, `src/core/ical.ts` | Out-of-process iCal parsing, time zones and recurring events |
| `src/ui/ask.ts`, `src/core/assistant.ts` | Questions, translation, arithmetic and exchange rates |
| `src/prefs/`, `src/core/releases.ts` | Adwaita preferences and optional private release checks |

## Verification contract

1. Test the TypeScript logic, validate the schema, audit the archive and install the ZIP in an empty profile.
2. Compare the full screen width below the panel before and after enabling Mirai. Cover panel heights of 24, 28, 32, 36 and 44 pixels, multiple styles, scales and clock formats. Use a 2880 × 1800 monitor for HiDPI.
3. Exercise the native calendar, opening and closing, media, reminders, all tabs and Hub details, fullscreen transitions, preferences, OCR, file dragging, clipboard behavior and cleanup across two enable/disable cycles.
4. Verify compact tabs with a real pointer sequence and keyboard focus. Check labels, selected state, stable target geometry, rapid movement, pointer exit and reopening. Capture the resting row and expanded names.
5. Exercise account services with fixtures and a disposable keyring. Test Ubuntu 24.04 audio with a virtual sink. Fail verification on JavaScript, GTK or Clutter warnings and errors from the test session.
6. Run `tsc --noEmit`, unit tests and `./scripts/verify.sh` in isolated GNOME Shell. Capture the five tabs, expanded Prayer, month calendar and both AI modes. Review surface consistency, icon placement, contrast, alignment and height including Shelf. Record issues, refine the design and repeat the captures before release.
7. Check the manifest, settings, archive contents, style names and one-time settings import in isolation.
8. Write project documentation, screenshots with sample content, release titles and release notes in English. Preserve the user’s desktop locale, original media metadata and multilingual inputs and outputs.
