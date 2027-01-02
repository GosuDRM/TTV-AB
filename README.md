# TTV AB

![Version](https://img.shields.io/badge/version-61.0.1-purple)
![License](https://img.shields.io/badge/license-MIT--based%20with%20attribution-green)
![Tests](https://github.com/GosuDRM/TTV-AB/actions/workflows/ci.yml/badge.svg)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Firefox](https://img.shields.io/amo/v/ttv-ab-twitch-ad-blocker?label=firefox&color=orange)
![Chrome](https://img.shields.io/badge/chrome-61.0.1-yellow)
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

### v61.0.0 - 2027-01-02

- **Replay Instead of a Black Screen** - When every source of a stream has ads and the channel's recording can't be used, the last part of the stream from before the ads now plays again until the live stream can return. The screen used to stay black, in long breaks for a minute or more. A label on the video says that it is a replay and, when Twitch provides it, how long the ads still take. If you just opened the stream there is little or nothing to replay, and streams in HEVC or AV1 don't have it.
- **Ready for Subtitles** - Twitch is preparing subtitles for its player. Live streams that have them keep playing normally before, during and after ad breaks.

### v60.0.1 - 2027-01-02

- **Video Lost in Ad Breaks** - On streams with HEVC or AV1, for example in 1440p, the video could stop when an ad break began and not come back, sometimes with error #2000. This is fixed.
- **Full Quality Before Streams** - If you are signed in and ads play before a stream, full quality can now start a little sooner.

### v60.0.0 - 2027-01-02

- **Black Screen at the Start of Breaks** - When every source of a stream has ads, the channel's recording now usually takes over right away, without a black screen first. This only works on channels with a public recording.
- **Opening a Stream During Ads** - If you open or reload a stream while every source has ads, the video now starts after about three seconds instead of nine. This also needs a public recording.
- **Full Quality Sooner** - When a break in the middle of a stream starts on the 360p backup, full quality can now return after about 10 seconds instead of 12. If you watch without signing in, this now also works in many breaks that used to stay at 360p for much longer.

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
