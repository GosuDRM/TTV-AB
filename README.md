# TTV AB

![Version](https://img.shields.io/badge/version-52.0.0-purple)
![License](https://img.shields.io/badge/license-MIT--based%20with%20attribution-green)
![Tests](https://github.com/GosuDRM/TTV-AB/actions/workflows/ci.yml/badge.svg)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Firefox](https://img.shields.io/amo/v/ttv-ab-twitch-ad-blocker?label=firefox&color=orange)
![Chrome](https://img.shields.io/badge/chrome-52.0.0-yellow)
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
  <img src="assets/pipeline.svg" alt="Animated ad-blocking pipeline: the Twitch player worker passes clean playlists through unchanged, rejects ad-marked media, keeps a verified clean backup live, and restores native playback only after repeated clean checks." width="860">
</p>

- Checks alternative Twitch sources one at a time, using a fresh clean native playlist or a compatible silent hold while searching
- Plays only verified, playable, ad-free backups, refreshes them during the break, and rotates stalled sources
- Continues each switch between sources, including the return to native, from the point the live stream reached, so playback does not jump back
- Returns to native playback after repeated clean checks for the same stream and break, then restores quality and audio settings
- Keeps recovery tied to the current player across background tabs and Picture-in-Picture, respecting explicit pauses

**Low Quality Fallback** is on by default, allowing a clean 360p bridge sooner while higher-quality sources are checked. Turning it off prioritizes normal-quality sources; prerolls and midrolls may still use a temporary clean low-quality bridge if those sources fail. Other sources may still offer lower qualities.

**Ad Spoofing** sends Twitch progress and completion signals for blocked ads and, outside midrolls, requests the blocked ad's segments in the background. Turning it off stops both and leaves ad blocking active.

The optional **Ad Break Timer** is off by default. Turn it on in the popup to see how long the break has lasted. When Twitch provides enough timing information, the timer also estimates how much ad time is left. Returning to the live stream can take longer. **Checking stream** means the backup is still playing while the extension checks Twitch's stream. If ads return, the label switches back to **Ad break**. **Returning to stream** means the player is switching back. The timer disappears when playback advances steadily or the stream ends.

## 🔔 What's New

### v52.0.0 - 2026-12-24

- **Freeze During Ad Breaks** - When the ad-free stream playing during a break got ads too, the video often stood still for 2 to 4 seconds before the blank screen appeared, and longer when another break followed right away. The blank screen now appears sooner, also for ads before a stream, while the search for an ad-free stream continues.
- **Long Freeze During Breaks** - If the ad-free stream playing during a break stopped loading, the video could stand still for 10 seconds or more. The extension now keeps trying that stream, and shows the blank screen after a few seconds if it does not come back.
- **Blank Screen Too Early** - A slow connection during a break could bring up the blank screen although the ad-free stream was still playing. The extension now stays on that stream.
- **Player Error During Breaks** - If Twitch's servers failed for a few seconds during a break, the video could stop with error #2000 although the ad-free stream was still playing. The extension now keeps that stream going for up to a minute while they recover.
- **Freeze After Changing Quality** - In rare cases, changing the quality shortly after a break froze the video for about 10 seconds. The new quality now continues where the old one stopped.
- **Leftover Blank Screen** - When ad-free video was ready again, about 3 seconds of the blank screen still played first. The extension now plays that rest faster, so the stream is back after about 1 second.
- **Long Blank Screens** - When every stream had ads during a break, one that became free of them could be passed over for 8 seconds or more while the extension searched for others. It now checks that stream again first, so the blank screen ends sooner.
- **Blank Screen After Ads** - In rare cases the blank screen stayed for about 2 minutes after the ads were over, because the extension kept waiting for an ad-free stream while Twitch's own was already back. It now returns to Twitch's stream after its usual checks.
- **Restart During Breaks** - If Twitch's player had paused itself during a break, the extension could restart it just as it began to play again. It now gives the player a few seconds first.
- **Freeze After Recordings** - After a break filled in by the channel's recording, the stream could freeze and reload again shortly after it returned. One cause of this is now fixed.

### v51.0.0 - 2026-12-24

- **Freeze During Midrolls** - When the 360p stream picked at the start of a mid-stream break got ads too, the blank screen could take 8 to 11 seconds to appear while the video stood still. It now takes over sooner, and the search for an ad-free stream continues behind it.
- **Freeze When Midrolls End** - When Twitch's stream first looked ad-free again after a blank screen, the player could stop for several seconds while the extension was still searching for another stream. The blank screen now keeps going until the return is confirmed.
- **Paused During Breaks** - Twitch's player pauses when it runs out of video, and it could stay paused for several seconds after new video had arrived. The extension now resumes it. If you paused the stream yourself, it stays paused.
- **Recordings During Breaks** - When a channel's recording filled in during an ad break, a few seconds of the stream could play twice or be left out. The recording now continues where the stream stopped. If that place cannot be found, it starts as before.
- **False Second Break** - Shortly after a break, an ad that had already finished could be mistaken for a new one and interrupt the stream again. One cause of this is now fixed.
- **Slow Start After Breaks** - After some breaks, the reloaded player took 5 to 10 seconds to show the stream again. It now starts right away when several checks agree that no video would repeat. Otherwise it waits as before.
- **Second Reload After Breaks** - A short gap in the stream just after a break could make the player freeze and reload again. It now skips the gap instead.
- **Second Freeze After Breaks** - After some breaks, the stream froze again or repeated part of itself shortly after it returned. In most of those cases, the replacement now keeps playing until the stream can go on smoothly.
- **Quality Changes After Breaks** - When the player changed quality after a break, the stream could stand still for about 20 seconds. It now continues at the same place.
- **Blank Screen Before Streams** - If you are signed in and Twitch answered slowly, ads before a live stream could leave you on a blank screen even though an ad-free 360p stream was available. That stream now gets its own time to load.
- **Streams Already Open** - The automatic refresh now only applies to the stream whose player was restarted. Before, it could also refresh the next channel you opened.
- **Statistics Accuracy** - If you reset statistics or switched Turbo Mode while the computer clock was ahead, up to a minute of statistics could be lost later, when the real time caught up. The wrong time is now cleared the next time statistics are saved.
- **Turbo Mode** - Achievement pop-ups still waiting when you turn on Turbo Mode no longer appear after you turn it off.
- **Generate Log** - Lines about skipped sources showed "[redacted]" where they should name Twitch. The log now also says why when a finished ad was taken for a new one.
- **Return After Ads** - The extension now checks the stream's numbering more strictly before it accepts that an ad has finished.
- **Privacy Policy** - The policy now says that around the end of a break the extension also requests the playlists of the stream's other qualities to check that they are free of ads.
- **Release Safety Checks** - A failed build no longer leaves an earlier package of the same version behind, and the popup's translations are checked like all other packaged code.

### v50.0.0 - 2026-12-23

- **Freeze During Midrolls** - When every stream available during a mid-stream break had ads, including the 360p one, the video could freeze for several seconds as the blank screen took over. The player now gets each part of the blank screen right away while the search for an ad-free stream continues.
- **Return After Ads** - In two cases the player kept treating a finished ad as still playing, which delayed the return to the normal stream. It now sees the end of the ads sooner.
- **Privacy Policy** - The policy now says that GitHub receives your extension version, browser, and operating system when a prefilled bug report opens. The report is still published only when you submit it.
- **Channel History** - Channels you only opened briefly no longer push out channels where ads were blocked, so your history lasts and the channel achievements stay within reach. Statistics now keep 300 channels instead of 100.
- **Achievement Pop-ups** - Achievements unlocked together now show one after another, for 3 seconds each, instead of only the last one. They also appear in fullscreen and wait until you are looking at the tab.
- **Statistics Accuracy** - Statistics keep counting after a wrong computer clock is corrected, ads saved late keep their real date, picture-in-picture watch time is no longer cut short in a background tab, and the daily average starts from your first recorded day.
- **Statistics in the Popup** - A failed read no longer replaces your statistics with zeros; the popup tries again instead. Closing a channel's details returns keyboard focus to that channel.
- **Faster Start With Prerolls** - If you are signed in and ads would play before a live stream, the video should now start a few seconds sooner.
- **HD During Midrolls** - If you are signed in and the first HD sources have ads during a mid-stream break, the player now has more ways to find an ad-free HD stream instead of staying on 360p.
- **Streams Already Open** - If a live stream was already playing when the extension was installed or started, its tab now refreshes once after a 5-second countdown when restarting the player is not enough to start ad blocking. You can dismiss it, and it waits while you are typing, paused, in fullscreen, or using picture-in-picture. VODs still only show the refresh button, so you keep your place.
- **Ad Breaks Blocked** - The main counter in the popup is now named after what it has always counted, which is ad breaks. Your total is unchanged, and channel details still list individual ads.
- **Turbo Mode** - The extension no longer looks up who streamed a VOD while Turbo Mode has statistics paused.
- **Release Safety Checks** - A build now stops if the package would contain an unexpected file or load code from another site, and a release stops if the Firefox and Chrome versions do not match.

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
