# TTV AB

![Version](https://img.shields.io/badge/version-59.0.1-purple)
![License](https://img.shields.io/badge/license-MIT--based%20with%20attribution-green)
![Tests](https://github.com/GosuDRM/TTV-AB/actions/workflows/ci.yml/badge.svg)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Firefox](https://img.shields.io/amo/v/ttv-ab-twitch-ad-blocker?label=firefox&color=orange)
![Chrome](https://img.shields.io/badge/chrome-59.0.1-yellow)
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
- ✅ Short message on the blank screen when every source of a stream has ads, with the remaining ad time when Twitch provides it
- ✅ Optional Turbo Mode that pauses new statistics and achievements while preserving existing history and all ad-blocking controls
- ✅ Persistent, live-updating Ad Breaks Blocked and Time Saved totals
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

TTV AB checks Twitch's HLS playlists before playback, blocks recognized client-side ad requests on VODs and pause ads on live streams, and removes the marker that starts Twitch's corner-shrinking ads on live streams.

<p align="center">
  <img src="assets/pipeline.svg" alt="Animated diagram of an ad break: TTV AB checks every Twitch playlist before the player gets it. When it finds ads, it looks for an ad-free source and plays that, with the channel recording or a blank screen until one is ready. The live stream returns after three clean checks." width="860">
</p>

- Checks alternative Twitch sources one at a time, using a fresh clean native playlist or a compatible silent hold while searching
- Plays only verified, playable, ad-free backups, refreshes them during the break, and rotates stalled sources
- Continues each switch between sources, including the return to native, from the point the live stream reached. Only a channel recording can repeat up to 30 seconds, so the screen doesn't stay blank
- Returns to native playback after repeated clean checks for the same stream and break, then restores quality and audio settings
- Keeps recovery tied to the current player across background tabs and Picture-in-Picture, respecting explicit pauses

**Low Quality Fallback** is on by default, allowing a clean 360p bridge sooner while higher-quality sources are checked. Turning it off prioritizes normal-quality sources; prerolls and midrolls may still use a temporary clean low-quality bridge if those sources fail. Other sources may still offer lower qualities.

**Ad Spoofing** sends Twitch progress and completion signals for blocked ads and, outside midrolls, requests the blocked ad's segments in the background. Turning it off stops both and leaves ad blocking active.

The optional **Ad Break Timer** is off by default. Turn it on in the popup to see how long the break has lasted. When Twitch provides enough timing information, the timer also estimates how much ad time is left. Returning to the live stream can take longer. **Checking stream** means the backup is still playing while the extension checks Twitch's stream. If ads return, the label switches back to **Ad break**. **Returning to stream** means the player is switching back. The timer disappears when playback advances steadily or the stream ends.

## 🔔 What's New

### v59.0.0 - 2027-01-01

- **Popup Width** - The main popup grew wider when you opened Allowed Channels or Supporters. It now always keeps the same size.
- **Smoother Side Panels** - Allowed Channels and Supporters now fade in when you open them, as they already faded out. The fade is off if your system is set to reduce motion.
- **Crown Animation** - The crown in the Supporters panel now drops into place, sways gently and shines every few seconds. It stays still if your system is set to reduce motion.
- **Animal Avatars** - The Supporters panel now shows animal faces instead of letters, assigned at random each time you open the popup.
- **Channel Details** - The window has a new look. It shows the channel's image larger, the share of blocked ads as a ring, and on which of the last 7 days the channel streamed.
- **Channel Images** - Allowed Channels now shows the real images of the channel you are watching and the channels on your list, instead of letters.
- **Close Buttons** - The channel details, reset statistics and debug log windows now have the same animated close button as the side panels, and the last two fade out too.
- **Statistics Panel** - Each part now has its own card. The chart shows numbers, weekdays and the average, the top channels get medals and bars that compare them, and a bar shows how close the next achievement is.
- **New Font** - The TTV AB name in the popup and on the debug log page now uses a hand-drawn marker font.

### v58.0.0 - 2027-01-01

- **No Video After a Break** - When the extension reloaded the player after a break and Twitch did not send its list of qualities, the video could stay away for half a minute or longer. After two seconds, the extension now goes on with the list it already had.
- **Frozen Video After a Lost Connection** - Twitch's player can crash when the connection drops for a few seconds. The extension could mistake the stopped video for a pause and never repair it, or it took almost two minutes. The page now refreshes after about 40 seconds.
- **Black Screen When Opening a Stream During Ads** - In Chrome, a stream opened, reloaded or changed during an ad break could stay black for a few seconds longer although its video had already loaded. The video now starts about two seconds sooner.
- **Clearer Logs** - Generate Log now shows when the player is waiting for Twitch's list of qualities.

### v57.0.0 - 2026-12-31

- **Black Screen After a Player Restart** - Right after the extension restarted the player during a break, it looked only for a low-quality stream. If that one had ads, the screen could stay black although an ad-free stream in full quality was available. It now checks every source.
- **Search That Stopped Too Early** - If no ad-free stream was ready at the start of a break, the extension could stop looking for one until the break was over. It now keeps looking, also when a stream ends and comes back during the break.
- **Slow Quality Lists** - If Twitch did not send its list of qualities during a break, the video could stop. The extension now waits two seconds and then goes on without it.
- **Repeated Freezes After a Break** - When the video froze soon after a break, the extension could keep pausing and resuming it without getting it to play. It now tries that once and then reloads the player.
- **Repair of Frozen Video** - One unexpected error could switch off the repair of frozen video until you refreshed the page. It now stays on.
- **Popup Language** - The language you choose is now used even if the browser blocks the popup's own storage.
- **Smaller Extension** - The script that runs on Twitch pages is a quarter smaller, so every page has less to load.
- **Ready Sooner After Installing** - In Chrome, all open Twitch tabs are now set up at the same time. Before, one tab that did not respond held up the others.
- **Clearer Logs** - Generate Log now shows the reason when a search or a repair step fails, and says when it cannot find Twitch's player on a page. It no longer reports a player reload when the video was only paused and resumed.

_See [CHANGELOG.md](CHANGELOG.md) for the complete list of changes._

## 🛠️ Development

Use the `main` branch for Chrome or `firefox` for Firefox. With Node.js 24 and Python 3 installed, `npm ci` installs dependencies and `npm run build` creates `dist/` and the browser packages.

Edit the TypeScript source, never `dist/`:

- `src/modules/`: stream handling, ad blocking, and playback recovery
- `src/scripts/`: background script and page bridge
- `src/popup/`: popup, themes, and translations
- `tests/`: regression tests

Tests read `dist/`, so build before running the checks:

```sh
npm run build && npm test && npm run test:shuffle && npm run typecheck
```

To try a build, [load `dist/` unpacked](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) in Chrome, or [load `dist/manifest.json` as a temporary add-on](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) in Firefox. After each rebuild, reload the extension and refresh the Twitch tab.

There is no automatic formatter or linter, so match the style of the code around your change and leave other lines as they are.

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
