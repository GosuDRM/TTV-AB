# TTV AB

![Version](https://img.shields.io/badge/version-32.0.0-purple)
![License](https://img.shields.io/badge/license-MIT--based%20with%20attribution-green)
![Tests](https://github.com/GosuDRM/TTV-AB/actions/workflows/ci.yml/badge.svg)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Firefox](https://img.shields.io/amo/v/ttv-ab-twitch-ad-blocker?label=firefox&color=orange)
![Chrome](https://img.shields.io/badge/chrome-32.0.0-yellow)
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

The optional **Ad Break Timer** is off by default and can be switched on in the popup. It tracks the current break until it ends; it does not predict when your selected quality will return.

## 🔔 What's New

### v32.0.0 - 2026-12-06

- **Black Screen Checks in Debug Logs** - After an ad break with a black screen, log how often the replacement streams with ads were checked again, how many checks found them ad-free, and which stream then played.
- **Back to Video Sooner When Every Stream Has Ads** - When Twitch puts ads on every replacement stream during an ad break, the streams it already sent are checked again while the screen is black, and playback switches back to one as soon as its ad is over, instead of only waiting for new streams. This works with Low Quality Fallback on or off and asks Twitch for no extra streams.
- **Tests Closer to Real Twitch Playlists** - The tests for skipping a finished ad that Twitch still lists now use the header lines Twitch really sends and check that Twitch's own stream tags are kept, and a test helper no longer offers an option that never worked.
- **Picture-by-Picture Ads Kept Separate** - When Twitch's small picture-by-picture player shows ads, they no longer start or lengthen the ad break on the main stream, count as blocked ads, add to Time Saved, or get ad reports. The small player waits while its stream has ads, and the main stream returns to Twitch's stream on time.
- **Ad Spoofing Off From the Start** - With Ad Spoofing turned off, nothing is sent to Twitch while a page is still loading your settings.
- **Lost Ad Reports Sent Again** - With Ad Spoofing on, a report that never reached Twitch or hit a Twitch server error is sent once more. Reports Twitch rejects are not repeated.
- **Stalled Ad Downloads No Longer Block the Next** - With Ad Spoofing on, an ad download that stalls for 10 seconds is dropped so the next one can start.
- **Clearer Ad Report Logs** - Debug logs for ad reports now say whether the black screen, a replacement stream or Twitch's stream was playing.

### v31.0.1 - 2026-12-05

- **More Full-Quality Streams During Ad Breaks** - When Twitch puts ads on the usual full-quality replacement stream, try the streams Twitch uses for its channel page player and the creator dashboard next, so more ad breaks stay in full quality instead of dropping to the 360p fallback or a black screen. Thanks [@ersefx](https://github.com/ersefx) ([#119](https://github.com/GosuDRM/TTV-AB/pull/119)).
- **Clearer Setting Explanations** - The info pop-ups for Ad Spoofing, Low Quality Fallback, Ad Break Timer and Turbo Mode are shorter and easier to understand, in all 12 languages.
- **Allowed Channels Status Matches the Stream** - After you add or remove a channel, the popup keeps saying the tab needs a reload until it does, even after you close and reopen it, instead of showing the new setting as already active.

### v31.0.0 - 2026-12-05

- **Android App Stream During Ad Breaks When Signed In** - When Twitch puts ads on the usual replacement streams during an ad break and you are signed in to Twitch, try the full-quality stream Twitch sends its Android app and switch to it when it is ad-free, instead of staying on the 360p fallback or a black screen.
- **Picture-by-Picture Stream Instead of a Black Screen When Signed In** - When you are signed in to Twitch and Twitch puts ads on every replacement stream, including the 360p fallback, try the stream Twitch plays in its small picture-by-picture player beside ads and show it at 360p instead of a black screen. It follows the Low Quality Fallback setting and switches to full quality as soon as a full-quality stream is ad-free. Thanks [@ersefx](https://github.com/ersefx) for finding it.
- **Picture-by-Picture Stream in Debug Logs** - After each ad break, log whether the stream Twitch plays in its small picture-by-picture player beside ads stayed ad-free, and at what quality. This shows whether that stream could replace the black screen when Twitch puts ads on every ad-free replacement stream.
- **Ad Break Timer While Scrolling** - The Ad Break Timer stays on the stream instead of covering Twitch's top bar when you scroll down a channel page, and follows the stream right away when you scroll or resize the window.
- **Building on Windows** - `npm run build` works on Windows again instead of failing while it prepares the playback worker. Thanks [@ersefx](https://github.com/ersefx) ([#117](https://github.com/GosuDRM/TTV-AB/pull/117)).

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
