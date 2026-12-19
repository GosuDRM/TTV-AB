# TTV AB

![Version](https://img.shields.io/badge/version-44.0.8-purple)
![License](https://img.shields.io/badge/license-MIT--based%20with%20attribution-green)
![Tests](https://github.com/GosuDRM/TTV-AB/actions/workflows/ci.yml/badge.svg)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Firefox](https://img.shields.io/amo/v/ttv-ab-twitch-ad-blocker?label=firefox&color=orange)
![Chrome](https://img.shields.io/badge/chrome-44.0.8-yellow)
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

The optional **Ad Break Timer** is off by default. Turn it on in the popup to see how long it has been since the break started. When Twitch provides an end time for the last ad, the label changes to **Returning to stream** at that time. The timer keeps counting until Twitch's own stream returns and hides if the stream ends.

## 🔔 What's New

### v44.0.7 - 2026-12-19

- **Ad Break Timer on Offline Channels** - The timer now disappears if the stream ends during an ad break.
- **Ad Spoofing Reports** - Overlapping requests for the same ad in one tab no longer send duplicate reports. Retries stop when the break ends.
- **Ad Spoofing Downloads** - Turning Ad Spoofing off immediately cancels its background download. While enabled, it skips unconfirmed segments and preload hints.
- **Ad Spoofing Log Privacy** - Ad report logs omit error text and playlist details that could contain private tokens.
- **Returning to the Stream** - When Twitch's elapsed times line up across a switch back from a backup, the player can request the next segment without waiting for another playlist update.
- **Playback After a Gap** - If Twitch pauses at a short gap after ads, playback can resume as soon as the player skips the gap. The extension checks for fresh video frames before deciding to reload.
- **Streams Ending During Ads** - When Twitch marks the stream as finished, the extension stops looking for backups and trying to restart playback.
- **Ad Break Timer After Ads** - When the last ad reaches the end time Twitch provides, the timer switches from “Ad break” to “Returning to stream” and keeps counting until the original stream returns.
- **Playback Diagnostics** - Generate Log shows whether each video segment around a stream switch finished loading, was cancelled or was still loading. This helps explain the short gaps some ad breaks start with.
- **Ad Spoofing Diagnostics** - Generate Log marks an ad report as accepted only when the reply includes a successful result for every event. Incomplete replies appear as unconfirmed, and late replies no longer change the results for another report.

### v44.0.6 - 2026-12-18

- **Switching to a Backup** - If the first ad-free playlist is behind the stream, the player can check again after half a second to catch the next segment sooner.
- **Keeping 360p Playing** - When a 360p backup repeats the same last segment for two seconds, the player checks more often until fresh video arrives.
- **Returning to HD** - Signed-in viewers can get an earlier HD check during a midroll if the first HD option starts showing ads before it plays.
- **Skipping Buffer Gaps** - Playback recovery checks that the destination is still buffered and steps aside if Twitch has already started seeking or changed the video source.
- **Returning to the Original Stream** - Repeated copies of the same clean playlist no longer cost an extra check when the original stream resumes advancing.
- **Playback Diagnostics** - Generate Log keeps recording quality switches during long sessions. It shows when video reaches the requested resolution, when another switch comes first, and what was buffered during the longest later stall.

### v44.0.5 - 2026-12-18

- **Returning to HD During Ads** - While 360p is playing, an HD source that showed ads can be checked again as soon as its wait ends. Time spent checking other sources no longer adds a second wait.
- **Switching to a Backup** - When an ad-free backup is just behind the stream, the player checks again sooner for fresh video without replaying earlier segments.
- **Returning to the Original Stream** - After a complete ad break, the first follow-up check can confirm progress against the last clean segment on the same stream. This can save one playlist update before playback returns.
- **Playback Timing in Generate Log** - Logs now separate segment requests, retries and HTTP response times from observed video progress after each switch. They also show the exact age of a cached playlist in milliseconds.
- **Clearer Playback Warnings** - Logs distinguish a return to a previously idle quality from a gap in the stream and group repeated copies of the same animation into one entry.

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
