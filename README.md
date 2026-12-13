# TTV AB

![Version](https://img.shields.io/badge/version-41.0.1-purple)
![License](https://img.shields.io/badge/license-MIT--based%20with%20attribution-green)
![Tests](https://github.com/GosuDRM/TTV-AB/actions/workflows/ci.yml/badge.svg)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Firefox](https://img.shields.io/amo/v/ttv-ab-twitch-ad-blocker?label=firefox&color=orange)
![Chrome](https://img.shields.io/badge/chrome-41.0.1-yellow)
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

### v41.0.0 - 2026-12-13

- **Ad Spoofing After a Player Error** - Turning off Ad Spoofing now stops new ad downloads even if a playback worker keeps running after an error.
- **Ad Checks for More Stream URLs** - Ad blocking now covers video playlists with uppercase file extensions, links ending in a fragment, and stream URLs that omit the extension.
- **Switching From Live Video to a VOD** - Ad requests at the very start of a VOD are now blocked even when Twitch reuses the previous live player.
- **Switching Tabs During Playback Changes** - A delayed attempt to resume playback now skips players that have no video attached or belong to a different stream or VOD.
- **Playback After a Redirect** - When Twitch redirects a video playlist, the player now loads video segments and startup data from the new location.
- **Returning From Picture-by-Picture** - If the main stream takes over a playlist from the smaller player, it can now switch to a replacement stream during an ad break.
- **Allowed Channels During Stream Changes** - A late response from a previous channel can no longer interrupt ads on the channel you chose to support.
- **Duplicate Ad Break Counts** - When two playback workers in the same tab detect the same break, the counter goes up once.
- **VOD Channel Statistics** - The first blocked ad now counts toward the VOD owner's channel even when Twitch takes a moment to identify it. If the lookup fails, the ad still counts toward the total without crediting an unrelated live channel.
- **1440p During Ad Breaks** - The player now distinguishes 1440p from 1080p when their stream addresses differ only by a quality setting.
- **Delayed Video Requests** - If Twitch reuses a stream address for a different codec, the player discards late responses that could interrupt playback.
- **Finding a Live Backup** - When a replacement stream has ended or its playlist skips segments, the player keeps looking for a playable backup.
- **Replacement Stream With Its Own Ads** - With Low Quality Fallback on, when the full-quality replacement gets its own ads during a break, the 360p fallback is now checked next instead of after every other source, so playback waits less. The search for full quality continues behind it.
- **Full Quality After a Reload** - When a reloaded stream starts with an ad break, a replacement stream kept from before the reload that already looked ad-free now finishes its checks before the next kept stream is tried, so full quality returns sooner.
- **Returning to Live Video** - An ended or incomplete playlist can no longer trigger an early switch back to the original stream.
- **Restoring the Selected 1440p Stream** - When HEVC and AV1 both offer 1440p at the same frame rate, the player now honors your selected quality even if Twitch lists the other codec first.
- **1440p After a Redirect** - The player remembers where Twitch moved the quality list so it can check whether 1440p is still available if the list gets shorter.
- **Switching to AVC** - During an ad break, the AVC player now skips video options with missing or unsupported codecs and keeps audio-only options available.
- **False Ad Breaks** - A channel name containing `stitched` in ordinary stream metadata no longer triggers ad blocking or increases the counter.
- **Logs After a Reload** - Generate Log now includes the last saved events from the previous page even if you export immediately after reloading.
- **Large Debug Logs** - Ad detections, break summaries, errors and the newest events are kept when a long log needs trimming. Saved snapshots now count events lost before the snapshot was taken.
- **Multiple Twitch Tabs** - Generate Log puts the tab you started from first and reserves space for current events from each selected tab before adding older snapshots.
- **Opening Generate Log** - If the browser refuses to open the export tab, the popup stays open and lets you try again.
- **Saved Log Recovery** - A missing storage response no longer blocks later snapshots. If a tab returns an invalid log, Generate Log looks for its last saved snapshot.
- **Language Changes During Export** - Switching languages keeps the correct save, retry or download status.
- **Stream Quality in Logs** - The quality list updates when 1440p disappears or returns. Revisiting a channel or replacing the player no longer carries over an old backup reading.
- **Playback Stall Reports** - Smooth slow-motion playback, speed changes and seeking no longer inflate stall time. Buffer details now show the ranges near the playhead.
- **Playback Errors** - Separate failures in the same player worker keep their own messages, locations and stack traces.
- **Backup Checks** - When another quality of a backup is tested, the log keeps the source name beside the result.
- **Skipped Video in Debug Logs** - The ad break rebuffering summary now records when the player jumps over a gap in its buffer and how much of the stream it skipped. These jumps were reported as no rebuffering before.
- **Player Rebuild Time in Generate Log** - The latest break summary keeps how long a rebuilt player took to resume, even when stalls are listed.
- **Backup Search Summaries** - Every backup search now ends with its summary line. When a newer update replaced its result, the line names the stream that keeps playing instead of saying no clean source was found.
- **Break End Warnings** - Debug logs no longer warn about a failed request after a break when the request was sent before the break ended, such as one cut off by a player rebuild.
- **Skipped Clean Checks in Debug Logs** - When the 360p stream cannot be updated while a full-quality stream waits for its clean check, the log now says why, explaining a full-quality stream used without that check.

Added

- **Log Coverage** - Before saving, you can see how many tabs supplied live data or saved snapshots, how many failed and how many were omitted. You can retry or save the partial report.
- **Latest Ad Break** - Each tab's report summarizes the latest recorded break, the backup path, how playback returned, stalls and whether video resumed. It also distinguishes selected, served and displayed quality.
- **Playback Diagnostics** - Reports include the saved blocking, spoofing and fallback settings, the original tab's visibility and focus before export, and separate 1080p and 1440p decoder capability checks.

### v40.0.0 - 2026-12-12

- **Playback in Background Tabs** - If Twitch pauses a stream again just after it resumes, the player tries once more after a short wait. A manual pause still takes priority.
- **Playback After a Buffer Gap** - A background stream can now resume after skipping a small gap in buffered video, including just after a midroll.
- **Black Screen After a Decoder Error** - A stream that goes blank after a decoder error can now recover even if Twitch pauses it just before the video disappears.
- **Fewer Reloads After Midrolls** - When Twitch replaces the video player, the new player's frame count starts fresh. A lower count no longer triggers a restart.
- **Switching Tabs During Player Changes** - A retry for the previous video can no longer start a new video that has never played.
- **Recovery After a Reload** - A late reply from the previous playback session can no longer stop recovery. After a system clock change, the player checks for fresh activity before accepting a replacement.
- **Returning to a Channel** - A failed restart on an earlier visit no longer prevents recovery when you come back. The player also discards signs of a freeze from the previous visit.
- **Delayed Browser Checks** - If the browser repeatedly delays its checks, a frozen stream can still recover. The player checks whether the video is moving before restarting it.
- **Midrolls During Recovery** - If a break starts while the playback worker is unavailable, the worker picks up the current break when it reconnects.
- **Manual Pauses** - A background stream gets time to resume before the player checks for a freeze. Pausing Picture-in-Picture also keeps the player from treating a missed reply as a crash.
- **Completed VODs** - Finishing a video no longer triggers a reload when its playback worker shuts down.

### v39.0.0 - 2026-12-12

- **Shorter Wait at the Start of a Midroll** - When every replacement stream has ads, a slow search could freeze playback. On compatible AVC streams, the player now gets a silent hold within one playlist update interval while the search continues.
- **No Pause During Repeat Searches** - With Low Quality Fallback on, checking all sources again could interrupt the silent hold for several seconds. The hold now keeps advancing while the player waits for a clean stream.
- **Fewer Freezes With Several Streams Open** - A background tab or an unfocused window could get stuck in a rapid play and pause loop. Switching tabs quickly no longer stacks up playback retries, and the player skips attempts to resume a crashed or stopped worker.
- **Black Screen After Switching Tabs** - If a stream that was playing goes blank while you are away or just after you return, the player can now rebuild it once after 12 seconds of confirmed failure in view.
- **Fewer Unnecessary Reloads After Ads** - When you return to a tab, the player checks for fresh video frames before deciding that playback has frozen.
- **Background Playback Across Small Gaps** - A stream that pauses itself at a short gap in buffered video can now skip past it while the tab is hidden, including just after a midroll.
- **Manual Pauses During Midrolls** - Pausing a stream no longer uses up attempts to find another replacement stream if playback stalls later.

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
