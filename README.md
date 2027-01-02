# TTV AB

![Version](https://img.shields.io/badge/version-62.0.0-purple)
![License](https://img.shields.io/badge/license-MIT--based%20with%20attribution-green)
![Tests](https://github.com/GosuDRM/TTV-AB/actions/workflows/ci.yml/badge.svg)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Firefox](https://img.shields.io/amo/v/ttv-ab-twitch-ad-blocker?label=firefox&color=orange)
![Chrome](https://img.shields.io/badge/chrome-62.0.0-yellow)
[![GitHub](https://img.shields.io/badge/GitHub-TTV--AB-black?logo=github)](https://github.com/GosuDRM/TTV-AB)

A lightweight browser extension that blocks Twitch ads on live streams and VODs while keeping playback stable.

## 📥 Install

- **Firefox:** [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/ttv-ab-twitch-ad-blocker/)
- **Chrome, Edge, Brave, and other Chromium browsers:** [Chrome Web Store](https://chromewebstore.google.com/detail/ttv-ab-lightweight-powerf/mlifbfmeoafhcccmppaolojdglcbkdkg)

You need a computer with Firefox 142 or newer, or a browser based on Chromium 111 or newer. TTV AB doesn't work on iPhone or iPad, or in WebKit browsers like Safari and Orion. The player stays black there.

<p align="center">
  <img src="assets/popup2.png" alt="TTV AB popup in the Retro theme" width="300">
  <img src="assets/popup3.png" alt="Channel details in the popup" width="300">
</p>

## ✨ Features

- ✅ Blocks ads before and during live streams and VODs
- ✅ Blocks pause ads, ads that shrink the stream into a corner, and promotion banners at the bottom of the page
- ✅ Plays an ad-free backup during ad breaks, for fewer black screens and stalls
- ✅ Returns to the stream's own quality after the break, including HEVC and AV1 when available
- ✅ Works in background tabs and Picture-in-Picture
- ✅ Shows a short message when every source has ads, with the time left when Twitch provides it
- ✅ Allowed Channels to let ads play on channels you want to support
- ✅ Low Quality Fallback, Ad Spoofing, and Ad Break Timer, explained in "How It Works"
- ✅ Statistics with Ad Breaks Blocked, Time Saved, a 7-day chart, channel history, export, and 12 achievement badges
- ✅ Turbo Mode to pause statistics while ads stay blocked
- ✅ Generate Log to save a privacy-filtered file for bug reports on your computer
- ✅ Update notice and a list of what's new in the popup
- ✅ Original and Retro popup themes
- ✅ 12 languages supported (EN, ES, FR, DE, PT, IT, JA, KO, ZH-CN, ZH-TW, RU, UK)

## 🚀 Usage

Install TTV AB and open a live stream or VOD on [twitch.tv](https://twitch.tv). Ads are blocked with nothing to set up. If Twitch was already open, refresh the tab.

Click the extension icon to:

- Turn ad blocking and its options on or off
- See your statistics
- Let ads play on live channels you want to support (**Allowed Channels**)
- Change the theme or language

## ⚙️ How It Works

TTV AB checks every stream playlist before Twitch's player gets it. When it finds ads, it plays an ad-free source of the same stream until they are over. It also blocks video ads on VODs, pause ads, and ads that shrink the stream into a corner.

<p align="center">
  <img src="assets/pipeline.svg" alt="Animated diagram of an ad break: TTV AB checks every Twitch playlist before the player gets it. When it finds ads, it looks for an ad-free source and plays that, with the channel recording or a replay until one is ready. The live stream returns after three clean checks." width="860">
</p>

- **Finding a source:** Twitch's other sources for the stream are checked one at a time, and only one without ads is played.
- **No source without ads:** The channel's public recording takes over and can repeat up to 30 seconds. If it can't be used, up to three minutes from before the ads play again, with a label on the video. The screen stays blank only when there is nothing to replay.
- **Going back:** After three clean checks, Twitch's own stream returns with your quality and sound settings.

Three options in the popup change how this works:

- **Low Quality Fallback** (on by default) tries ad-free 360p first so the video returns sooner, then switches to higher quality when it can. When it's off, 360p is only the last resort.
- **Ad Spoofing** (on by default) tells Twitch that blocked ads were watched, and downloads some of them in the background without playing them. Ad blocking works without it.
- **Ad Break Timer** (off by default) shows how long the break has lasted and, when Twitch provides timing, about how much ad time is left. **Checking stream** means the backup plays while TTV AB checks whether the ads are over. **Returning to stream** means the player is switching back.

## 🔔 What's New

### v62.0.0 - 2027-01-02

- **Stop Before the Replay** - When every source of a stream has ads and the channel's recording can't be used, the video could stand still for a few seconds before the replay began. The replay now starts as soon as nothing else can play.
- **Missing Replay** - On some channels the screen could stay black for a whole ad break although the stream from before the ads could have been replayed. The replay now works there too.
- **Ads Right After a Break** - When new ads began just after the stream had come back, the video could stop for several seconds and then stay black. The replay or the channel's recording now takes over after a much shorter stop.
- **Full Quality Sooner** - When an ad break starts on the 360p backup, full quality can now return after about 8 seconds instead of 10.

### v61.0.2 - 2027-01-02

- **Full Quality Right After a Break** - When the player had to restart after an ad break, the stream often came back in 360p for a few seconds if your quality is set to Auto. It now starts in the quality you had before. If your connection was too slow during the break, it still starts lower.

### v61.0.1 - 2027-01-02

- **Cut-Off Texts in the Popup** - In several languages, some texts in the popup were too long and lost their end. They fit now.
- **Long Language Names** - If the chosen language doesn't fit into the popup's language menu, its name now slowly scrolls so you can read all of it. It stays still if your system is set to reduce motion.
- **Emojis in What's New** - Added, Changed and Fixed now each have an emoji, so you can find your way through the list faster.
- **Better Translations** - All 11 translations were read through again. Many texts sound more natural now, and some features have clearer names.

_See [CHANGELOG.md](CHANGELOG.md) for the complete list of changes._

## 🛠️ Development

You need Node.js 24 and Python 3. Use the `main` branch for Chrome or `firefox` for Firefox.

```sh
npm ci
npm run build      # creates dist/ and the browser packages
npm test           # tests dist/, so build first
npm run typecheck
```

To try a build, load `dist/` [in Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) or `dist/manifest.json` [in Firefox](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/). After each rebuild, reload the extension and refresh the Twitch tab.

- Edit `src/`, never `dist/`. Ad blocking and playback are in `src/modules/`.
- After a popup change on `firefox`, copy `popup.js` and `translations.js` from `dist/src/popup/` to `src/popup/` and build again.
- Match the existing code style and don't run a formatter.
- Keep pull requests small, add a test for each bug fix, and say what you tested on Twitch.

## 💬 Support

- **Found a bug?** Keep the Twitch tab open, click **Report a bug** in the popup, and choose **Generate log file**. Attach the file to your [issue](https://github.com/GosuDRM/TTV-AB/issues) and say what you saw and when. The file can contain channel names, so check it before you share it.
- **Want to contribute?** Pull requests are welcome.
- If TTV AB saves you from ads, consider supporting development:

[![Donate](https://img.shields.io/badge/Donate-Ko--fi-FF5E5B.svg)](https://ko-fi.com/gosudrm)

## 🔒 Privacy

TTV AB sends nothing to its developer and uses no analytics or tracking. Your statistics and settings stay in your browser.

It connects to Twitch, for some requests with the sign-in already in your browser, to your browser's add-on store when the popup checks for updates, and to GitHub when you open **What's new**. See [PRIVACY.md](PRIVACY.md) for the details.

## 📄 License

MIT-based. You can use, change, and share TTV AB. If you change or share it, keep the license notice, credit GosuDRM, and link to this repository. See [LICENSE](LICENSE).
