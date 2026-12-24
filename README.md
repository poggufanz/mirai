# Mirai

Mirai brings media controls, tasks and daily activities to **GNOME’s own clock**. When closed, the entire notch stays within the top bar. Click the date to open GNOME’s calendar as usual. Hover over the clock to open Mirai.

| Fedora 45 · GNOME 51 | Ubuntu 24.04 LTS · GNOME 46 |
| --- | --- |
| ![Native clock formats and open player on Fedora](docs/panel.png) | ![Native clock formats and open player on Ubuntu](docs/ubuntu-24.04.png) |

The first three rows show the closed notch in different clock formats. The last row shows the open player. All screenshots come from isolated GNOME sessions with sample data.

## Find a tab

The five icons always follow the same order, **Media → Hub → Calendar → Shelf & OCR → Mirai AI**. Hover over an icon or give it keyboard focus to reveal its name. Move away to hide it. The tinted icon marks the current view. Click to switch views.

| Fedora 45 · GNOME 51 | Ubuntu 24.04 LTS · GNOME 46 |
| --- | --- |
| ![Resting row and each hover state on Fedora, with Hub selected](docs/navigation.png) | ![Resting row and each hover state on Ubuntu, with Hub selected](docs/ubuntu-navigation.png) |

Choose the initial tab under **Activities → Open on hover**. Set the delay or turn off automatic opening under **Notch → Behavior**. The clock opens Media after 220 ms by default.

## Install

**Upgrading from an earlier extension ID?** Keep the previous installation until you have copied your preferences. Follow [the migration steps](#move-from-an-earlier-extension-id) after installing the ZIP and before signing out.

Download `mirai@local.shell-extension.zip`, `migrate.js` and `SHA256SUMS` from the [latest release](https://github.com/poggufanz/mirai/releases/latest). Run these commands in the download directory.

```sh
sha256sum --check SHA256SUMS
gnome-extensions install --force mirai@local.shell-extension.zip
```

**Sign out of GNOME and sign back in once.** GNOME caches JavaScript modules for the lifetime of the session. After signing in, enable Mirai and open Preferences.

```sh
gnome-extensions enable mirai@local
gnome-extensions info mirai@local
gnome-extensions prefs mirai@local
```

GNOME lists **Mirai 2.8.0** as extension version **14**. The extension ID is `mirai@local`. Enabled extensions load automatically at sign-in. If your installation links to a local `dist/` directory, follow the [developer guide](HANDOFF.md) to keep that link intact.

### Move from an earlier extension ID

Skip this step for a new installation or an update from `mirai@local`. For an earlier build under a different ID, find its ID with `gnome-extensions list --user`, then replace `PREVIOUS_ID` in both commands below.

```sh
gjs -m migrate.js PREVIOUS_ID
gnome-extensions disable PREVIOUS_ID
```

The importer copies compatible user-set preferences, tasks, notes and statistics. It preserves any settings already saved in the new installation. Keyring entries are shared and stay in place. Sign out, sign back in and enable `mirai@local`. Keep the older extension disabled. For a checkout linked to `dist/`, use the [developer migration steps](HANDOFF.md#upgrade-a-linked-checkout) before rebuilding.

### Requirements

Mirai supports GNOME Shell 46, 50 and 51. It uses GJS, GTK 4, libadwaita, libsecret, libsoup 3, GeoClue and a Secret Service provider. GNOME desktops usually include these components. Smart OCR also requires Python 3, Tesseract and local language data.

**Ubuntu 24.04 LTS** supports Wayland and Xorg. Install any missing components with the following commands.

```sh
sudo apt install gnome-shell-extension-prefs gjs gir1.2-adw-1 gir1.2-geoclue-2.0 gir1.2-secret-1 gir1.2-soup-3.0 gnome-keyring
sudo apt install python3 tesseract-ocr tesseract-ocr-eng tesseract-ocr-ind
```

**Fedora 45 Workstation** uses Wayland. Mirai can also use the system Tesseract library if the command-line program is unavailable.

```sh
sudo dnf install python3 tesseract tesseract-langpack-eng tesseract-langpack-ind
```

OCR defaults to `eng`. With both language packs installed, enter `eng+ind` under **Services → Installed Tesseract languages** for English and Indonesian text.

### Updates

Open **Notch → Mirai 2.8.0 → Releases** for the latest download. **Check** and optional update alerts check GitHub releases automatically (using the signed-in GitHub CLI when available, or GitHub’s public releases API). With alerts enabled, Mirai checks the release number at startup and once a day. You choose when to download and install updates.

## Controls

| Action | Result |
| --- | --- |
| Click the date or time | Open GNOME’s calendar and notification center |
| Hover over the clock | Open the preferred tab |
| Click a side icon | Open Shelf, Media or the activity behind the current indicator |
| Hover over a tab | Reveal that tab’s name while keeping the current view |
| Scroll over the notch or press ← / → | Switch tabs. Arrow keys move the cursor while editing |
| Click the tools icon | Open Preferences |
| Press Escape or click the up arrow in the corner | Close the drawer |
| Open Hub → Capture | Take a native screenshot, start GNOME’s native screen recorder, or annotate a screenshot |
| Ctrl+Alt+Space | Open Mirai AI. Press Tab to switch between Ask and Translate |
| Ctrl+Alt+Shift+T | Select a screen region, recognize its text locally and copy it |
| Enter / Shift+Enter in Ask | Send / start a new line |
| Ctrl+Z / Ctrl+Shift+Z in Ask | Undo / redo |

Change the global shortcuts under **Services** (Toggle drawer, Ask Mirai, Smart OCR, Clipboard history, File shelf, Media, Hub, Calendar, and Focus). The default OCR shortcut leaves Ctrl+Alt+T available for Ubuntu Terminal. Under **Activities**, turn off individual features to stop their background work. The five tab positions stay fixed. Mirai ignores legacy tab ordering and hiding preferences.

## Five tabs

![Media, Hub, Calendar, Shelf and OCR, Mirai AI and expanded Prayer on Fedora](docs/activities.png)

1. **Media** follows the active MPRIS player. Click the artwork to switch sources. Control playback, position, ±15s seek, shuffle, repeat, lyric timing offsets (`−0.5s / Sync / +0.5s`), volume, and an inline audio output switcher (when multiple outputs are available) in both single-column and side-by-side layouts. Synchronized lyrics highlight the current line between the previous and next lines, with scroll or expand-to-fit top-bar display under **Activities → Media and shelf**. Click the lyrics to wrap long lines.
2. **Hub** puts Focus and Water side by side. Start, pause or skip a Pomodoro session with optional Do Not Disturb, phase completion chime, and 7-day focus stats, log a drink or undo the last one. Open **Prayer** for the solar arc, six local times and Qibla direction. Open **Today** for a seven-day agenda, multiple autosaving quick notes, and up to 20 recent notifications with app icons, per-app filtering, click-to-open, and dismiss actions. **Capture** uses GNOME’s native screenshot and screen recorder, then offers text, freehand pen and arrow annotations before saving or copying the PNG. The Battery widget also reports Bluetooth peripheral battery levels via UPower.
3. **Calendar** switches between **Week** and **Month**. Click the month name to return to today. Tasks support start and end times, color, manual or automatic ordering, reminders and a ten-minute snooze. Google Calendar events are read-only and show a one-click **Join** button for verified meeting links (Google Meet, Zoom, Teams, Webex, Jitsi, Discord).
4. **Shelf & OCR** holds up to 32 local file references and 32 text cards. Drag files onto the top bar notch to open the Shelf automatically, double-click or click Open/Copy path on staged files, and use Select, Ctrl or Shift to multi-select. Removing a card leaves the original file untouched. Optional Clipboard History supports live plain/regex search, pinning, and pause mode. Smart OCR copies recognized text and shows a preview you can copy again or dismiss.
5. **Mirai AI** combines **Ask** and **Translate**. Each mode keeps its own draft, result and undo history. Press **Tab** inside the prompt to switch modes, or **Shift+Tab** to navigate controls. Ask supports conversations through Gemini. Translate shows the source and result side by side. Try live local math (`24 × 1000`, `sqrt(144)`, `15% of 240`), offline unit conversions (`10 km to mi`, `100 C to F`, `1 GB to MB`), or currency conversions (`100 USD to IDR`). All work without a Gemini key.

[More views and forms](docs/details.png) · [Ubuntu 24.04 with Yaru](docs/ubuntu-activities.png) · [Design specification](SPEC.md)

## Customize Mirai

**Notch** controls the Sky Solid, Sky Glass, Sky Deep, Pitch Black, Glass, Classic and Floating styles, minimum width, scale, corners, hover delay, status ring, battery saver and fullscreen behavior. Sky Solid is the default (light sky blue fading to cloud white, without blur). Dark Glass and Classic pick up a subtle album color across tabs. The drawer is 488 logical pixels wide and fits its content up to 400 pixels high at 100% scale, including the file tray. Longer lists scroll.

The clock can show volume, brightness, charging, Caps Lock, input language and simple notifications. GNOME handles critical notifications and those with action buttons.

**Daily** controls session and break lengths, rounds, automatic starts, drink size, water goals and reminders. Pick two widgets from Weather, Next prayer, Focus today, Battery, Countdown, This week, Water, World clock and Moon. This week and Moon are the defaults.

**Location** sets the city, coordinates, time zone and calculation method for Prayer. The card shows the city and time zone. The method appears in Preferences. Reminders and automatic music pausing are optional. Times are estimates. Check them against your local timetable.

## Services and privacy

- **Ask Mirai and Translate** share a Google AI Studio or Vertex AI Express key stored in Secret Service. Select the matching provider under **Services** and save the key. Verification contacts Google. Questions can include up to five prior exchanges, local time and relevant cached exchange rates. Translation sends the source text and language instructions. **New chat** clears the conversation context.
- **Google Calendar** uses the secret iCal address from Google Calendar’s integration settings. Mirai saves it in Secret Service and refreshes the agenda about every 30 minutes. Use the remove buttons under **Services** to delete saved credentials before uninstalling.
- **Artwork** comes from the address supplied by the MPRIS player. When Media is enabled, Mirai can download HTTPS covers directly from the player’s provider. Color analysis runs locally.
- **Lyrics and weather** are off by default. [LRCLIB](https://lrclib.net/) receives the song title, artist and duration. [MET Norway](https://www.met.no/en) receives coordinates rounded to two decimal places for weather ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The default location is Jakarta. **Locate** requests a one-time location through GeoClue.
- **Exchange rates** come from [ExchangeRate-API](https://www.exchangerate-api.com/) or [Frankfurter](https://frankfurter.dev/) and are cached for offline use. The conversion amount stays on the device.
- **Storage** uses GSettings for preferences, tasks, notes, statistics and cached rates. Shelf references, text cards, notifications, OCR results and conversations stay in memory during the extension session. Items already copied to the system clipboard follow the desktop’s clipboard policy. Clipboard history is off by default. Some applications leave sensitive text unmarked.

Mirai is an independent GNOME extension. GNOME handles installation and the GitHub repository hosts updates. See `THIRD_PARTY_NOTICES` in the ZIP for the bundled libraries and their licenses.

## Test coverage and limitations

Testing uses isolated sessions of the real GNOME Shell, including Ubuntu 24.04 in rootless Podman. Pixel comparisons check the area below the panel against the desktop before Mirai is enabled. Google account tests use sample responses. Hardware, location permissions, player support, themes and other extensions can differ on your laptop. On GNOME 46, the GTK file tray can appear in Alt+Tab while open.

See the [developer guide](HANDOFF.md) for builds, test results, visual measurements and removal instructions.
