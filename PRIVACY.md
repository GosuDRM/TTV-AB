# Privacy Policy for TTV AB

**Last Updated:** January 2, 2027

This Privacy Policy explains how TTV AB ("the Extension") handles data while you use Twitch.

## 1. Summary

The developer does not receive your personal data, Twitch activity, extension settings, statistics, or diagnostic logs. The Extension does not use a developer-controlled analytics or telemetry service, sell data, or use data for advertising or user profiling.

The Extension runs on Twitch and necessarily communicates with Twitch services to provide ad blocking, backup playback, quality recovery, and popup channel information. Those Twitch communications are described below.

## 2. Twitch Access and Communications

The Extension has access only to Twitch pages covered by its browser permissions. It inspects and modifies Twitch player requests and video playlists to detect advertisements, keep an ad-free stream playing, and restore normal playback afterward.

To provide those features, the Extension may:

- Request playback access tokens, playlists, and media from Twitch services and Twitch media delivery networks. These requests can include the current channel name or VOD ID, requested player type, browser language, and Twitch-provided authorization, integrity, device, client-version, and session headers already used by the Twitch page. During an ad break, the Extension asks for most replacement streams as a separate signed-out viewer would first, and opens one such stream at most once a minute when Twitch's player prepares its small picture-by-picture view ahead of a likely break: without your authorization, integrity, device, and session headers, and with a random playback session identifier that the Extension creates in memory and never stores. It uses the headers the Twitch page already uses, including your authorization header if you are signed in, when Twitch refuses those requests, such as on subscriber-only channels, or when the streams they return also contain ads. If you are signed in, it can ask for some of them that way without trying signed out first, including the first one when ads would play before a live stream. Every other replacement stream request during a live ad break also carries a random playback session identifier created the same way instead of the Twitch page's own, and leaves out the Twitch page's session header. While no ad-free live stream has been found, the Extension can also look up the channel's recording of the current broadcast on Twitch and play that until the live stream can return. If no recording can be used, it can request up to about three minutes of the stream from before the ads again from Twitch's media delivery network and replay them. The Extension keeps the addresses of these parts in memory only. While the recording plays, the Extension can refresh its playlist early and make up to eight additional requests for the same live playlist per recording session during a break to check when the live stream is ready. Around the end of a break, it also requests the playlists of the live stream's other qualities to check that they are free of ads. The Extension keeps the access tokens Twitch returns for these streams in memory only and can use one again for up to 20 minutes while the same Twitch page stays open. When Twitch answers slowly, it can send the same request a second time, or ask for the access tokens of up to three further replacement streams in advance.
- Read and temporarily adjust Twitch playback preferences, such as selected video quality and low-latency mode, so they can be restored after automatic player recovery.
- Send simulated ad impression, quartile, and pod-completion events to Twitch when Ad Spoofing is enabled. These events can include Twitch ad identifiers, creative and campaign identifiers, a Twitch-provided ad-reporting token, ad duration and position, and the Twitch-provided authorization, integrity, device, client-version, and session headers already used by the Twitch page. While Ad Spoofing is enabled, the Extension also requests a blocked ad's media segments from Twitch outside midrolls, one at a time, and discards them. Ad Spoofing is enabled by default and can be disabled in the Extension popup.
- Send a channel login to Twitch while that channel's statistics details are open, so the popup can request its profile image, current live status, published stream schedule, and the start times and lengths of its recent broadcasts, which the popup uses locally to show on which of the last seven days it streamed and to estimate its next stream. While the details stay open, the popup repeats the status request about once a minute. The profile image is then loaded from Twitch's image delivery network.
- Send the login of the channel in the current Twitch tab and the logins in your Allowed Channels list to Twitch while the Allowed Channels panel is open, so the popup can show their profile images. These requests carry no Twitch sign-in, and the popup asks again for an image it has found only after a day. The images are then loaded from Twitch's image delivery network.
- Send a VOD ID to Twitch once while that VOD plays, so local statistics can credit its watch time and blocked ads to the channel that streamed it. While Turbo Mode is on, the Extension skips this request once the page has received that setting.

On channels you add to Allowed Channels, the Extension leaves Twitch's live stream and its ads unchanged and sends no simulated ad events for them.

These requests are sent only to Twitch-related HTTPS endpoints for the functions described above. Twitch-provided credentials are kept in memory as needed for playback and are not intentionally saved in extension storage or included in exported diagnostic logs.

## 3. Data Stored on Your Device

The Extension uses browser-local extension storage and bounded entries in Twitch's local site storage. Stored data can include:

- The Ad Blocking enable/disable toggle, plus the Ad Spoofing, Low Quality Fallback, Ad Break Timer, and Turbo Mode settings.
- The list of channels where you allow ads, kept only in extension storage on your device. Opening the Allowed Channels panel sends these channel names to Twitch to load their images, as described above.
- To resume a replacement stream after a reload, the Extension keeps up to eight entries for one channel in the Twitch tab's session storage. Each entry includes the stream type, available qualities and playlist URLs, when it was opened and last checked, and whether ads were present. The cache excludes the master URL's query string and skips variants that require a playback token, signature or playback session ID.
- The selected language and popup theme.
- The latest version found by the popup's update check and when it last ran.
- Local UI data such as welcome/donation reminder dismissal timing and related presentation state.
- The persistent "Ad Breaks Blocked" counter and recent daily totals of ad breaks, individual ads, Time Saved, and watch time.
- Per-channel statistics, including channel login, first-seen, last-seen, and last-activity times, watch time, ad breaks and individual ads blocked, measured ad duration, and Time Saved.
- The time statistics were last reset.
- Unlocked achievement identifiers.
- A bounded cache of Twitch channel profile image URLs and fetch times.
- Bounded retry and deduplication records used to prevent local statistics from being lost or counted twice after a tab or background process closes unexpectedly.

Per-channel statistics reveal which Twitch channels were watched, but this data stays on your device and is not sent to the developer. The Extension does not access or store browsing activity outside Twitch.

## 4. Diagnostic Logs

While a Twitch tab is open, the Extension keeps a bounded diagnostic log in that tab's memory. It also keeps sanitized snapshots of that log in the browser's temporary extension storage, so a log can still be generated if a tab freezes or reloads. Snapshots older than 30 minutes are not used, and the browser clears them when it closes. When you explicitly choose **Generate Log**, the Extension collects sanitized diagnostics from a bounded number of open Twitch tabs and saves them as a text file on your device.

The exported file can include Twitch page paths, channel or VOD identifiers, timestamps and your local time zone offset, Extension settings, whether the Extension can access twitch.tv, whether you are signed in to Twitch, your browser and operating system names and versions (and, in Chromium browsers, the processor architecture), which video formats your browser can play and whether it expects dropped frames or higher power use, ad-cycle and backup-stream state, when Twitch last listed an ad, whether the player received a channel recording or a replay during a break, Twitch's estimated or declared duration for client-side ad slots, the names of entries in Twitch's playlists that the Extension does not know, how long Twitch takes to answer, worker and recovery status, and video playback or buffering details. The Extension uses your pause action to avoid logging a playback position reset on the same source as a restart. The exporter removes URL query strings and is designed to redact credentials, tokens, session values, sensitive headers, blob identifiers, and oversized values.

Diagnostic logs are never uploaded automatically. After a log is saved, the Extension can open a new GitHub bug report, but you decide whether to attach or share the file. Because a log can still contain channel names and playback details, review it before sharing it publicly.

## 5. External Links and Services

The Extension does not include third-party analytics, tracking, advertising, or data-broker SDKs.

When you open the popup, the Extension checks whether your browser's add-on store has a newer version, at most once an hour (and at most one attempt every 30 minutes if a check fails). It runs no background checks. In Chrome and other Chromium browsers it asks the browser to run its normal store update check. In Firefox it requests the Extension's public listing from addons.mozilla.org without cookies; Mozilla receives only what a browser sends with any web request, such as your IP address and browser version. The result and the time of the check are stored locally so the popup can show whether an update is available. No settings, statistics, or Twitch information are sent.

When you open **What's new** in the popup, the Extension requests its public list of changes from GitHub (raw.githubusercontent.com) without cookies. It asks once while the popup stays open, and again only if you choose to try again after a failure. GitHub receives only what a browser sends with any web request, such as your IP address and browser version. The list is shown in the popup and is not stored by the Extension. No settings, statistics, or Twitch information are sent.

The request to GitHub and the Firefox request to addons.mozilla.org also carry the Extension's internal address. In Firefox, that address contains an identifier that the browser creates at random for each installation.

The popup and in-page notices contain links to Twitch, GitHub, and Ko-fi. These pages open only after a related user action. A new GitHub bug report opens when you choose to continue to GitHub from the Report a bug dialog. That link fills in the Extension version, browser name and version, and operating system so you can review them in the report form. GitHub receives these details when the page opens, but the report is published only when you submit it. Apart from the channel name in a link to that channel's Twitch page, the Extension does not append locally stored statistics, settings, or channel information to any link. Once an external page opens, that service's own privacy policy applies.

## 6. Retention and Control

Settings and statistics remain in browser-local storage until they are cleared or the Extension is uninstalled. Daily history, caches, and delivery-safety records are bounded or periodically pruned. Replacement stream entries expire 10 minutes after their last check. The tab removes expired entries when the expiry timer runs or the page reloads. Clearing site data for twitch.tv removes these entries, small reminders and pending statistics-delivery records.

**Reset** in the Statistics panel clears the counters, daily history, per-channel statistics, and achievements after you confirm, and keeps your settings. **Export** saves your statistics as a JSON file on your device; it is never uploaded.

Enabling Turbo Mode pauses future statistics and achievement updates, clears pending local statistics delivery, and keeps existing history stored for when Turbo Mode is disabled. Disabling Ad Spoofing stops future simulated ad-event and ad-segment requests. Clearing the Extension's browser storage removes its saved settings, statistics, achievements, and channel image cache.

## 7. Browser Permissions

The Extension requests:

- **Storage permission** to save the local settings, statistics, and temporary log snapshots described above.
- **Scripting permission** (Chrome and other Chromium browsers only) to add the Extension's own packaged scripts to Twitch tabs that were already open when it was first installed. It is not used at any other time.
- **Twitch host access** to run on Twitch pages and embedded Twitch frames, inspect and change player requests, block advertisements, maintain playback, request channel information for the popup, and collect diagnostic logs from open Twitch tabs when you choose **Generate Log**.

Information obtained through browser permissions is used only to provide and maintain the Extension features described in this policy.

The use of information received from Google APIs will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the [Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use).

## 8. Changes to This Policy

This policy may be updated when the Extension's data handling changes. The date at the top identifies the latest revision.

## 9. Contact

If you have questions about this policy, please open an issue on the [GitHub Repository](https://github.com/GosuDRM/TTV-AB).
