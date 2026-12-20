# TTV AB

![Version](https://img.shields.io/badge/version-46.0.0-purple)
![License](https://img.shields.io/badge/license-MIT--based%20with%20attribution-green)
![Tests](https://github.com/GosuDRM/TTV-AB/actions/workflows/ci.yml/badge.svg)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Firefox](https://img.shields.io/amo/v/ttv-ab-twitch-ad-blocker?label=firefox&color=orange)
![Chrome](https://img.shields.io/badge/chrome-46.0.0-yellow)
[![GitHub](https://img.shields.io/badge/GitHub-TTV--AB-black?logo=github)](https://github.com/GosuDRM/TTV-AB)

A lightweight browser extension that blocks Twitch ads on live streams and VODs while keeping playback stable.

## 📥 Install

> **⚠️ Supported browsers: Firefox 142 or newer and Chromium-based desktop browsers built on Chromium 111 or newer only.** TTV AB can't run on WebKit-based browsers like Orion, or on anything on iOS/iPadOS (every iOS browser is WebKit under the hood). The ad-blocker can't load there and the player goes to a black screen, so please use Firefox or a Chromium-based browser on a computer.

| Store | Link | Status |
|-------|------|--------|
| Firefox Add-ons | [TTV AB - Lightweight Twitch.tv Ad Blocker](https://addons.mozilla.org/en-GB/firefox/addon/ttv-ab-twitch-ad-blocker/) | Stable |
| Chrome Web Store | [TTV AB - Lightweight, powerful ad blocker](https://chromewebstore.google.com/detail/ttv-ab-lightweight-powerf/mlifbfmeoafhcccmppaolojdglcbkdkg) | Stable |

<p align="center">
  <img src="assets/popup2.png" alt="Retro Theme" width="300">
  <img src="assets/popup3.png" alt="Channel Stats Card" width="300">
</p>

## ✨ Features

- ✅ Blocks preroll and midroll ads on live streams and Twitch VODs
- ✅ Keeps a clean backup stream playing during ad breaks to reduce black screens, purple screens, and stalls
- ✅ Returns to native video quality and audio after recovery, including enhanced HEVC and AV1 qualities when available
- ✅ Keeps recovery working in background tabs and Picture-in-Picture
- ✅ Removes stale Twitch ad overlays after playback returns
- ✅ Stops Twitch ads that shrink the stream into a corner, so the stream stays full size
- ✅ Hides Twitch's promotion banners along the bottom of the page while ad blocking is on
- ✅ Channel whitelist (Allowed Channels) that lets Twitch ads play on the channels you choose, to support their streamers
- ✅ Independent, live-updating controls for Ad Blocking, Ad Spoofing, and Low Quality Fallback
- ✅ Optional Ad Spoofing to reduce anti-adblock detection
- ✅ Optional Low Quality Fallback for faster recovery; disabling it prioritizes normal-quality sources, with a temporary clean low-quality bridge available during prerolls and midrolls
- ✅ Optional Ad Break Timer in the stream's top-right corner, disabled by default
- ✅ Optional Turbo Mode that pauses new statistics and achievements while preserving existing history and all ad-blocking controls
- ✅ Persistent, live-updating Ads Blocked and Time Saved totals
- ✅ Statistics dashboard with a 7-day chart, detailed per-channel history, JSON export, reset, and **12 Achievement Badges**
- ✅ Language selector, with 12 languages supported (EN, ES, FR, DE, PT, IT, JA, KO, ZH-CN, ZH-TW, RU, UK)
- ✅ Built-in Generate Log tool that creates a local, privacy-filtered diagnostic file for bug reports
- ✅ Update available notice in the popup when your browser's add-on store has a newer version
- ✅ Accessible Manifest V3 popup with Retro and Neon themes
- ✅ Supports Firefox and Chromium-based desktop browsers

## 🚀 Usage

1. Install the extension from your browser's add-on store
2. Navigate to [twitch.tv](https://twitch.tv) and open any live stream or VOD
3. Ads are blocked automatically, no configuration needed
4. Click the extension icon to view stats or toggle Ad Blocking, Ad Spoofing, Low Quality Fallback, and Ad Break Timer
5. Open **Allowed Channels** in the popup to whitelist channels you want to support
6. Change language via the dropdown in the popup footer

## ⚙️ How It Works

TTV AB checks Twitch's HLS playlists before playback, blocks recognized client-side ad requests on VODs, and removes the marker that starts Twitch's corner-shrinking ads on live streams.

<p align="center">
  <img src="assets/pipeline.svg" alt="Animated ad-blocking pipeline: the Twitch player worker passes clean playlists through unchanged, rejects ad-marked media, keeps a verified clean backup live, and restores native playback only after repeated clean checks." width="860">
</p>

- Checks alternative Twitch sources one at a time, using a fresh clean native playlist or a compatible silent hold while searching
- Plays only verified, playable, ad-free backups, refreshes them during the break, and rotates stalled sources
- Continues each switch between sources, including the return to native, from the point the live stream reached, so playback does not jump back
- Returns to native playback after repeated clean checks for the same stream and break, then restores quality and audio settings
- Keeps recovery tied to the current player across background tabs and Picture-in-Picture, respecting explicit pauses

**Low Quality Fallback** is on by default, allowing a clean 360p bridge sooner while higher-quality sources are checked. Turning it off prioritizes normal-quality sources; prerolls and midrolls may still use a temporary clean low-quality bridge if those sources fail. Other sources may still offer lower qualities.

**Ad Spoofing** sends Twitch progress and completion signals for blocked ads and, outside midrolls, requests the blocked ad's segments in the background. Turning it off stops both and leaves ad blocking active.

The optional **Ad Break Timer** is off by default. Turn it on in the popup to see how long the break has lasted. **Checking stream** means the backup is still playing while the extension checks Twitch's stream. If ads return, the label switches back to **Ad break**. **Returning to stream** means the player is switching back. The timer disappears when playback advances steadily or the stream ends.

## 🔔 What's New

### v45.0.1 - 2026-12-20

- **Backup Playback** - At the start of a break, the player can retry a clean backup without waiting for another copy of a playlist it just received.
- **1440p Playback** - When a midroll starts on a high-resolution stream, the player can wait up to half a second for a matching backup instead of immediately failing the first request.
- **HEVC Playback** - When returning to the stream, the player uses download times and playlist timestamps to avoid skipping a segment that shares a number with video it already fetched.
- **Quality During Ads** - After an HD backup starts carrying ads, the player can stay on a working 360p stream a little longer near the end of the break to avoid repeated quality changes.
- **Ad Counts and Time Saved** - If Twitch shifts the start of a short ad within the same slot, overlapping listings now count once, even across a player restart.
- **Generate Log** - Break summaries show how often measured ads reused an ID, making differences between ad counts and completion reports easier to investigate.

### v45.0.0 - 2026-12-20

- **Ad Filtering** - When a playlist has incomplete ad details, the extension now holds back video that could still belong to the break. It also rejects ad segments that reappear as live video, a preloaded segment, or the start of a new video track.
- **Returning to the Stream** - Playback can resume after a complete ad break even when Twitch identifies the ads by ID alone.
- **Backup Playback** - If a playlist refresh fails or times out as a break starts, the player can still switch to a clean backup within the original wait time.
- **Playback After Ads** - Dropped frames no longer count as progress when checking whether playback has recovered. The check starts over when the player switches video sources.
- **Ad Counts and Time Saved** - Replacing the playback worker during a break no longer counts the same ad twice when its listed start time shifts slightly or disappears.
- **Display Ads** - If Twitch moves the stream into a hidden ad slot or reuses an ad video for playback, the stream can stay visible and audible while separate ads remain hidden and muted.
- **Returning to the Stream** - An earlier group of ads can no longer make the current group look finished, even if Twitch changes how it numbers the ads.
- **Backup Playback** - The player skips backups with blocked or missing video initialization files. Recording backups also reject repeated segments and conflicting durations.
- **Player Audio** - Recovery keeps your mute and volume changes when Twitch replaces the player, without carrying over an automatic mute from ad blocking.
- **Ad Counts and Time Saved** - Reconnecting now saves large batches of ad durations without dropping earlier entries. Resetting statistics or turning off Turbo no longer adds back ads from before the change.
- **VOD Statistics** - Switching quickly between videos gives each one time to identify its channel for blocked ad counts.
- **Allowed Channels** - Delayed updates no longer undo a newer selection in the popup or bring back the reload prompt after a successful reload.
- **Generate Log** - If a player stops responding, the saved log must match the current channel or video before it can be used.
- **Ad Break Timer** - The timer hides when the player is fully clipped by a surrounding panel.
- **Navigation** - Returning to a cached Twitch page preserves navigation changes made by other scripts.
- **Firefox Updates** - The popup checks the minimum Firefox version correctly on Nightly, Beta and ESR.

### v44.1.0 - 2026-12-20

- **Playback After Ads** - On some AVC streams, the player can request the next video segment one playlist update sooner. This helps prevent a short freeze when switching back from the backup.
- **Ad Break Timer** - “Returning to stream” now stays visible until playback advances steadily, including after a player rebuild. A few buffered frames from the backup no longer hide the timer too soon.
- **Player Rebuilds** - Duplicate requests to rebuild the player after an ad break no longer interrupt playback a second time. Generate Log now tracks when video starts moving again after the rebuild.
- **Ad Counts and Time Saved** - The extension now recognizes repeat listings of the same ad within a break when its start time disappears or shifts slightly. This helps prevent counting the ad and its duration twice.
- **Recovery Logs** - Generate Log no longer reports that ads are still present just because Twitch’s playlist is slow to update.
- **Playback Diagnostics** - When the browser provides download timings, Generate Log shows how long the first new video segment took to load after the switch back to Twitch’s stream.
- **Quality Switches** - If playback stalls during a quality switch, Generate Log can show both resolutions and how much video was buffered just before the stall.

_See [CHANGELOG.md](CHANGELOG.md) for the complete list of changes._

## 🛠️ Development

Use the `main` branch for Chrome or `firefox` for Firefox. With Node.js 22 and Python 3 installed, `npm ci` installs dependencies and `npm run build` creates `dist/` and the browser packages.

Edit the TypeScript source, never `dist/`:

- `src/modules/`: stream handling, ad blocking, and playback recovery
- `src/scripts/`: background script and page bridge
- `src/popup/`: popup, themes, and translations
- `tests/`: regression tests

Tests read `dist/`, so build before running the checks:

```sh
npm run build && npm test && npm run test:shuffle && npm run lint && npm run typecheck
```

To try a build, [load `dist/` unpacked](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) in Chrome, or [load `dist/manifest.json` as a temporary add-on](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) in Firefox. After each rebuild, reload the extension and refresh the Twitch tab.

Keep pull requests focused, add a regression test for each bug fix, check playback changes on Twitch, and list what you tested and what you could not.

<details>
<summary>Build and release notes</summary>

- **Firefox popup files:** The `firefox` branch tracks compiled `src/popup/popup.js` and `translations.js`. If the build reports them out of sync, copy both from `dist/src/popup/` and rebuild.
- **Packages:** The manifest decides which archives the build creates. Packaging errors stop the build.
- **Releases:** Annotated release tags include `Firefox-Commit: <full SHA>`, and the release workflow builds Firefox from that commit.

</details>

## 💬 Support

- Found a bug? [Open an issue](https://github.com/GosuDRM/TTV-AB/issues)
- For playback repeats or gaps, use **Generate Log** in the affected tab after the issue occurs. `[Continuity]` entries record accepted transitions, rejected windows, and timestamp gaps or overlaps, with numbered sources instead of signed URLs. Repeated matching events are summarized at most once every five seconds. These playlist timestamps do not prove what was played or whether audio stayed in sync; include when you noticed the issue.
- Want to contribute? Pull requests are welcome
- If TTV AB saves you from ads, consider supporting development:

[![Donate](https://img.shields.io/badge/Donate-Ko--fi-FF5E5B.svg)](https://ko-fi.com/gosudrm)

## 🔒 Privacy

TTV AB doesn't send your data to the developer or to any analytics service. It connects only to Twitch, and to your browser's add-on store when the popup checks for updates. All counters and settings stay in your browser's local storage. See [PRIVACY.md](PRIVACY.md) for the full privacy policy.

## 📄 License

This project uses an MIT-based license with a repository attribution requirement. See [LICENSE](LICENSE) for details.
