# 2Garmin

**Get your MyWhoosh rides and SmartRow / Strava workouts into Garmin Connect** —
with the fixes Garmin needs to compute Training Effect, VO2max and training load.

2Garmin is a desktop app (macOS, Windows, Linux) with a single dashboard for
both sources. It replaces two earlier tools of mine, **mywhoosh2garmin** and a
fork of the **Strava activities bulk exporter for Garmin Connect**. Their
repositories have been removed; everything they did now lives here.

![Dashboard](docs/dashboard.png)

## Why?

Garmin Connect is where your training load, Training Effect, VO2max and
recovery live — but some of the apps and devices you train with simply can't
get their workouts there:

- <img src="src/renderer/assets/brands/mywhoosh.png" width="18"> **MyWhoosh** has
  no way to send rides to Garmin Connect. Even uploading its FIT files by hand
  isn't enough: they lack the session averages and come from an unknown device,
  so Garmin won't compute Training Effect or VO2max from them.
- <img src="docs/brands/smartrow.png" width="18"> **SmartRow** has no way to
  send rowing sessions to Garmin Connect either — it only syncs to Strava. And
  Strava doesn't send activities on to Garmin: its bulk export imports into
  Garmin as "Other", and the original files have to be exported one at a time.

2Garmin closes both gaps:

| You train with                                                                           | Path to Garmin Connect                                      |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| <img src="src/renderer/assets/brands/mywhoosh.png" width="20"> **MyWhoosh**              | MyWhoosh → **2Garmin** → Garmin Connect (direct)            |
| <img src="docs/brands/smartrow.png" width="20"> **SmartRow**                             | SmartRow → Strava → **2Garmin** → Garmin Connect            |
| <img src="src/renderer/assets/brands/strava.png" width="20"> anything else on **Strava** | Strava → **2Garmin** → Garmin Connect (pick the sport type) |

MyWhoosh rides are fetched straight from your MyWhoosh account. SmartRow has
no export of its own, so let it sync to Strava as usual and 2Garmin picks the
sessions up from there (sport type _Rowing_, the default).

## What it does

| Source                                                                      | What 2Garmin does                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="src/renderer/assets/brands/mywhoosh.png" width="20"> **MyWhoosh** | Downloads your rides, then fixes the FIT file: missing average power / heart rate / cadence are calculated, the fake temperature is stripped, and the device is set to a Garmin Fenix 6S so Garmin computes Training Effect, VO2max, training load and status. |
| <img src="src/renderer/assets/brands/strava.png" width="20"> **Strava**     | Lists your activities of a sport type (e.g. SmartRow rowing sessions), downloads the _original_ uploaded file, converts TCX to FIT with the correct sport (so it doesn't import as "Other"), and uploads in bulk.                                              |

Both sources share one Garmin Connect connection (with two-step verification
support), skip activities that are already on Garmin (matched by start time),
and remember what was uploaded.

## Download

Download the installer for your platform from the **Assets** list of the
[**latest release**](https://github.com/pgee70/2garmin/releases/latest):

| Platform              | File                                      |
| --------------------- | ----------------------------------------- |
| macOS — Apple Silicon | `2Garmin-<version>-mac-arm64.dmg`         |
| macOS — Intel         | `2Garmin-<version>-mac-x64.dmg`           |
| Windows               | `2Garmin-<version>-win-x64.exe`           |
| Linux                 | `2Garmin-<version>-linux-x86_64.AppImage` |

> **Note:** only the macOS Apple Silicon build has been tested on real
> hardware. The macOS Intel (x64), Windows and Linux builds are produced and
> pass the automated tests in CI, but have not been tested by hand — reports
> and fixes are welcome.

### The app is not signed

2Garmin is built without an Apple/Microsoft developer certificate.

- **macOS:** the app is ad-hoc signed. Copy it to Applications, then run once:

  ```bash
  xattr -dr com.apple.quarantine /Applications/2Garmin.app
  ```

  (or right-click the app → **Open** → **Open**).

- **Windows:** on the SmartScreen prompt choose **More info → Run anyway**.
- **Linux:** `chmod +x 2Garmin-*.AppImage` and run it.

## Using 2Garmin

1. **Connect Garmin** (top right). Enter your Garmin email and password, plus
   the 6-digit code Garmin emails you if two-step verification is on. A session
   token is cached for about a year.
2. **MyWhoosh** tab → _Connect MyWhoosh_ → _Refresh_ lists your rides
   (choose the period). Click **Upload** on a ride, or **Upload all new**.
3. **Strava** tab → _Connect Strava_ opens the real Strava login page in a
   window; log in as usual. Choose the **sport type**, click **Fetch new**, then
   upload. _Full rescan_ re-reads your whole Strava history.
4. Statuses: _Not synced_, _Uploaded_, _On Garmin_ (already there — skipped),
   _Failed_ (hover for the reason; retry), _Export failed_ (the Strava original
   can't be converted, e.g. GPX). **Reset** forgets the state of an activity so
   it can be uploaded again.

The **log** (☰ icon) shows exactly what happens. **Settings** holds your
credentials (optional — you are asked when needed), athlete profile and the
values used for converted files.

### Coming from the old apps?

mywhoosh2garmin and the Strava Garmin Exporter are discontinued and their
repositories removed — 2Garmin replaces both. If you used either,
_Settings → Import from previous apps_ brings over sessions, Garmin tokens
and upload history from `~/.mywhoosh2garmin` and the Strava Garmin Exporter
app, so nothing is uploaded twice. If you ran the Strava exporter from source,
use _Choose a Strava exporter data folder…_ and pick its `data/` folder
(existing converted FIT files are reused).

## Settings & secrets

All settings live in the app (_Settings_) and are stored in its data folder
(_Settings → Open data folder_): macOS `~/Library/Application Support/2Garmin`,
Windows `%APPDATA%\2Garmin`, Linux `~/.config/2Garmin`. When running from
source the data folder is `data/` in the repository, which is git-ignored.

Passwords are optional: if you save them they are encrypted with the OS
keychain (Electron `safeStorage`); otherwise the app asks when one is needed.
Garmin, MyWhoosh and Strava session tokens are stored in the data folder with
owner-only permissions. Nothing is sent anywhere except to Garmin, MyWhoosh
and Strava themselves.

## How it works

```
 MyWhoosh API ──► FIT ──► fix averages · strip temperature · Garmin device ─┐
                                                                             ├─► dedupe by start time ─► Garmin Connect upload
 Strava website ─► original (TCX/FIT, gz) ─► TCX→FIT with sport type ───────┘
```

- **Garmin:** SSO login (CSRF → credentials → optional MFA → ticket), OAuth1
  token (~1 year) exchanged for short-lived OAuth2 tokens, refreshed
  automatically; uploads via `upload-service`; duplicates detected both before
  upload (activity list, ±2 s) and from Garmin's 409 response.
- **MyWhoosh:** the mobile login API; activities and pre-signed FIT downloads.
  Expired sessions trigger a re-login.
- **Strava:** the public API cannot export original files, so — like the
  original exporter — 2Garmin uses the website with your session cookie. Files
  are fetched directly, falling back to a hidden browser window if Strava
  refuses. Requests are spaced out with random delays; Strava may still rate
  limit (HTTP 429) very large exports — wait and retry.
- **FIT:** a small lossless FIT codec (`src/core/fit/codec.ts`) re-encodes
  MyWhoosh files without touching anything it doesn't understand (developer
  fields, compressed timestamps, unknown messages). The TCX converter produces
  byte-identical output to the original Strava exporter.

## Development

Requirements: Node.js 22+.

```bash
npm install
npm start               # build and launch (data in ./data)
```

| Command                           |                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `npm start` / `npm run dev`       | build (dev: with sourcemaps) and run the app                                                                  |
| `npm test`                        | unit tests (Vitest)                                                                                           |
| `npm run test:coverage`           | unit tests with coverage report in `coverage/`                                                                |
| `npm run test:e2e`                | builds, then drives the real Electron app with Playwright against a local mock of MyWhoosh, Strava and Garmin |
| `npm run check`                   | typecheck + lint + format check + unit tests                                                                  |
| `npm run dist:mac`                | unsigned macOS DMG/ZIP for Apple Silicon and Intel in `release/`                                              |
| `npm run dist:win` / `dist:linux` | Windows NSIS / Linux AppImage                                                                                 |
| `npm run icons`                   | regenerate icons from `build/icon.svg`                                                                        |

Layout:

```
src/core/      platform-independent logic (FIT, Garmin, MyWhoosh, Strava, sync, settings)
src/main/      Electron main process (window, IPC, Strava browser windows)
src/preload/   context-isolated bridge (whitelisted IPC)
src/renderer/  dashboard UI (TypeScript + HTML/CSS, no framework)
test/unit/     Vitest suites; test/mock-server/ emulates all three services
test/e2e/      Playwright tests of the packaged-in-dev Electron app
```

Dev-only environment variables: `TWOGARMIN_DATA_DIR` (data folder),
`TWOGARMIN_ENDPOINTS` (JSON endpoint overrides, used by the tests; ignored by
packaged builds), `TWOGARMIN_STRAVA_DOWNLOAD=browser` (always
download Strava files through a browser window).

### Releasing

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit and end-to-end
tests on macOS, Windows and Linux, and builds installers as artifacts.
Pushing a version tag (`v1.2.3`) runs `.github/workflows/release.yml`, which
builds the installers and publishes them as a GitHub Release.

**Tagging a release.** After every commit on `main` made from a terminal, a
git hook (`.githooks/post-commit`, enabled by `npm install`) asks:

```
Tag this commit as a release (starts the release build)? [y/N] y
Current version: 0.1.0  (semantic versioning: MAJOR.MINOR.PATCH)
  patch  0.1.1      bug fixes only
  minor  0.2.0      new features, backwards compatible
  major  1.0.0      breaking changes
Release version — Enter for 0.1.1, patch/minor/major, or a version:
Bump package.json to 0.1.1, commit and tag v0.1.1? [Y/n]
Push main and v0.1.1 to origin now to start the release build? [Y/n]
```

Press Enter to skip (the default), or answer `y` and accept the next patch
version, pick `minor`/`major`, or type any larger version (e.g. `1.0.0-rc.1`).
Versions must be valid [semver](https://semver.org) and greater than the
current one; one that skips versions (0.1.0 → 0.5.0) asks for confirmation.
It then bumps `package.json`, commits `Release x.y.z`, tags `vx.y.z` and
optionally pushes. The hook stays quiet for commits without a terminal (IDE
commits, scripts, CI), on other branches and during rebases — run
**`npm run release`** to do the same by hand.

## License

[GPL-3.0-or-later](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
for the projects 2Garmin is built from. Not affiliated with Garmin, MyWhoosh or
Strava.
