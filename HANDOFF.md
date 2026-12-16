# Mirai developer guide

See the [user guide](README.md) for installing a release, keyboard shortcuts and privacy. The [design specification](SPEC.md) defines how the native clock, navigation and drawer fit together.

## Build from source

The reference build uses Node.js 22, npm 10, GNOME Shell, GJS, GLib and `gnome-extensions`. Use the versions locked in `package-lock.json`. If a previous extension ID links to this checkout’s `dist/`, read [Upgrade a linked checkout](#upgrade-a-linked-checkout) before building.

```sh
npm ci --ignore-scripts
npm run typecheck
./scripts/test.sh
./scripts/build.sh
./scripts/verify.sh --static
```

With a populated npm cache, use `npm ci --offline --ignore-scripts`. The build bundles TypeScript with esbuild, validates the schema and includes the Adhan and ical.js license texts in `THIRD_PARTY_NOTICES`. It creates `dist/` and `mirai@local.shell-extension.zip`. Static checks install the ZIP in an empty profile, compare its contents with the build and exercise settings import.

## Install from a checkout

```sh
./scripts/install.sh
```

The installer links `~/.local/share/gnome-shell/extensions/mirai@local` to this checkout’s `dist/`. Keep the checkout in place. The script refuses to overwrite an unrelated installation. Sign out of GNOME and sign back in after first installation or JavaScript changes. GNOME Shell caches modules during a session.

```sh
gnome-extensions enable mirai@local
gnome-extensions info mirai@local
gnome-extensions prefs mirai@local
```

### Upgrade a linked checkout

The extension ID is now `mirai@local`. An earlier ID uses a separate settings path. Keep the two installations in separate directories until migration is complete.

1. Find the previous ID with `gnome-extensions list --user`. Disable that ID to avoid competing clock integrations.
2. Keep the previous checkout intact. Build Mirai from a fresh checkout. If you reuse the same directory, first copy the old `dist/` to a private backup and point the old extension symlink to that backup. The importer needs its metadata and compiled schema.
3. Run `./scripts/install.sh` in the new checkout. Run `gjs -m scripts/migrate.js PREVIOUS_ID` with the actual previous ID. The importer reads installed schemas directly and never loads extension code. It copies compatible user-set values if the destination has no user value. It skips preview state, obsolete navigation choices and the credential refresh counter. Secret Service already uses the Mirai schema.
4. Sign out, sign back in and enable `mirai@local`. Verify tasks, notes and preferences before removing the old installation. The importer leaves the previous settings untouched.

### Remove Mirai

- For a linked checkout, use `./scripts/uninstall.sh`. It only removes its own link.
- For a ZIP installation, use `gnome-extensions uninstall mirai@local`.
- Preferences, notes and tasks remain in GSettings. Remove saved credentials under **Services** before uninstalling if you want to delete them.

## Verify on Fedora

Install Python 3, PyGObject, Pillow, Tesseract with English data and a Secret Service provider such as oo7 or GNOME Keyring.

```sh
./scripts/verify.sh
./scripts/nested.sh --hidpi
```

The full script builds and checks the package, installs the local link, tests a disposable keyring and starts an isolated GNOME Shell. The nested session has its own home, runtime directory, GSettings keyfile and D-Bus session. The main desktop stays running. Use `./scripts/nested.sh` to repeat just the runtime checks after building.

| Output | Contents |
| --- | --- |
| `.verification/panel.png` | Native 24-hour and 12-hour clocks, weekday, seconds and open player |
| `.verification/navigation.png` | The resting icon row followed by each expanded name |
| `.verification/views.png` | Compact indicators and open views |
| `.verification/activities.png` | All five tabs and Prayer expanded inside Hub |
| `.verification/details.png` | Today, Month, Translate, files, the task editor and weather |
| `.verification/tints.png` | Warm and cool artwork and the shared tint while music plays |
| `.verification/session/` | Stage captures, Shell logs, dimensions in `drawers.json` and frame timings in `timings.json` |
| `.verification/session-bus.log` | Session output and D-Bus service messages |
| `.verification/session-hidpi/` | 2880 × 1800 at 200% scale and 125% text |

## Verify on Ubuntu

Run each command separately on a host with rootless Podman and network access. The script installs stock packages in a disposable Ubuntu container, copies the test build without mounting your home directory and runs GNOME as an unprivileged user. It copies results to `.verification/ubuntu-<version>/`, using the suffix `-x11` for Xorg. The test container is removed on exit.

```sh
MIRAI_TEST_LOCALE=C.UTF-8 ./scripts/ubuntu.sh 24.04
./scripts/ubuntu.sh 24.04 --x11
./scripts/ubuntu.sh 26.04
```

Ubuntu 24.04 runs in Ubuntu mode with Yaru and Ubuntu Sans. The first command captures the English gallery. The default Indonesian locale also exercises localized clock and calendar formats. The locale override is confined to the test session. Xorg runs under Xvfb.

The temporary PulseAudio output has its own socket. Tests change the slider, verify server volume, then mute and restore sound from the server and check both the slider and the top bar. Tesseract reads Indonesian and mixed English–Indonesian samples.

On some hosts, Ubuntu 26.04’s Glycin image loader cannot create a second sandbox inside rootless Podman. Blank baseline PNGs before enabling Mirai indicate this environment issue. Use an Ubuntu 26.04 virtual machine with the same packages. To test the same archive, copy `dist/`, `scripts/`, `tests/`, `.verification/services.js` and the ZIP into one directory in the guest. As an unprivileged user, run `./scripts/verify-zip.sh`, `./scripts/services.sh` and `./scripts/nested.sh` there.

## Test matrix for 2.2.0

| Environment | Coverage |
| --- | --- |
| Fedora 45 · GNOME 51.2 · GJS 1.90.2 | Isolated Wayland, HiDPI, ZIP installation and oo7 |
| Ubuntu 24.04 LTS · GNOME 46.0 · GJS 1.80.2 | Isolated Wayland and Xorg, Yaru, ZIP installation and GNOME Keyring |
| Ubuntu 26.04 LTS · GNOME 50.1 · GJS 1.88.0 | Wayland in a KVM guest, ZIP installation and GNOME Keyring |

All 30 logic tests run in Asia/Jakarta, Asia/Makassar, UTC and America/New_York. Each full session checks 59 distinct views plus a separate frame of the reopened file tray. Closed states are compared with the original 45-pixel band below the top bar. HiDPI uses a 90-physical-pixel band. Checks include the native calendar, neighboring indicators, fullscreen recovery, two MPRIS players, preferences, tasks, reminders, clipboard history, OCR and transfers between windows.

No personal accounts are needed. Gemini, translations, private calendar events and weather use sample responses. Battery and brightness tests use simulated data and native OSD routes. Hardware behavior and interaction with other extensions can differ on a physical desktop. Minimal test environments may report unavailable desktop services such as GDM, RealtimeKit and the Xvfb color profile.

## Visual review

Review the [compact navigation](docs/navigation.png), [five tabs and Prayer](docs/activities.png), [detail views](docs/details.png) and [Ubuntu Yaru gallery](docs/ubuntu-activities.png). All captures use sample data. The table shows logical pixels below the top bar at 100% scale. Shelf includes the GTK tray.

| View | Fedora 45 | Ubuntu 24.04 Wayland |
| --- | ---: | ---: |
| Media with lyrics | 313 | 344 |
| Hub | 359 | 361 |
| Hub with Prayer expanded | 363 | 365 |
| Today | 368 | 373 |
| Calendar week / month | 294 / 370 | 297 / 377 |
| Shelf empty / with OCR | 279 / 360 | 278 / 359 |
| Mirai AI Ask / Translate | 303 / 237 | 306 / 243 |

**Navigation.** Earlier builds kept every label visible. The first compact pass gave the icons uneven spacing and let the longest names reach the edge of their highlights. The current row spaces the icons evenly and reserves a fixed hit target for each full name. The pointer test checks all five names, neighboring icons, utility buttons, the selected view and the viewport. It also checks rapid movement, pointer exit, keyboard focus, reduced motion and closing during an animation.

**Surface and contrast.** All tabs share frosted charcoal and a neutral note card. Two MPRIS fixtures supply warm and cool covers. Yaru previously dimmed the Ask hint. The probe checks the actual foreground color. Secondary text `#bac2d0` exceeds 4.5:1 on the simulated brightest supported tint with a 9% white card over a white desktop.

**Alignment.** Dates, titles and event rows in Today share a left edge. Month cells align with the weekday columns. Prayer shows one city and its time zone. The calculation method stays in Preferences.

**Height and file tray.** Focus and Water share a row. Expanding Prayer adds four logical pixels in both reference captures. Calendar shows only the weeks that touch the selected month. Long text and six-week months scroll below the navigation. The tray fits two file cards. Checks verify that the GTK backdrop stays behind the text, the initial drop target is visible, and the first file renders again after reopening. The receiving client must confirm the exact selected file addresses.

Ubuntu’s virtual audio output adds a volume slider. The isolated Fedora session has no audio output. Measurements can change with fonts, settings, content and available devices.

## Local previews

Run one command at a time from the project directory. Previews change the GSettings debug state. Finish with `live` to restore normal behavior.

```sh
./scripts/debug-state.sh idle
./scripts/debug-state.sh media
./scripts/debug-state.sh expanded
./scripts/debug-state.sh volume
./scripts/debug-state.sh brightness
./scripts/debug-state.sh battery
./scripts/debug-state.sh notification
./scripts/debug-state.sh shelf
./scripts/debug-state.sh live
```

## Compatibility and release checklist

- GNOME 46 uses `St.BoxLayout.vertical`. Later versions use `orientation`. Inspect the local Shell implementation when adding support for a version.
- GNOME 50 and 51 on Wayland use `Meta.WaylandClient.new_subprocess`. GNOME 46 matches the GTK window by process ID and ignores X11 drag icons. On GNOME 46, the file tray can appear in Alt+Tab while open.
- OSD and banner handling depend on private Shell APIs. Retest native routes, critical notifications, override restoration and signal cleanup for each new Shell version.
- Keep documentation, release notes and gallery examples in English. Respect the user’s desktop locale and translation choices. Keep credentials, private calendars and personal desktop captures out of Git and release artifacts.
- Check that the release target is private. Attach `mirai@local.shell-extension.zip`, `migrate.js` and `SHA256SUMS`. Verify the downloaded files against the same tested build. Keep all third-party notices in the archive.
