# Changelog

All notable changes to TTV AB will be documented in this file.

## [62.0.0] - 2027-01-02

Fixed

- **Stop Before the Replay** - When every source of a stream has ads and the channel's recording can't be used, the video could stand still for a few seconds before the replay began. The replay now starts as soon as nothing else can play.
- **Missing Replay** - On some channels the screen could stay black for a whole ad break although the stream from before the ads could have been replayed. The replay now works there too.
- **Ads Right After a Break** - When new ads began just after the stream had come back, the video could stop for several seconds and then stay black. The replay or the channel's recording now takes over after a much shorter stop.

Changed

- **Full Quality Sooner** - When an ad break starts on the 360p backup, full quality can now return after about 8 seconds instead of 10.

## [61.0.2] - 2027-01-02

Fixed

- **Full Quality Right After a Break** - When the player had to restart after an ad break, the stream often came back in 360p for a few seconds if your quality is set to Auto. It now starts in the quality you had before. If your connection was too slow during the break, it still starts lower.

## [61.0.1] - 2027-01-02

Fixed

- **Cut-Off Texts in the Popup** - In several languages, some texts in the popup were too long and lost their end. They fit now.

Added

- **Long Language Names** - If the chosen language doesn't fit into the popup's language menu, its name now slowly scrolls so you can read all of it. It stays still if your system is set to reduce motion.
- **Emojis in What's New** - Added, Changed and Fixed now each have an emoji, so you can find your way through the list faster.

Changed

- **Better Translations** - All 11 translations were read through again. Many texts sound more natural now, and some features have clearer names.

## [61.0.0] - 2027-01-02

Added

- **Replay Instead of a Black Screen** - When every source of a stream has ads and the channel's recording can't be used, the last part of the stream from before the ads now plays again until the live stream can return. The screen used to stay black, in long breaks for a minute or more. A label on the video says that it is a replay and, when Twitch provides it, how long the ads still take. If you just opened the stream there is little or nothing to replay, and streams in HEVC or AV1 don't have it.

Changed

- **Ready for Subtitles** - Twitch is preparing subtitles for its player. Live streams that have them keep playing normally before, during and after ad breaks.

## [60.0.1] - 2027-01-02

Fixed

- **Video Lost in Ad Breaks** - On streams with HEVC or AV1, for example in 1440p, the video could stop when an ad break began and not come back, sometimes with error #2000. This is fixed.

Changed

- **Full Quality Before Streams** - If you are signed in and ads play before a stream, full quality can now start a little sooner.

## [60.0.0] - 2027-01-02

Fixed

- **Black Screen at the Start of Breaks** - When every source of a stream has ads, the channel's recording now usually takes over right away, without a black screen first. This only works on channels with a public recording.
- **Opening a Stream During Ads** - If you open or reload a stream while every source has ads, the video now starts after about three seconds instead of nine. This also needs a public recording.
- **Full Quality Sooner** - When a break in the middle of a stream starts on the 360p backup, full quality can now return after about 10 seconds instead of 12. If you watch without signing in, this now also works in many breaks that used to stay at 360p for much longer.

## [59.0.1] - 2027-01-01

Added

- **What's New in the Popup** - The button beside "Report a bug." shows the changes of every version without leaving the popup. A click on the version number opens the same list. It is loaded from GitHub when you open it.

Changed

- **Older Changes Easier to Read** - Every entry since the first release now has a title and the same layout.

## [59.0.0] - 2027-01-01

Fixed

- **Popup Width** - The main popup grew wider when you opened Allowed Channels or Supporters. It now always keeps the same size. ([#143](https://github.com/GosuDRM/TTV-AB/issues/143))

Changed

- **Smoother Side Panels** - Allowed Channels and Supporters now fade in when you open them, as they already faded out. The fade is off if your system is set to reduce motion.
- **Crown Animation** - The crown in the Supporters panel now drops into place, sways gently and shines every few seconds. It stays still if your system is set to reduce motion.
- **Animal Avatars** - The Supporters panel now shows animal faces instead of letters, assigned at random each time you open the popup.
- **Channel Details** - The window has a new look. It shows the channel's image larger, the share of blocked ads as a ring, and on which of the last 7 days the channel streamed.
- **Channel Images** - Allowed Channels now shows the real images of the channel you are watching and the channels on your list, instead of letters.
- **Close Buttons** - The channel details, reset statistics and debug log windows now have the same animated close button as the side panels, and the last two fade out too.
- **Statistics Panel** - Each part now has its own card. The chart shows numbers, weekdays and the average, the top channels get medals and bars that compare them, and a bar shows how close the next achievement is.
- **New Font** - The TTV AB name in the popup and on the debug log page now uses a hand-drawn marker font.

## [58.0.0] - 2027-01-01

Fixed

- **No Video After a Break** - When the extension reloaded the player after a break and Twitch did not send its list of qualities, the video could stay away for half a minute or longer. After two seconds, the extension now goes on with the list it already had.
- **Frozen Video After a Lost Connection** - Twitch's player can crash when the connection drops for a few seconds. The extension could mistake the stopped video for a pause and never repair it, or it took almost two minutes. The page now refreshes after about 40 seconds.
- **Black Screen When Opening a Stream During Ads** - In Chrome, a stream opened, reloaded or changed during an ad break could stay black for a few seconds longer although its video had already loaded. The video now starts about two seconds sooner.

Changed

- **Clearer Logs** - Generate Log now shows when the player is waiting for Twitch's list of qualities.

## [57.0.0] - 2026-12-31

Fixed

- **Black Screen After a Player Restart** - Right after the extension restarted the player during a break, it looked only for a low-quality stream. If that one had ads, the screen could stay black although an ad-free stream in full quality was available. It now checks every source.
- **Search That Stopped Too Early** - If no ad-free stream was ready at the start of a break, the extension could stop looking for one until the break was over. It now keeps looking, also when a stream ends and comes back during the break.
- **Slow Quality Lists** - If Twitch did not send its list of qualities during a break, the video could stop. The extension now waits two seconds and then goes on without it.
- **Repeated Freezes After a Break** - When the video froze soon after a break, the extension could keep pausing and resuming it without getting it to play. It now tries that once and then reloads the player.
- **Repair of Frozen Video** - One unexpected error could switch off the repair of frozen video until you refreshed the page. It now stays on.
- **Popup Language** - The language you choose is now used even if the browser blocks the popup's own storage.

Changed

- **Smaller Extension** - The script that runs on Twitch pages is a quarter smaller, so every page has less to load.
- **Ready Sooner After Installing** - In Chrome, all open Twitch tabs are now set up at the same time. Before, one tab that did not respond held up the others.
- **Clearer Logs** - Generate Log now shows the reason when a search or a repair step fails, and says when it cannot find Twitch's player on a page. It no longer reports a player reload when the video was only paused and resumed.

## [56.0.3] - 2026-12-31

Fixed

- **Quality Changes After a Black Screen** - In Firefox, changing the quality during an ad break could stop the video with error #3000 for about 13 seconds. This happened on some channels when the screen had been black earlier in the break. The new quality now plays without the error.

## [56.0.2] - 2026-12-31

Changed

- **Faster Return from Black Screens** - When ad-free video is ready again, the black video still left in the player now plays faster after a short black screen too. Before, this only happened after about eight seconds. The stream usually comes back 2 to 3 seconds sooner.

## [56.0.1] - 2026-12-30

Changed

- **Shorter Black Screens** - When every source of a stream has ads, the channel's recording can fill in. It now starts a little earlier in the stream, usually 15 to 25 seconds back, instead of waiting for new video. The screen stays black for a few seconds instead of up to half a minute. You see that part of the stream again, and playback jumps to live after the break. This only works on channels with a public recording of the current stream.

## [56.0.0] - 2026-12-30

Added

- **Message on the Blank Screen** - When every source of a stream has ads, the screen stays blank until they end. A short message in the middle now says so and, when Twitch provides the timing, how much ad time is left. It needs no setting, and the Ad Break Timer stays where it is. ([#142](https://github.com/GosuDRM/TTV-AB/issues/142))

Changed

- **Earlier Details in the Log** - Generate Log now shows what each source contained while the screen is still blank. Before, this appeared only after the break.

## [55.0.6] - 2026-12-30

Fixed

- **Blank Screen with Low Quality Fallback Off** - With Low Quality Fallback turned off, signed-in viewers could get a blank screen at the start of a break while the last ad-free stream was still loading. The extension now waits for that stream, so the video comes back sooner.
- **Channel Recordings** - Generate Log now shows when the player received a channel recording during a break. The summary could say the recording was never used.
- **Ad Timing** - The log now shows when Twitch last listed an ad, even if the stream had already resumed in the same playlist.
- **Late Streams** - The log now catches delays on low-latency streams.
- **Stream Recovery** - An older playlist could make the log say new video had arrived. It now waits for the stream to advance.
- **Ad Warnings** - A recent warning no longer hides a more serious error in the log.

## [55.0.5] - 2026-12-30

Fixed

- **Frozen Video at the Start of Some Breaks** - An ad-free stream can get ads of its own before it was ever shown. The video could then stand still for several seconds before the blank screen came. The blank screen now starts before the video runs out.

Changed

- **Clearer Logs** - Generate Log now shows how long the screen was blank during a break and whether a channel recording could have replaced it. It also notes player errors, a frozen page, slow answers from Twitch, late streams, the length of each ad and new entries in Twitch's playlists.

## [55.0.4] - 2026-12-29

Fixed

- **Frozen Video at the Start of Breaks** - When every stream has ads at first, the video could stand still for several seconds before the blank screen came. The blank screen now starts before the video runs out, so the player keeps running while the extension goes on looking for an ad-free stream. Breaks with an ad-free stream play as before.

## [55.0.3] - 2026-12-29

Fixed

- **Repeated Video on Some Channels** - Twitch lists the video of a few channels in an unusual way. When the extension changed streams during an ad break there, almost half a minute of video could play again and leave you that far behind live. It now continues where the video was.
- **Freezes After Breaks on These Channels** - A quality change shortly after such a break could stop the video for several seconds. It now plays on.
- **Frozen Video in Hidden Tabs** - After an ad break, the video in a hidden tab could start and stop hundreds of times and sometimes stay frozen until you came back. It now starts once and keeps playing.
- **Sound in Muted Background Tabs** - With "Mute Invisible Player" from BetterTTV turned on, a hidden tab could start playing sound after an ad break. It now stays muted until you return to it. ([#141](https://github.com/GosuDRM/TTV-AB/issues/141))

## [55.0.2] - 2026-12-27

Fixed

- **Blank Screens When Twitch Does Not Answer** - If Twitch left requests for ad-free streams unanswered during a break, the screen could stay blank although an ad-free stream was already available. The extension now plays that stream and changes to full quality once it is ready.
- **Full Quality Held Back** - With nothing else to show, an ad-free stream in full quality could still wait several seconds for a low-quality one that did not answer. It now waits one second at most.
- **Blank Screens in the Middle of Breaks** - If Twitch briefly stopped answering for the ad-free stream, the screen could turn blank although the player still had video left to play. The extension now gives the stream up to 1.5 seconds longer to come back in that case.

Changed

- **Clearer Logs** - Generate Log now tells an unanswered request from a refused one and says why an ad-free stream was lost during a break.

## [55.0.1] - 2026-12-27

Fixed

- **Long Blank Screens During Breaks** - When no ad-free stream was available during a break, the screen could stay blank for several seconds after one had become available again. The extension now finds it sooner, so these blank screens are usually a little shorter.
- **Error After a Stream Ends** - If a channel went offline right after an ad break, the extension could mistake the end of the stream for a freeze and load the player again, which then stopped with an error. It now leaves the player alone.

## [55.0.0] - 2026-12-27

Fixed

- **Stalls on Slow Connections** - If your connection could not keep up during an ad break, the ad-free stream stayed at its quality and stopped again and again. With Auto selected, it now continues at a quality your connection can carry for the rest of the break. A quality you chose yourself is kept.
- **Slow Answers From Twitch** - If Twitch was slow to answer a request for an ad-free stream, the extension waited up to 8 seconds for each source in turn, so the blank screen or a low quality could stay until the break was over. It now asks the next sources in the meantime and uses the first one that is ready.
- **Freeze at the End of Breaks** - The video could stand still at the end of a break while the extension waited for Twitch to answer its last check. The ad-free stream now keeps playing meanwhile.
- **Blank Screens on Slow Connections** - When no ad-free stream was found, the search for the channel's recording gave up after 10 seconds without an answer. It now waits up to 30 seconds, so the recording can replace the blank screen more often.
- **Ad Reports on Slow Connections** - With Ad Spoofing on, a report to Twitch was given up after 5 seconds without an answer. It now has 15 seconds.

Changed

- **Fewer Requests to Twitch** - The extension now uses Twitch's permission to play a replacement stream again while it is still valid, instead of asking for a new one each time.

## [54.0.0] - 2026-12-26

Fixed

- **Error #2000 During Ad Breaks** - On some channels the player could freeze and stop with error #2000 when no ad-free stream was found during a break, for example on channels that also offer newer video formats such as HEVC or AV1. The blank screen now appears there too, until an ad-free stream or the channel itself is back. ([#139](https://github.com/GosuDRM/TTV-AB/issues/139))
- **Breaks in HEVC or AV1** - If you watched a stream in HEVC or AV1 and no ad-free stream was found, the video could stand still until the break was over or stop with an error. The player now changes to the usual video format for the rest of the break and returns to your quality afterwards.
- **Connection Problems During Breaks** - A lost connection, a download that broke off or a server that stopped answering during a break could also stop the video with error #2000. The ad-free stream or the blank screen now keeps going for up to a minute while the connection recovers, also after a change of quality or when the player loads again.
- **Freeze Before Streams** - During ads before a live stream, the blank screen could stand still for 4 to 9 seconds each time the extension looked for another ad-free stream. It now keeps going.
- **Low Quality During Breaks** - When the channel's recording filled in for a break, it could play at 160p for the rest of the break, because Twitch's Auto setting drops the quality after a blank screen. It now plays at the quality you watched before the break, or at the one you chose.

## [53.0.0] - 2026-12-25

Fixed

- **Small Player During Breaks** - If you opened another page during an ad break, such as the list of channels, Twitch's small player could stop with error #2000 and stay that way. Ad blocking now continues in the small player, so the stream keeps playing.
- **Changing Channels With Picture-in-Picture** - If you opened another channel while using picture-in-picture and then went back, the first channel could stay black or stop with error #2000. It now plays again.
- **Streams in Background Tabs** - When the extension restarted the player after a break while its tab was in the background, the stream stayed silent until you returned to the tab. It now keeps playing there, and in a picture-in-picture window too.
- **Freeze After Returning to a Tab** - In Chrome, if you came back to a tab while the recording of the stream was filling in for an ad break, the video could freeze for 6 to 19 seconds a little later. It now plays on.
- **Videos Starting Over** - When a past broadcast or another video ended while its window was not in focus, it could start again from the beginning. It now stops at the end, and Twitch can offer the next video as usual.
- **Recordings of Live Streams** - If you watched the recording of a stream that was still live in a window that was not in focus, it could stutter non-stop after passing the length it had when you opened it. It now stays paused there, as it does without the extension.

Changed

- **Development Tools** - Biome is no longer used for formatting and linting, because its automatic fixes sometimes changed working code.

## [52.0.0] - 2026-12-24

Fixed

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

## [51.0.0] - 2026-12-24

Fixed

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

Changed

- **Return After Ads** - The extension now checks the stream's numbering more strictly before it accepts that an ad has finished.
- **Privacy Policy** - The policy now says that around the end of a break the extension also requests the playlists of the stream's other qualities to check that they are free of ads.
- **Release Safety Checks** - A failed build no longer leaves an earlier package of the same version behind, and the popup's translations are checked like all other packaged code.

## [50.0.0] - 2026-12-23

Fixed

- **Freeze During Midrolls** - When every stream available during a mid-stream break had ads, including the 360p one, the video could freeze for several seconds as the blank screen took over. The player now gets each part of the blank screen right away while the search for an ad-free stream continues.
- **Return After Ads** - In two cases the player kept treating a finished ad as still playing, which delayed the return to the normal stream. It now sees the end of the ads sooner.
- **Privacy Policy** - The policy now says that GitHub receives your extension version, browser, and operating system when a prefilled bug report opens. The report is still published only when you submit it.
- **Channel History** - Channels you only opened briefly no longer push out channels where ads were blocked, so your history lasts and the channel achievements stay within reach. Statistics now keep 300 channels instead of 100.
- **Achievement Pop-ups** - Achievements unlocked together now show one after another, for 3 seconds each, instead of only the last one. They also appear in fullscreen and wait until you are looking at the tab.
- **Statistics Accuracy** - Statistics keep counting after a wrong computer clock is corrected, ads saved late keep their real date, picture-in-picture watch time is no longer cut short in a background tab, and the daily average starts from your first recorded day.
- **Statistics in the Popup** - A failed read no longer replaces your statistics with zeros; the popup tries again instead. Closing a channel's details returns keyboard focus to that channel.

Changed

- **Faster Start With Prerolls** - If you are signed in and ads would play before a live stream, the video should now start a few seconds sooner.
- **HD During Midrolls** - If you are signed in and the first HD sources have ads during a mid-stream break, the player now has more ways to find an ad-free HD stream instead of staying on 360p.
- **Streams Already Open** - If a live stream was already playing when the extension was installed or started, its tab now refreshes once after a 5-second countdown when restarting the player is not enough to start ad blocking. You can dismiss it, and it waits while you are typing, paused, in fullscreen, or using picture-in-picture. VODs still only show the refresh button, so you keep your place.
- **Ad Breaks Blocked** - The main counter in the popup is now named after what it has always counted, which is ad breaks. Your total is unchanged, and channel details still list individual ads.
- **Turbo Mode** - The extension no longer looks up who streamed a VOD while Turbo Mode has statistics paused.
- **Release Safety Checks** - A build now stops if the package would contain an unexpected file or load code from another site, and a release stops if the Firefox and Chrome versions do not match.

## [49.0.0] - 2026-12-22

Added

- **Pause Ads** - The ad Twitch can show when you pause a live stream is now blocked, whichever way the page requests it. Channels you allow still show it, and a blocked pause ad is not added to Ads Blocked.
- **Player Support** - Ad blocking now also covers a player that loads the stream from the page itself instead of from a background worker. Twitch's small player beside an ad keeps its own stream and does not affect the main one. If that player's worker crashes, its replacement continues blocking ads without another request for the quality list.

Changed

- **Quality Lists** - Quality lists passed to the player now carry only the stream data it needs.
- **Ad Break Timer** - The timer now shows an estimate of the ad time left alongside the elapsed time when Twitch provides enough information.
- **Generate Log** - Break summaries now include the break length Twitch declares, and blocked pause ads are listed. For client-side ad slots, the log labels Twitch's estimates and reports the slot duration as soon as Twitch provides it. The readable details now come first, each break shows when it started, and format checks only mention a problem if your browser expects one.

Fixed

- **Return to Live** - When every live stream carries ads and the channel's recording takes over, the extension now checks the live stream between player requests, up to the last check before it switches back. A check that fails is tried again. This can get you back to live sooner.
- **Returning to HD** - If a mid-stream ad follows straight after a preroll and you are signed in, HD can return sooner. Before, 360p could stay for about 25 seconds while the player waited to check its HD source again.
- **Recording Playback** - On the player that loads streams from the page, the extension checks for the next part of the recording earlier to reduce brief stalls.
- **Generate Log** - Pausing the stream no longer logs a false restart warning.

## [48.0.2] - 2026-12-22

Changed

- **Packaged Code Only** - The extension no longer loads Twitch's player script itself, in line with the Chrome Web Store's rules. Twitch's player now loads its own script, and the ad blocking that ships with the extension is added in front of it.
- **Generate Log** - If Twitch starts its player in a way ad blocking cannot cover, the log now says so.

## [48.0.1] - 2026-12-22

Fixed

- **Midroll Playback** - The player now matches ad-free video to the stream by Twitch's segment numbers. After an ad, Twitch's clock can be off by up to about 2 seconds, which made a ready backup look too old and could freeze the video when the next break started. HEVC and AV1 streams keep the earlier clock check.
- **HD Recovery** - When the stream Twitch sends its Android app gets its own ad during a mid-stream break, the player can request a new one after 5 seconds. Before, it was requested only once per break, which could leave you on 360p until the break ended.

Changed

- **HD During Midrolls** - If you are signed in and 360p is playing during a mid-stream break, the player now checks the stream Twitch sends its Android app before other HD sources, so HD can return sooner.
- **Returning to HD** - When HD is ready just after a 360p update, the player waits up to a quarter of a second for it instead of continuing with 360p.
- **Generate Log** - Small clock differences and quality changes that need no attention no longer appear as warnings. When a backup is refused several times in a row, the log now keeps where the last five attempts ended.

## [48.0.0] - 2026-12-22

Fixed

- **Backup Playback** - After a quality fails, the player rechecks it every 10 seconds. Before, it waited 15 seconds and then checked on every update, which could slow down the quality that was playing. Each recheck is limited to 1 second.
- **Backup Quality** - When one quality stops responding, the player can try another on the same source before moving on. This adds at most 1 second to the search.
- **Low Quality Fallback** - When 160p plays because the 360p backup failed, the player keeps 160p updated and rechecks 360p every 10 seconds instead of several times in a row.
- **Midroll Playback** - The faster switch added in 47.0.1 now works with low-quality backups of any size, not just 640x360. This can prevent a pause or a short skip at the start of a break.
- **Ad Break Timer** - The timer stays visible when a surrounding panel hides its overflow without cutting off the video.
- **Time Saved** - On live streams, Time Saved now grows while an ad passes, and only when ad-free video is playing. Before, an ad's full length was added as soon as it appeared, even if the screen stayed black or you left partway. Your existing total stays the same.

Changed

- **Shorter Setting Explanations** - The info pop-ups for Ad Spoofing, Low Quality Fallback and Ad Break Timer are about 40% shorter, with reworded translations in all 12 languages.

## [47.0.1] - 2026-12-21

Fixed

- **Midroll Playback** - When Twitch and the 360p backup agree on how much of the stream has played but their timestamps differ, the player can switch sooner. This can prevent a pause or a short skip at the start of a break.
- **HD Recovery** - After a slow first quality check, the player can detect ads on a backup sooner and move on to the next source.
- **Returning to HD** - While the player checks Twitch's stream, it can switch to a verified HD backup as soon as it is ready. A slow HD check still lets the 360p stream keep playing.

## [47.0.0] - 2026-12-21

Fixed

- **Returning After Ads** - If Twitch's stream overlaps video already played from the backup, the player can check once more for the next segment. This can shorten the wait on “Checking stream” without replaying video.
- **Returning to the Stream** - The player now tracks consecutive ad groups separately, even when they have the same number of ads or use different numbering. This helps prevent an early switch back to the stream.
- **Ad Order** - The player uses ad start times to identify the latest group when updates arrive late or ads are listed out of order.
- **Repeated Ad IDs** - When two ads share an ID but have conflicting details, the player waits for clearer evidence that the break has ended.
- **Backup Quality** - During ad breaks, the player tries compatible qualities at 360p or higher before falling back to a lower resolution.
- **Backup Playback** - If one quality fails to load, the player can try another on the same source. Once it finds a working quality, it skips the failed ones for 15 seconds.
- **Ad Counts and Time Saved** - When Twitch omits start times, each ad slot counts once per break. Slots labeled `1` and `01` count as one, and the same ad can count again in a later break.
- **Generate Log** - After a retry, the log now shows whether playback returned to Twitch's stream, stayed on the backup or continued with a silent hold.

## [46.0.1] - 2026-12-20

Added

- **Playback Timing Tests** - New automated tests measure how long the player waits for the stream when Twitch is slow or not responding. An update that makes those waits longer now fails its tests before release. Playback is unchanged from 46.0.0.

## [46.0.0] - 2026-12-20

Fixed

- **Ad Break Playback** - Ad breaks use the 44.1.0 playback handling again, after 45.0.0 stalled often in Chrome and Firefox. This removes the 45.0.0 Ad Filtering, Returning to the Stream, Backup Playback and Playback After Ads changes. The other 45.0.0 fixes stay.
- **Ad Counts and Time Saved** - If Twitch shifts the start of a short ad within the same slot, overlapping listings now count once, even across a player restart.

Added

- **Generate Log** - Break summaries show how often measured ads reused an ID, making differences between ad counts and completion reports easier to investigate.

## [45.0.0] - 2026-12-20

Fixed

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

## [44.1.0] - 2026-12-20

Fixed

- **Playback After Ads** - On some AVC streams, the player can request the next video segment one playlist update sooner. This helps prevent a short freeze when switching back from the backup.
- **Ad Break Timer** - “Returning to stream” now stays visible until playback advances steadily, including after a player rebuild. A few buffered frames from the backup no longer hide the timer too soon.
- **Player Rebuilds** - Duplicate requests to rebuild the player after an ad break no longer interrupt playback a second time. Generate Log now tracks when video starts moving again after the rebuild.
- **Ad Counts and Time Saved** - The extension now recognizes repeat listings of the same ad within a break when its start time disappears or shifts slightly. This helps prevent counting the ad and its duration twice.
- **Recovery Logs** - Generate Log no longer reports that ads are still present just because Twitch’s playlist is slow to update.

Added

- **Playback Diagnostics** - When the browser provides download timings, Generate Log shows how long the first new video segment took to load after the switch back to Twitch’s stream.
- **Quality Switches** - If playback stalls during a quality switch, Generate Log can show both resolutions and how much video was buffered just before the stall.

## [44.0.9] - 2026-12-19

Fixed

- **Ad Break Timer** - The timer shows “Checking stream” while the backup keeps playing and Twitch's stream is checked for ads. “Returning to stream” appears when the player switches back and clears when video starts moving again.
- **Playback After Ads** - If an AVC stream freezes with video buffered after a compatible switch, the player can try pausing and resuming once before rebuilding. A pause you choose still takes priority.
- **Player Rebuilds** - When the first playlist after a rebuild falls just short of the last video played, the extension can check for fresh video after half a second. The usual retry stays available if the stream hasn't advanced.

## [44.0.8] - 2026-12-19

Fixed

- **Ad Report Retries** - If several reports fail at once, the retry keeps the end-of-break event with the correct ad. Missing ad details no longer use up the single retry.
- **Turning Off Ad Spoofing** - Turning it off cancels pending reports and clears queued retries while ad blocking stays active.
- **Streams Ending During Ads** - Ad Spoofing cancels pending reports when Twitch marks a stream as finished and ignores ads still listed in the final playlist.
- **Background Ad Downloads** - A stalled download now frees up the next request after 10 seconds, even if the first request never responds.

Added

- **Ad Spoofing Diagnostics** - Generate Log lists completed, failed, cancelled, timed-out and pending background downloads separately from Twitch’s replies to ad reports.

## [44.0.7] - 2026-12-19

Fixed

- **Ad Break Timer on Offline Channels** - The timer now disappears if the stream ends during an ad break.
- **Ad Spoofing Reports** - Overlapping requests for the same ad in one tab no longer send duplicate reports. Retries stop when the break ends.
- **Ad Spoofing Downloads** - Turning Ad Spoofing off immediately cancels its background download. While enabled, it skips unconfirmed segments and preload hints.
- **Ad Spoofing Log Privacy** - Ad report logs omit error text and playlist details that could contain private tokens.
- **Returning to the Stream** - When Twitch's elapsed times line up across a switch back from a backup, the player can request the next segment without waiting for another playlist update.
- **Playback After a Gap** - If Twitch pauses at a short gap after ads, playback can resume as soon as the player skips the gap. The extension checks for fresh video frames before deciding to reload.
- **Streams Ending During Ads** - When Twitch marks the stream as finished, the extension stops looking for backups and trying to restart playback.

Changed

- **Ad Break Timer After Ads** - When the last ad reaches the end time Twitch provides, the timer switches from “Ad break” to “Returning to stream” and keeps counting until the original stream returns.
- **Playback Diagnostics** - Generate Log shows whether each video segment around a stream switch finished loading, was cancelled or was still loading. This helps explain the short gaps some ad breaks start with.
- **Ad Spoofing Diagnostics** - Generate Log marks an ad report as accepted only when the reply includes a successful result for every event. Incomplete replies appear as unconfirmed, and late replies no longer change the results for another report.

## [44.0.6] - 2026-12-18

Fixed

- **Switching to a Backup** - If the first ad-free playlist is behind the stream, the player can check again after half a second to catch the next segment sooner.
- **Keeping 360p Playing** - When a 360p backup repeats the same last segment for two seconds, the player checks more often until fresh video arrives.
- **Returning to HD** - Signed-in viewers can get an earlier HD check during a midroll if the first HD option starts showing ads before it plays.
- **Skipping Buffer Gaps** - Playback recovery checks that the destination is still buffered and steps aside if Twitch has already started seeking or changed the video source.
- **Returning to the Original Stream** - Repeated copies of the same clean playlist no longer cost an extra check when the original stream resumes advancing.

Changed

- **Playback Diagnostics** - Generate Log keeps recording quality switches during long sessions. It shows when video reaches the requested resolution, when another switch comes first, and what was buffered during the longest later stall.

## [44.0.5] - 2026-12-18

Fixed

- **Returning to HD During Ads** - While 360p is playing, an HD source that showed ads can be checked again as soon as its wait ends. Time spent checking other sources no longer adds a second wait.
- **Switching to a Backup** - When an ad-free backup is just behind the stream, the player checks again sooner for fresh video without replaying earlier segments.
- **Returning to the Original Stream** - After a complete ad break, the first follow-up check can confirm progress against the last clean segment on the same stream. This can save one playlist update before playback returns.

Changed

- **Playback Timing in Generate Log** - Logs now separate segment requests, retries and HTTP response times from observed video progress after each switch. They also show the exact age of a cached playlist in milliseconds.
- **Clearer Playback Warnings** - Logs distinguish a return to a previously idle quality from a gap in the stream and group repeated copies of the same animation into one entry.

## [44.0.4] - 2026-12-18

Fixed

- **Keeping HD During Ad Breaks** - Routine checks no longer switch playback back to 360p after the HD quality you chose starts playing.
- **Choosing a Lower Quality** - Requests for the previous, higher quality no longer override your selection during a break.
- **Switching Frame Rates** - You can switch between 30 and 60 fps at the same resolution when both options are available.
- **Waiting for HD to Catch Up** - If the new quality trails the live stream, playback can continue at the current quality while the new one catches up.
- **Ads on Another Quality** - Ads found while checking a different quality no longer use up HD retries or interrupt a working ad-free stream.

## [44.0.3] - 2026-12-18

Fixed

- **Changing Quality During Ad Breaks** - A quality chosen during an ad break now applies while the break is still underway, so playback no longer stays at the earlier, lower quality. ([#137](https://github.com/GosuDRM/TTV-AB/issues/137))

## [44.0.2] - 2026-12-17

Fixed

- **HD at Startup** - Starting playback at 360p no longer cancels an HD check already underway, so an ad-free HD stream can take over sooner.
- **HD Retries During Ad Breaks** - Ads on a follow-up check of an alternate session no longer make the player wait longer before trying HD again.
- **Returning to the Original Stream** - Once the full ad break has ended, checks that confirmed the same Twitch stream was ad-free and advancing now count toward the return.
- **Short Freezes After Ads** - If playback freezes at the end of the buffer, time already spent frozen now counts toward recovery when video appears across a short gap.

Changed

- **Break History in Generate Log** - The summary now includes up to eight earlier breaks on the same stream, so a later break no longer hides a previous stall or skip.
- **Playback Diagnostics** - Logs now show when the player first reports advancing video during a break, what the player had buffered at the first stall or skip, and which media stayed muted. They also identify slow requests and distinguish returning to the tab from follow-up quality checks.

## [44.0.1] - 2026-12-17

Fixed

- **Partially Marked Ads** - When Twitch identifies only part of an ad, the rest stays blocked even if it is labeled as live video. Verified video from before the break can still play.
- **Back-to-Back Ads** - Removing a finished ad from the playlist no longer clears the warning that another ad has started.
- **Resuming Playback During a Break** - A replacement stream can take over as soon as two checks confirm new video. Older segments disappearing from the playlist no longer count as progress.
- **Black Screens at Startup** - On streams that cannot use the silent placeholder, a later retry can recover an earlier HD stream that has since become ad-free.
- **Returning to HD** - Overlapping player requests now share one 360p refresh and can both switch to HD as soon as it is ready.

Changed

- **Logs During a Break** - Generate Log now shows the last stream served during a break. When available, it also reports why the silent placeholder could not play and how many checks found ad-free video.

## [44.0.0] - 2026-12-17

Added

- **Live Status in Channel Details** - Live channels show how long they have been live. Offline channels show when they were last live. Both update every minute while the details are open, and a channel that goes live turns green without reopening.
- **Next Stream in Channel Details** - Offline channels show the streamer's own Twitch schedule when one is set, otherwise a prediction based on their streams from the past 7 days, with a countdown. Channels without a regular schedule say so.
- **All Channels in Statistics** - Top Channels can now expand into a scrollable list of every channel, with a filter to find one quickly. Each channel keeps its rank, and clicking one opens its details.

Fixed

- **Channel Details Theme** - The channel details now follow the default theme instead of always using the retro colors. The retro theme keeps its own look.
- **Channel Details in Other Languages** - The live status no longer overlaps the channel name or rank, and labels, numbers and long channel names shrink to fit instead of wrapping or spilling out of their tiles in all 12 languages.

## [43.0.0] - 2026-12-17

Fixed

- **Black Screens During Ad Breaks** - If the player cannot use the silent placeholder during an ad break, it now rechecks earlier streams. It can confirm that ad-free video is advancing and resume playback without waiting for another player request. ([#136](https://github.com/GosuDRM/TTV-AB/issues/136))
- **HD During Ad Breaks** - A routine check no longer switches a working HD replacement to 360p while Twitch briefly offers fewer qualities. Choosing a lower quality still works.

Changed

- **Smoother Ad Breaks** - While HD replacements are being checked, the 360p replacement now refreshes after a quarter second instead of a full second, so playback is less likely to stall on slow connections.
- **Replacement Streams With Ads** - When the HD replacement and the earlier 360p replacement both get ads, signed-in viewers now try Twitch's picture-by-picture stream before making another signed-out request, so ad-free video can return sooner.
- **Returning to Full Quality** - After a break that needs a player reload, quality checks now start while Twitch is still loading the stream's quality list, so full quality comes back sooner.

## [42.0.1] - 2026-12-15

Fixed

- **Short Freezes at the Start of Ad Breaks** - When switching to the replacement stream leaves a gap of up to 2.5 seconds in the video, playback now skips over it within about 2 seconds instead of freezing for 3 seconds or more, also when Twitch's player has paused at the gap.

## [42.0.0] - 2026-12-14

Added

- **Channel Recordings During Ad Breaks** - When every replacement stream has ads, the player can switch to a public recording of the current stream and return to live video after the break. If the recording is missing or restricted to subscribers, playback waits for an ad-free live stream.
- **Resuming Video During Midrolls** - The player waits for new footage so you do not see the same video twice. The screen may stay black while the recording catches up.
- **Recording Checks** - The player checks the recording between searches for an ad-free live stream, even on slow connections. It skips recordings with ad markers or an incompatible video format.
- **Recording Links** - The player follows redirects when loading recorded video. If a link expires during a break, the player can request a new one after a minute.
- **Black Screen Explanations** - Debug logs now say whether the channel's recording was found, why it could not be used, and when the player is waiting for it to catch up.

Fixed

- **Returning From Ad Breaks** - After a break, the player no longer goes back to the ad-free replacement stream and reloads a second time when Twitch's stream still lists ads that already finished. Playback returns to full quality about 30 seconds sooner, and every quality option stays available.

Changed

- **Signed-Out Stream Requests** - Replacement streams requested signed out during an ad break no longer send a device ID.

## [41.0.2] - 2026-12-13

Fixed

- **Black Screens During Ad Breaks** - With Low Quality Fallback on, the player now rechecks earlier 360p streams that had ads. Playback can resume when two checks confirm that live video is advancing without ads.
- **Starting a Stream During Ads** - Even after a slow first search, the player keeps checking for live video while it waits to request new streams.
- **Long Midrolls** - The player now checks the first replacement stream from each source for up to two minutes. That stream can return to live video while newer streams are still showing ads.
- **HD Recovery** - The player no longer checks the same HD stream twice under different names. Once it confirms that HD is back, it tries that stream before starting another 360p search.

## [41.0.1] - 2026-12-13

Fixed

- **Old Ads After a Player Restart** - When Twitch lists the same ads again just after a restart, the player can recognize a completed break and check for the original stream sooner.
- **Backup Playback After a Restart** - If ad markers return just after playback resumes, the player now gives a compatible backup time to load before the request fails.
- **Repeated Video Segments** - When Twitch repeats the same playlist just after the switch back to the original stream, the player can keep its place without rejecting the update or replaying video.
- **Returning to the Original Stream** - The player now waits for the original video to line up with the backup before reporting a successful switch back without a reload.
- **HD Retries During Ad Breaks** - While all HD sources are temporarily unavailable, the 360p backup keeps refreshing. An empty search no longer delays the next HD check.
- **Generated Logs** - The latest break summary now includes interrupted attempts to return to the original stream. Debug logs also explain when the player cannot safely fill a gap while waiting for a backup.

## [41.0.0] - 2026-12-13

Fixed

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

## [40.0.0] - 2026-12-12

Fixed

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

## [39.0.0] - 2026-12-12

Fixed

- **Shorter Wait at the Start of a Midroll** - When every replacement stream has ads, a slow search could freeze playback. On compatible AVC streams, the player now gets a silent hold within one playlist update interval while the search continues.
- **No Pause During Repeat Searches** - With Low Quality Fallback on, checking all sources again could interrupt the silent hold for several seconds. The hold now keeps advancing while the player waits for a clean stream.
- **Fewer Freezes With Several Streams Open** - A background tab or an unfocused window could get stuck in a rapid play and pause loop. Switching tabs quickly no longer stacks up playback retries, and the player skips attempts to resume a crashed or stopped worker.
- **Black Screen After Switching Tabs** - If a stream that was playing goes blank while you are away or just after you return, the player can now rebuild it once after 12 seconds of confirmed failure in view.
- **Fewer Unnecessary Reloads After Ads** - When you return to a tab, the player checks for fresh video frames before deciding that playback has frozen.
- **Background Playback Across Small Gaps** - A stream that pauses itself at a short gap in buffered video can now skip past it while the tab is hidden, including just after a midroll.
- **Manual Pauses During Midrolls** - Pausing a stream no longer uses up attempts to find another replacement stream if playback stalls later.

## [38.0.0] - 2026-12-12

Fixed

- **Back to Live Video Sooner During Midrolls** - When every replacement stream has ads, playback can now resume on a stream that has returned to live video even while Twitch still lists its finished ads. Two checks must confirm that the live video is advancing.
- **Earlier Replacement Streams Rechecked** - If a new replacement stream gets ads of its own, the first stream from that source is still checked for up to a minute during the same midroll. This can shorten the black screen when the earlier stream's ads finish first.
- **Continued Checks Between Searches** - With Low Quality Fallback on, a slow search or an error from one source could leave the screen black after another source recovered. Playback now keeps checking those streams while it waits for the next search.
- **Safer Return to Live Video** - Playback waits for clear ad timing and a consistent sequence of live segments. Repeated segments and changes to previously listed video no longer count as progress.
- **Allowed Channels After a Reload** - Removing a channel from the list takes effect on the next stream load even if Twitch reuses the same playlist URL. Late responses from a previous channel can no longer let its ads through.
- **Allowed Channels After a Redirect** - If Twitch redirects a playlist, allowed channels can keep playing instead of showing a black screen.
- **Previews Recovery** - Previews can now use a verified replacement stream when Twitch includes extra parameters in a relative playlist URL.
- **Saved Stream Privacy** - Streams kept for a reload no longer save playback access tokens, signatures or playback session IDs. Expired entries are removed from the tab.
- **Turbo Mode Statistics** - Pending ad counts and Time Saved from before Turbo was enabled can no longer appear when you switch it off.

## [37.0.0] - 2026-12-11

Added

- **Ad-Free Streams Kept Across Reloads** - When you reload a Twitch tab and the stream starts with an ad break, the replacement streams from before the reload are now checked first, before asking Twitch for new ones. A stream requested during an ad break usually gets ads of its own, while one that was ad-free before the reload usually stays ad-free, so a reload more often keeps full quality instead of showing a black screen or 360p. Kept streams stay in that tab only, for up to 10 minutes after they were last used, and with Low Quality Fallback off a kept 360p stream is still only tried last.
- **Turbo Changes in Debug Logs** - Debug logs now record when Turbo is turned on or off while a Twitch tab is open, and note it when a page loads with Turbo on.

Fixed

- **Ad Break Timer Until the Stream Returns** - The Ad Break Timer now keeps counting until playback is back on Twitch's own stream. It no longer disappears after 90 seconds while a long ad break is still being blocked, or while the lower-quality replacement stream is still playing after the ads.
- **No Late Stream Switch Reports in Debug Logs** - The segment report for a switch to or from Twitch's stream is no longer written for a quality the player had stopped using long before, which made it appear many minutes after the real switch.
- **Accurate Segment Loads With Twitch's Picture-by-Picture Stream** - In the segment report, segments that Twitch's picture-by-picture player downloaded before your player was given them no longer count as loaded by your player.
- **No Meaningless Time Jump in the Clock Warning** - When the first playlist served is already ahead of your device's clock, debug logs no longer report a jump of millions of seconds.

## [36.0.2] - 2026-12-10

Added

- **Segment Loading After Stream Switches in Debug Logs** - After each switch to or from Twitch's own stream, debug logs now record whether the player requested and loaded each nearby video segment, to find the cause of the short freeze that can follow an ad break.

Fixed

- **Extra Wait When Returning to Twitch's Stream Removed** - The 36.0.1 change that waited for Twitch's next segment when returning to its stream after an ad break is undone. It did not stop the short freeze it was meant to fix and delayed the return by up to a few seconds, including after the player was rebuilt.
- **Replacement Stream Sooner at Midrolls on HEVC/AV1 Channels** - On channels that also offer HEVC or AV1, the first playlist request of a midroll now waits briefly for the replacement stream instead of failing at once, so the player gets it right away rather than about 2 seconds later on its retry.
- **No False Restart Log After Player Reloads** - Debug logs no longer report a video restart when the extension rebuilds the player after an ad break.

## [36.0.1] - 2026-12-10

Fixed

- **No More Freeze When Returning to Twitch's Stream** - After an ad break, the return to Twitch's own stream now waits for its next segment instead of reusing the replacement stream's last one, which could leave a 2-second hole in the video that froze playback for several seconds right after the break.
- **Skip Short Gaps While the Player Waits** - When the player stops at a short gap in its buffer after an ad break, or pauses there on its own, the video now skips the gap after about a second instead of waiting until the player moves on by itself.
- **Freezes After Ad Breaks Shown in Debug Logs** - The ad break rebuffering summary now counts time the video spent frozen while the player had paused it on its own, which it reported as no rebuffering before.
- **Fresh Replacement Stream Sooner When the Pre-Break Stream Gets Ads** - When the replacement stream opened before a midroll looks ad-free at first and then gets ads, a new signed-out stream is now requested right away instead of up to about 20 seconds later.

## [36.0.0] - 2026-12-10

Added

- **Mobile Feed Stream During Ad Breaks** - When the mobile web replacement stream has ads, also try the stream Twitch's mobile app uses for its discovery feed, requested as a separate signed-out viewer, for one more chance at a full-quality stream without ads before the 360p fallback or a black screen.
- **More Ad Break Details in Debug Logs** - After an ad break, record for each rejected replacement stream how old it was, whether it carried real ads or only ad markers, what Twitch's token and server said about ads, and whether it came from the same Twitch server group as your player, without recording where that server is. Also record how Twitch's own picture-by-picture stream was requested, which ad details Twitch listed, and whether another quality of a held replacement stream was free of ads.

Changed

- **Separate Playback Session for Every Replacement Stream** - Every replacement stream requested during an ad break now gets its own playback session instead of sharing your player's, and its request no longer carries your player's session, so Twitch is less likely to give it your player's ads.
- **Signed-Out Streams for Signed-Out Viewers** - When you are not signed in, replacement streams during an ad break are now also requested as a separate viewer instead of looking like your own player, and a replacement stream is opened before likely midrolls. If Twitch refuses those requests, TTV AB asks the usual way.
- **New Signed-Out Viewer for Each Ad Break** - Signed-out replacement streams now use a new viewer identity for each ad break, the stream opened before a likely midroll gets one of its own, and replacement streams kept from an earlier break are requested again instead of reused, so ads given to one break's streams do not follow them into the next.
- **Faster Return After the Ad Break Ends** - When every replacement stream has ads, TTV AB now searches again as soon as the last ad of Twitch's announced ad break ends, even right after a replacement stream got ads, instead of waiting up to 8 more seconds.

## [35.0.2] - 2026-12-10

Fixed

- **Replacement Stream Ready Before Midrolls Now Used** - The signed-out replacement stream opened before a midroll is now tried first even when a replacement stream from an earlier ad break is still kept. Before, it was skipped after any earlier break, and the older stream could carry the midroll, delaying full quality by several seconds.
- **Fresh Replacement Streams in Each Ad Break** - When you are signed in, a replacement stream kept from an earlier ad break is no longer reused if it was requested with your login. A new signed-out stream is requested instead, because the older stream can carry the new break's ads. Twitch's picture-by-picture stream is also tried before a 360p stream kept from an earlier break.

## [35.0.1] - 2026-12-10

Added

- **Signed-Out Streams First** - When you are signed in, every replacement stream during an ad break is now requested the way a signed-out viewer would, instead of only as a last try, because Twitch can put your account's ads on every stream requested with your login. When Twitch refuses those requests, such as on subscriber-only channels, TTV AB asks with your login instead.
- **Replacement Stream Ready Before Midrolls** - When Twitch's player prepares its small picture-by-picture view, which usually happens a few seconds before a midroll, open one signed-out replacement stream ahead of the break and try it first when the break starts. A stream opened during a break gets its own ads, so this is a chance at one that does not.
- **Replacement Stream Ads in Debug Logs** - After an ad break, record which ad each rejected replacement stream was showing, how long its ad break was, and when it started compared with Twitch's own stream. This shows whether replacement streams share the break or get ads of their own.

Fixed

- **Fewer Requests When Every Stream Has Ads** - When every replacement stream has ads, searches for a new one no longer run back to back, which sent hundreds of requests a minute to Twitch. An ad-free stream may be found up to a few seconds later.

## [35.0.0] - 2026-12-09

Added

- **Signed-Out Streams During Ad Breaks** - When you are signed in and Twitch puts the same ads on every usual replacement stream, also try a full-quality stream requested the way a signed-out viewer would, without your account, for another chance at an ad-free stream before the 360p fallback or a black screen. It is tried after the iOS and PS5 streams, so nothing changes until those have ads too.
- **Sign-In State in Debug Logs** - Record whether you are signed in to Twitch, which shows whether the replacement streams during an ad break could be tied to your account.

Fixed

- **Allowed Channels in Debug Logs** - Debug logs now show how many channels allow ads and whether the open channel is one of them, instead of always reading 0.

## [34.0.1] - 2026-12-09

Added

- **Video Restarts in Debug Logs** - Record when the video jumps back to an earlier point, such as when Twitch's player restarts the stream, with how far it had played, whether the video source changed, and whether an ad break was running. This helps trace audio desync or a black screen that happens without an ad break.
- **More Ad Server Requests in Debug Logs** - Record requests to other Twitch and Amazon ad server addresses, at most once every 10 minutes per address and without private details, and note the kind of answer each ad server gave. This shows when Twitch starts fetching ads from a new address.

## [34.0.0] - 2026-12-08

Added

- **iOS and PS5 Streams During Ad Breaks** - When Twitch puts ads on the usual replacement streams, also try the streams Twitch sends its iOS and PlayStation 5 apps, in prerolls and midrolls, for another chance at an ad-free stream before the 360p fallback or a black screen. Checking them adds under a second on most connections before the other replacement streams are tried.

Fixed

- **Smoother Switching When Twitch's Stream Runs Ahead** - When Twitch's own stream is dated well ahead of the replacement streams, switching between them now accounts for the difference. The video no longer freezes for several seconds when an ad break starts, and the rebuilt player after a break no longer stops and restarts with a new ad.

## [33.0.1] - 2026-12-07

Fixed

- **Delayed Picture-by-Picture Streams** - Keep the newer stream Twitch loaded for its small player when an older request finishes later, so a delayed response cannot replace an available ad-free fallback.
- **Picture-by-Picture Streams After Redirects** - Use the new stream address when Twitch moves its small player's stream, and keep it available if an older address stops working.

## [33.0.0] - 2026-12-06

Added

- **Twitch's Own Picture-by-Picture Stream Before a Black Screen** - When Twitch puts ads on every replacement stream during an ad break, the stream Twitch already loaded for its small picture-by-picture player is tried first at 360p. It needs no new stream from Twitch, so it also works when you are not signed in. It follows the Low Quality Fallback setting and is only used while it has no ads. If Twitch closes that stream, it is not checked again until Twitch's player loads a new one.

Fixed

- **Picture-by-Picture Ads Kept Separate After a Redirect** - When Twitch sends the small picture-by-picture player's stream through a redirect, its ads no longer start or lengthen the ad break on the main stream.

## [32.0.0] - 2026-12-06

Added

- **Black Screen Checks in Debug Logs** - After an ad break with a black screen, log how often the replacement streams with ads were checked again, how many checks found them ad-free, and which stream then played.

Changed

- **Back to Video Sooner When Every Stream Has Ads** - When Twitch puts ads on every replacement stream during an ad break, the streams it already sent are checked again while the screen is black, and playback switches back to one as soon as its ad is over, instead of only waiting for new streams. This works with Low Quality Fallback on or off and asks Twitch for no extra streams.
- **Tests Closer to Real Twitch Playlists** - The tests for skipping a finished ad that Twitch still lists now use the header lines Twitch really sends and check that Twitch's own stream tags are kept, and a test helper no longer offers an option that never worked.

Fixed

- **Picture-by-Picture Ads Kept Separate** - When Twitch's small picture-by-picture player shows ads, they no longer start or lengthen the ad break on the main stream, count as blocked ads, add to Time Saved, or get ad reports. The small player waits while its stream has ads, and the main stream returns to Twitch's stream on time.
- **Ad Spoofing Off From the Start** - With Ad Spoofing turned off, nothing is sent to Twitch while a page is still loading your settings.
- **Lost Ad Reports Sent Again** - With Ad Spoofing on, a report that never reached Twitch or hit a Twitch server error is sent once more. Reports Twitch rejects are not repeated.
- **Stalled Ad Downloads No Longer Block the Next** - With Ad Spoofing on, an ad download that stalls for 10 seconds is dropped so the next one can start.
- **Clearer Ad Report Logs** - Debug logs for ad reports now say whether the black screen, a replacement stream or Twitch's stream was playing.

## [31.0.1] - 2026-12-05

Added

- **More Full-Quality Streams During Ad Breaks** - When Twitch puts ads on the usual full-quality replacement stream, try the streams Twitch uses for its channel page player and the creator dashboard next, so more ad breaks stay in full quality instead of dropping to the 360p fallback or a black screen. Thanks [@ersefx](https://github.com/ersefx) ([#119](https://github.com/GosuDRM/TTV-AB/pull/119)).

Changed

- **Clearer Setting Explanations** - The info pop-ups for Ad Spoofing, Low Quality Fallback, Ad Break Timer and Turbo Mode are shorter and easier to understand, in all 12 languages.

Fixed

- **Allowed Channels Status Matches the Stream** - After you add or remove a channel, the popup keeps saying the tab needs a reload until it does, even after you close and reopen it, instead of showing the new setting as already active.

## [31.0.0] - 2026-12-05

Added

- **Android App Stream During Ad Breaks When Signed In** - When Twitch puts ads on the usual replacement streams during an ad break and you are signed in to Twitch, try the full-quality stream Twitch sends its Android app and switch to it when it is ad-free, instead of staying on the 360p fallback or a black screen.
- **Picture-by-Picture Stream Instead of a Black Screen When Signed In** - When you are signed in to Twitch and Twitch puts ads on every replacement stream, including the 360p fallback, try the stream Twitch plays in its small picture-by-picture player beside ads and show it at 360p instead of a black screen. It follows the Low Quality Fallback setting and switches to full quality as soon as a full-quality stream is ad-free. Thanks [@ersefx](https://github.com/ersefx) for finding it.
- **Picture-by-Picture Stream in Debug Logs** - After each ad break, log whether the stream Twitch plays in its small picture-by-picture player beside ads stayed ad-free, and at what quality. This shows whether that stream could replace the black screen when Twitch puts ads on every ad-free replacement stream.

Fixed

- **Ad Break Timer While Scrolling** - The Ad Break Timer stays on the stream instead of covering Twitch's top bar when you scroll down a channel page, and follows the stream right away when you scroll or resize the window.
- **Building on Windows** - `npm run build` works on Windows again instead of failing while it prepares the playback worker. Thanks [@ersefx](https://github.com/ersefx) ([#117](https://github.com/GosuDRM/TTV-AB/pull/117)).

## [30.0.1] - 2026-12-05

Fixed

- **Black Screen Coming Back After Ads** - When Twitch puts ads on every ad-free replacement stream, returning to your stream after the ad no longer starts a new Twitch session that can get another ad right away, which could keep the screen black for several ads in a row. The stream continues on the session that already finished its ad.

## [30.0.0] - 2026-12-04

Fixed

- **Shorter Black Screen After Ads** - When Twitch also puts ads on every ad-free replacement stream, return to the stream as soon as Twitch starts sending it again after the last ad of the break, instead of waiting about 30 seconds more until Twitch stops listing the finished ad. This includes channels Twitch delivers as fragmented MP4 video.
- **Sooner Return to Full Quality After Ads** - When an ad-free replacement stream, such as the 360p fallback, plays during an ad break, switch back to your normal stream about 30 seconds sooner after the last ad instead of waiting for Twitch to stop listing the finished ad.

Changed

- **Ad Breaks If Twitch Renames Its Ads** - Recognize Twitch's ads by their type as well as their name, so an ad break still waits for every ad, Ad Spoofing still reports each ad, and Time Saved still counts them if Twitch changes how it names its ads.

## [29.0.3] - 2026-12-04

Fixed

- **Tab Freezes While Watching Several Streams** - Stop a stream window that is not in focus from restarting playback again and again right after an ad break, which could freeze the tab when you watch more than one stream at a time.

## [29.0.2] - 2026-12-04

Changed

- **Full-Quality Stream During Start-of-Stream Ads** - When Twitch puts ads on the usual replacement streams during the ads that play as you open a stream, try one more full-quality stream that Twitch usually leaves ad-free, and play it instead of the 360p fallback or a black screen, with Low Quality Fallback on or off. This replaces the extra 360p fallback from 29.0.1, which Twitch gave ads as often as embedded players.

## [29.0.1] - 2026-12-03

Added

- **Another 360p Fallback During Ad Breaks** - When Twitch also puts ads on the 360p fallback stream, try the stream Twitch uses for its small picture-by-picture player beside ads, and play it instead of a black screen when it is ad-free. It follows the Low Quality Fallback setting and returns to full quality the same way as the 360p fallback.

## [29.0.0] - 2026-12-02

Added

- **Channel Whitelist** - Whitelist the channels you want to support so their Twitch ads play normally while ads stay blocked everywhere else. Open Allowed Channels in the popup to whitelist the channel you are watching with one switch, or add channels by name or twitch.tv link, then filter, remove, or undo a removal. The whitelist opens beside the popup and is saved only on this device. A change to the channel you are watching applies when its stream reloads, and the popup offers a button to reload the tab.
- **Whitelist in Debug Logs** - Show in debug logs how many channels are whitelisted and whether each tab's channel is one of them, so ads playing on a whitelisted channel are not mistaken for a blocking problem.
- **Supporters List** - Click the heart in the popup to see the people who support TTV AB on Ko-fi, ranked by their support with a crown on the top supporter. The list opens beside the popup, shows names only, and its button opens the Ko-fi page as the heart did before. The list is built into the extension, so it makes no extra requests and updates with each release.

Changed

- **Compact Turbo Mode Card** - Fit Turbo Mode on one row so the whole popup, including the language selector, fits without scrolling.
- **Offline Channel Status** - Show an offline channel in its statistics card as a still red line with an Offline label, instead of a red heartbeat that looked the same as a live channel's.

## [28.0.2] - 2026-11-28

Fixed

- **Stream Interruptions After a Player Error** - Keep the stream playing when Twitch's player reports an error but keeps working, instead of restarting the player about a second later and interrupting the stream.
- **Recovery After a Player Crash** - Keep trying to restart Twitch's player while it still responds after a crash, instead of giving up after the first try, and stop waiting once it no longer responds, so a stopped stream is handled in about 20 seconds instead of over a minute.
- **Ad Breaks After a Player Stops Responding** - Resume full ad break handling when Twitch's player answers again after it stopped responding for a while, instead of ignoring it for the rest of the visit.
- **Slow Ad-Free Stream Searches After a Player Error** - Search for ad-free replacement streams at normal speed after Twitch's player reports an error, instead of waiting 5 seconds on every request to Twitch.

Added

- **Automatic Refresh When Playback Cannot Recover** - Refresh the tab after a 5-second countdown you can cancel when Twitch's player has stopped and cannot be restarted, instead of showing a notice for 3 seconds and leaving the stream stopped. The countdown waits while you type in chat, pause, or use picture-in-picture, stops if the stream recovers on its own, and runs at most once per tab every 10 minutes.

Changed

- **Development Tools** - Update Biome to 2.6.9 for formatting and linting, and stop using Knip for unused-code checks.

## [28.0.1] - 2026-11-26

Added

- **Update Notice** - The Stable label next to the version changes to Update available when your browser's add-on store has a newer version, and clicking it explains how to get it. The popup checks at most once an hour, and only while it is open.
- **Debug Logs From Before a Refresh** - Include the last saved log details from before you refreshed a Twitch tab, so a problem that made you refresh can still be traced.
- **Video Error Details** - Record in debug logs the video error the browser reports, such as error 4000, with its message, even after Twitch's player clears it.
- **Current Stream Summary** - Show in debug logs whether each tab is playing Twitch's stream, an ad-free replacement, or the silent hold, along with the stream's format and qualities.
- **Playback Diagnostics** - Record in debug logs when the browser refuses to start playback and when a stream request fails shortly after an ad break.

Changed

- **Longer Logs for Frozen Tabs** - Keep about four times as many log entries for a tab that stops responding, and say clearly when older entries were not saved.
- **Shorter Debug Logs** - Record one line per search for an ad-free replacement stream instead of several lines for every stream checked, so logs reach further back.
- **Exact Browser Version** - Show the browser's full version in debug logs and bug reports instead of the shortened one Chromium browsers report, and recognize Brave even when it presents itself as Chrome.

## [28.0.0] - 2026-11-26

Fixed

- **Error 4000 During Ad Breaks in Chromium Browsers** - Show the short silent hold when no ad-free replacement stream is ready, in Chrome, Edge, Brave, and other Chromium browsers on channels Twitch delivers as fragmented MP4 video, instead of stopping playback with a player error, such as error 4000, until the ads ended, even after refreshing the page. ([#107](https://github.com/GosuDRM/TTV-AB/issues/107))
- **Ad Breaks After a Background Tab Slowdown** - Resume full ad break handling when Twitch's player was wrongly treated as stopped while its tab was in the background but kept playing, instead of ignoring it for the rest of the visit, which slowed every search for an ad-free stream by several seconds. ([#106](https://github.com/GosuDRM/TTV-AB/issues/106))
- **Stream Shrinking During Some Ads** - Stop Twitch from starting ads that shrink the stream into a corner beside a blank ad area, so the stream stays full size and keeps playing. ([#108](https://github.com/GosuDRM/TTV-AB/issues/108))
- **Extra Requests at the Start of Some Ad Breaks** - Wait the usual retry delay before checking every ad-free replacement stream again when none was found at the start of a break, instead of repeating the whole check right away, which doubled the requests to Twitch.

Added

- **Post-Ad Rebuild Diagnostics** - Record in debug logs, before each extra player rebuild after an ad break, the state of the video and when the stream last delivered new data, to help track down tabs that freeze after a break.
- **Background Tab Diagnostics** - Record in debug logs when a tab comes back into view during an ad break after its player stopped receiving the stream while hidden, to help track down breaks that stay black in background tabs.

## [27.0.2] - 2026-11-20

Added

- **Bottom Promotion Banners** - Hide the promotion banners Twitch shows along the bottom of the page, such as the GTA VI banner, and the GTA VI animation that crosses the bottom of the screen every 10 to 30 minutes, while ad blocking is on. Terms of service and cookie prompts stay visible.

## [27.0.1] - 2026-11-19

Fixed

- **Ad Break Checks After a Player Error** - Give Twitch's player the stream access type it missed when it keeps playing after an internal error, so its checks for the end of an ad break match the stream instead of using an older or default type.
- **HD Replacement Diagnostics** - Say in debug logs that an ad-free HD replacement stream could not join through a low-latency segment, instead of saying it listed none when it did.
- **Low Quality After Some Ad Breaks** - Keep all of the stream's qualities when Twitch's small picture-by-picture player next to an ad loads before the main player, instead of restoring the stream after the break with only 360p and 160p available, which left it at 360p.
- **Failed Stream Requests During Ad Breaks** - Keep the player on the ad-free replacement stream when it asks for an update before the replacement has a new segment, instead of failing that request.

Added

- **Ad Break Diagnostics** - Record in debug logs the first stream request that fails or is cancelled during each ad break, and how many of Twitch's ad-marked playlists and rejected HD replacement streams contained actual ad segments, to help track down breaks that stay at low quality.

Changed

- **Consistent Stream Switching Rules** - Keep each timing rule for switching between Twitch's stream and the ad-free replacement stream in one place, so a future update cannot change one use of it and miss another. Playback is unchanged.
- **Consistent Channel Statistics** - Check during every build that the popup and the extension count channel statistics the same way, so a future update cannot make the popup's channel list disagree with saved statistics.

## [27.0.0] - 2026-11-19

Fixed

- **Audio Delay After Ad Breaks on HEVC and AV1 Streams** - Return to the stream without pausing and resuming the player when the ad-free replacement uses the same HEVC or AV1 video format and quality as the stream, instead of restarting playback at the end of the break, which could leave the audio playing behind the video. ([#101](https://github.com/GosuDRM/TTV-AB/issues/101))
- **Ad Blocking After a Player Error** - Keep handling ad breaks and recording debug logs when Twitch's player recovers on its own after an internal error, instead of leaving the stream without ad break recovery for the rest of the visit. ([#103](https://github.com/GosuDRM/TTV-AB/issues/103))

Added

- **HD Replacement Diagnostics** - Record in debug logs why an ad-free HD replacement stream could not take over from the low-quality bridge, how far behind it was, and how far each stream's clock runs ahead, to help track down breaks that stay at low quality after the ads end. ([#102](https://github.com/GosuDRM/TTV-AB/issues/102))

## [26.0.3] - 2026-11-06

Fixed

- **Brief Restart When Ad Breaks End** - Return to the stream without pausing and resuming the player when the ad-free replacement already matches the stream's quality, instead of a short restart at the end of every break with Low Quality Fallback off.
- **Picture-by-Picture Player During Ads** - Leave Twitch's small picture-by-picture player on its own stream, so it no longer loads a second 1080p stream or disrupts the main player's ad-free replacement.
- **Freeze at a Missing Segment** - Skip a hole of up to two and a half seconds in the buffered video after about a second of frozen video outside ad breaks, instead of staying frozen for several seconds.

## [26.0.2] - 2026-11-04

Fixed

- **Freeze at the Start of Some Ad Breaks** - Switch to the ad-free replacement stream as soon as it is found when it starts slightly behind the stream, skipping ahead up to about a second and a half instead of freezing for several seconds while waiting for it to catch up.
- **Shorter Replays When Switching Streams** - Repeat at most half a second of already watched video when switching to or from the ad-free replacement stream, instead of up to a second.
- **Freeze at Small Gaps During Ad Breaks** - Skip a gap of up to a second in the buffered video after about a second of frozen video during an ad break, instead of staying frozen for about 3 seconds.

## [26.0.1] - 2026-10-30

Fixed

- **Brief Freeze When Ads End** - End ad breaks without reloading the player on channels Twitch delivers as fragmented MP4 video, instead of a second of no video at the end of every break.
- **Ad Break Start on More Channels** - Keep the stream moving at the start of an ad break on channels Twitch delivers as fragmented MP4 video, with a short silent hold when the ad-free replacement stream is not ready yet, instead of risking a stall or black screen.

Changed

- **Faster HD During Ad Breaks** - Switch from the low-quality bridge to the HD replacement stream about 8 seconds into a break instead of about 17, while still letting the bridge buffer for its full 8 seconds first.
- **Ad Break Diagnostics** - Record in debug logs how long the player took to show video again after a reload at the end of a break, keep Twitch's second player apart from the main player in stream switch details, and log the stream's clock lead only when it changes.

## [26.0.0] - 2026-10-29

Fixed

- **Video Ads Beside the Stream** - Keep a blocked video ad beside the stream hidden and muted while the stream player is briefly unavailable, such as during a player restart, instead of showing it with sound for a moment and counting it twice.
- **Generate Log for Frozen Tabs in Firefox** - Include a frozen Twitch tab's last saved debug log details when you opened the channel from elsewhere on Twitch, instead of leaving its section empty.
- **Ad Break Timer After the Ads End** - Hide the Ad Break Timer once the ads in a break are over, instead of counting for as long as the ad-free replacement stream is kept, and show it again if more ads arrive in the same break.
- **Blocked Ad Count Updates** - Update the blocked ad count and toolbar badge right after an ad is blocked, instead of up to 5 seconds later when watch time was being saved at the same moment.
- **Ad Spoofing for Extra Ad Markers** - Keep skipping ad markers beyond an ad break's declared ad count, instead of reporting them on the next playlist update.
- **Player Updates After a Failed Message** - Keep sending ad blocking updates to the player after one update cannot be delivered, instead of stopping all later updates until the player restarts.
- **Saving Statistics Under Load** - Keep confirming saved statistics while the extension is busy, instead of rechecking them on every later save for up to 3 days.
- **Ad Progress in Long Sessions** - Keep ad progress for at most 32 streams, so long sessions with many banner and preview players stop accumulating it.
- **Debug Log Snapshots During Ad Recovery** - Save a snapshot only when post-ad recovery moves to a new step and include that step's log line, instead of saving repeated snapshots without the newest line.
- **Restart Message for Streams Already Playing** - Record in debug logs whether the one-time player restart for a stream that was already playing was accepted, instead of always reporting a restart.

Added

- **Stream Return Diagnostics** - Record in debug logs why the stream stays on the ad-free replacement after an ad break, to help track down breaks where returning to the stream takes several minutes.

Changed

- **Less Work on Twitch Pages** - Look up the stream player less often: not when the stream's own video starts playing or changes volume, and once instead of twice per playback check.

## [25.0.4] - 2026-10-26

Changed

- **Client-Side Ad Request Details** - Record in debug logs the format of each client-side ad request, whether it came from the home page, and whether Twitch's ad server answered or the request was stopped first.

## [25.0.3] - 2026-10-26

Added

- **Client-Side Ad Diagnostics** - Record in debug logs when Twitch announces or requests an ad that plays as a separate video beside the stream, and when an unrecognized video starts playing next to it, so any change in how Twitch delivers these ads shows up in logs. ([#98](https://github.com/GosuDRM/TTV-AB/issues/98))

## [25.0.2] - 2026-10-26

Fixed

- **Streams Already Playing When You Install** - Restart the player once, without refreshing the tab, so ads are blocked on a stream that was already playing when you installed the extension. In Chrome, the extension now also starts in Twitch tabs that were already open. If the restart does not take effect, the refresh prompt still appears.
- **Welcome Message in Background Tabs** - Show the welcome message once the Twitch tab is visible, instead of showing and hiding it while you were on another tab.
- **Generate Log in Long Sessions** - Keep the error and ad break entries saved from trimmed history in Generate Log, instead of dropping them once a long session filled the log.
- **Repeated Player Errors** - Save a diagnostic snapshot when a player error adds new details, instead of on every repeat of the same error.
- **Generate Log During Ad Recovery** - Keep a tab's playback details in Generate Log when its post-ad recovery details cannot be read, instead of leaving all of them out.

Added

- **Ad Break Buffering Diagnostics** - Record in debug logs how often and when the stream buffers during each ad break and while it returns to the stream, to help track down buffering during some ad breaks.

## [25.0.1] - 2026-10-24

Fixed

- **Player Stopping After Some Ad Breaks** - Accept the stream when Twitch renumbers it after an ad break, instead of rejecting it until the player stopped with a network error. ([#96](https://github.com/GosuDRM/TTV-AB/issues/96))

Added

- **Black Screen Diagnostics** - Record in debug logs when the stream's timing runs ahead of your clock, to help track down a black screen during some ad breaks.

## [25.0.0] - 2026-10-23

Fixed

- **Leaving Clip Pages** - Stop restarting the stream after you leave a clip page when the next page's player is already set up for ad blocking.
- **Slow Loading With Saved Statistics** - Send statistics saved by earlier tabs without rereading all of them for each entry, so Twitch tabs with a backlog of saved statistics no longer stall while loading.
- **Settings at Browser Startup** - Use your saved settings as soon as the browser provides them, even when that takes more than a second, instead of running with default settings for 30 seconds or more.
- **Going Offline During Ad Breaks** - Wait for your connection to return before fixing a stalled stream during an ad break, instead of using up the limited player reloads and backup stream retries while offline.
- **Featured Stream After Picture-in-Picture** - Keep counting and recovering from ads on the homepage's featured stream after you close picture-in-picture for another channel. They were ignored until you opened another page.
- **Less Background Activity** - Stop waking the extension every time a page loads or changes in any tab, so it uses less CPU and battery while you browse other sites.
- **Ad Pod Completion Reports** - Report an ad pod as watched when a replacement player or a restarted ad break reports its last ad, instead of leaving the pod unfinished because earlier ads were reported before.
- **Missed Ad Counts at Startup** - Keep blocked ads, ad durations, and crash diagnostics that a Twitch tab reports while the extension is still connecting to it. They could be lost when the page was busy loading.
- **Statistics After an Extension Update** - Save statistics from Twitch tabs left open through an update every 15 minutes and when the tab closes, instead of every minute, so long sessions no longer push out older saved watch time.
- **Ad Count Badge After Restart** - Show the blocked-ad count on the toolbar icon as soon as the browser starts, instead of leaving it blank until you open Twitch or the popup.
- **Resetting Statistics While Busy** - Reset statistics even while many statistic updates are waiting to be saved, instead of failing with a "busy" error.
- **Channel Statistics for Unusual Events** - Count blocked ads and ad durations for the channel you are watching when an event carries an unreadable channel name, instead of leaving them out of channel statistics and Time Saved.
- **Limit on Saved Ad Counts** - Ignore implausibly large blocked-ad counts in a single update, so a damaged saved entry cannot inflate your totals.
- **Watch Time From Older Saves** - Leave out watch time from older saved statistics without playback timing when it was recorded before Turbo Mode was turned off or statistics were reset.
- **Generate Log on a Slow Tab** - Keep a Twitch tab connected when it takes too long to answer Generate Log, so its statistics and setting changes keep arriving afterward.
- **Pop-ups Over the Recovery Notice** - Wait to show pop-ups in the corner of the Twitch page while the playback recovery notice is on screen, instead of covering it.
- **Setting Change Confirmation** - Always show the short Active or Inactive confirmation after changing a setting, which some browsers skipped.
- **Steady Channel Details** - Keep the channel details window steady while a stream plays, instead of restarting its counters and share bar from zero about once a minute.
- **Reset Dialog While Resetting** - Keep the reset dialog open until the reset finishes, so a failure message is always shown.
- **Statistics Export Errors** - Show "Export failed" on the Export button when statistics cannot be read, instead of doing nothing.
- **Focus in Statistics** - Keep focus on the same channel and keep chart tooltips open when statistics update.
- **Dialog Navigation** - Keep Tab focus inside the reset, debug log, and channel dialogs.
- **Channel Avatar Cache** - Keep every channel's saved avatar when you open two channels in quick succession.
- **Welcome Message After a Quick Reload** - Show the welcome message after installing even when you reload Twitch within two seconds, instead of skipping it.
- **Ad Break Timer Position** - Line the Ad Break Timer up with the video's right edge when the page shows a scrollbar.
- **Private Details in Debug Logs** - Hide more private details in generated logs, so a shared log stays private.
- **Debug Log Memory** - Limit how much memory the debug log uses in a Twitch tab when it records many long lines.
- **Generate Log on Cancelled Navigation** - Keep collecting logs from a tab when leaving the page is cancelled.
- **Generate Log Snapshot Order** - Keep the newest diagnostic snapshot when browser storage answers slowly, instead of letting an older one overwrite it.
- **Debug Log Errors During Recovery** - Stop logging cancelled stream requests as errors while TTV AB protects playback after its player recovery runs out, so Generate Log keeps the real errors and ad break history.
- **Quieter Debug Log During Ad Breaks** - Log a missing fresh backup or an ad break with nothing left to play once per ad break instead of every few seconds, and log a failed backup lookup as a warning instead of an error, so Generate Log keeps more of the ad break history.
- **Escape on the Debug Log Page** - Stop pressing Escape on the debug log page from causing an error.

## [24.0.2] - 2026-10-22

Fixed

- **Older Chromium Browsers** - Block installation in Chrome, Edge, and other Chromium-based browsers older than version 111, where ads cannot be blocked. It used to install there and look like it was working.
- **Yandex Browser in Reports** - Name Yandex Browser in debug logs and new bug reports instead of listing it as Chromium.
- **Pop-ups in Embedded Players** - Show the welcome message and achievement pop-ups only on Twitch itself, not inside Twitch players embedded on other websites, where they covered most of the video.
- **Refresh Notice in Fullscreen** - Show the refresh notice over the fullscreen player and start its 3-second countdown only once you can see it. Before, it stayed hidden behind fullscreen video and could disappear unseen.
- **Log Export Tab Message** - Stop showing "Could not open the log export tab" when the tab did open, in browsers where it has to be opened without the extension tabs API.
- **Language on Twitch** - Show the refresh notice and pop-ups on Twitch in the language you picked in the popup, instead of your browser's website language. In Auto mode they now pick the same language as the popup.
- **Simplified Chinese in Hong Kong and Macau** - Use Simplified Chinese when your browser asks for it with a Hong Kong or Macau region, instead of switching to Traditional Chinese.
- **Local Number Formats** - Show Time Saved, watch time, and channel share with your language's units and number style, for example "1 мин 30 с" instead of "1m 30s".
- **Ad Count in Turbo Mode** - Keep pop-ups on Twitch from showing how many ads were blocked while Turbo Mode is on, so your statistics stay paused and out of view.
- **Smoother Ad Break Timer** - Count the Ad Break Timer up exactly once per second, hide it within a second of the break ending, and update it right away when you return to the tab or switch fullscreen. It also stays visible while the stream is partly scrolled out of view.
- **Translation Wording** - Fix awkward or inconsistent wording in Chinese, French, German, Italian, Japanese, Korean, Portuguese, Russian, Spanish, and Ukrainian, including the store descriptions in French, German, Russian, and Ukrainian, and use the terms Twitch uses in Taiwan for Traditional Chinese.

Changed

- **Smaller Download** - Leave the readme, changelog, and documentation images out of the extension package, cutting its download size roughly in half.
- **Release Safety Checks** - Stop a release build when store text is too long, the popup points at missing files, page code could insert unsafe HTML or open links without isolation, or the package would include stray or system files, so these mistakes cannot reach a published version. The Firefox source archive now contains only files tracked in the repository.

Added

- **Translated Pop-ups** - Translate the welcome message, achievement pop-ups, and Ad Break Timer into all 12 supported languages, using the same achievement names as the popup.
- **Clearer Language Menu** - Show which language Auto picked, and show the Brazilian flag for Portuguese to match its Brazilian translation.
- **Turbo Mode Explanation** - Add an info button next to Turbo Mode that explains what it pauses and that ad blocking keeps working.

## [24.0.1] - 2026-10-22

Fixed

- **Background Tab CPU Usage** - Stop Twitch tabs opened in the background from using a full CPU core while Brave Shields blocks trackers and ads. Playback the browser has held back is no longer started early, which kept Twitch's player in a rapid play and pause loop until you viewed the tab. ([#94](https://github.com/GosuDRM/TTV-AB/issues/94))
- **Unopened Tabs Under Brave** - Treat Twitch tabs you have not opened yet as background tabs even when Brave Shields reports them as visible, so they are checked less often.
- **Black Screen at Ad Breaks** - Shorten the black screen at the start of ad breaks on streams whose timestamps run ahead of real time, and stop skipping or replaying part of the stream when switching to and from the backup. ([#92](https://github.com/GosuDRM/TTV-AB/issues/92))

Added

- **Timestamp Diagnostics** - Show in debug logs how far the timing was shifted to line up two Twitch sources whose timestamps disagree.

## [24.0.0] - 2026-10-21

Fixed

- **Side and Chat Video Ads** - Hide and mute Twitch's updated side and chat video ads even when they use a different video host or a custom label. ([#93](https://github.com/GosuDRM/TTV-AB/issues/93))
- **Leftover Ad Panels** - Collapse the surrounding panel and timer after a side or chat video ad is hidden, so an empty black panel does not cover the stream or chat.
- **Low Quality Fallback Logging** - Log disabling Low Quality Fallback as a setting change, so it no longer creates a misleading warning on the browser's extension Errors page.
- **Player Crash Recovery** - Attempt one automatic reload through a crashed player to restore the stream. If the player remains crashed, show the refresh notice without repeatedly reloading it.

Changed

- **Smaller Extension** - Remove code that never ran, including an unused player-type override that inspected every Twitch request, so pages load less code and Twitch requests skip a needless check.

## [23.0.2] - 2026-10-16

Fixed

- **Backup Search Outcome** - Finish a backup search with the backup a newer refresh just updated, and log it, instead of ending silently with no result when that refresh lands during the search.
- **Statistics After Extension Updates** - Stop retrying to save statistics, and filling the console with errors, in tabs left open during an update or reload. Those statistics are saved once you refresh the page.
- **Slow Backup Sources** - Give up on a backup source that does not answer within 8 seconds, cancel its requests, and check the next source, so one slow Twitch request no longer keeps an ad break on the silent hold.
- **Time Saved for More Ads** - Count ads that Twitch marks with an end time instead of a duration, so they are no longer missing from Time Saved.
- **Log Download Message** - Say that the debug log download started and where to find it, with a Save again button, in browsers that download the file directly, instead of claiming the file was saved.
- **Translated Log Errors** - Show debug log export errors in your language.
- **Leaving Recovery Mode** - Turn off the emergency playlist protection once playback works again, also after you switch channels, after a crash on a page without a stream, or when another script has wrapped the page's network requests, instead of keeping it on until you refresh the tab.
- **Recovery Notice** - Keep the refresh notice on screen until you come back to a background tab, and show it in your browser's language.

Added

- **Reduced Quality List Diagnostics** - Show how many qualities Twitch offered, the highest one, which Twitch player asked for them, and whether the page was visible when the full quality list is restored after Twitch sends a shorter one.
- **Return to Live Diagnostics** - Log when the stream returns after an ad break with a quick pause and resume, and why the smoother playlist return was not possible.
- **Backup Search Diagnostics** - Log why a backup search stopped early, and stop naming the previous break's backup as the one being replaced when a new break starts.
- **Time Saved Diagnostics** - Show how many ads each ad break added to Time Saved and for how long in the log, note ads Twitch did not give a usable duration, and log when Twitch declares two different durations for an ad.
- **Debug Log Details** - Record your operating system, which video codecs your browser can decode, your Ad Break Timer and Turbo settings, whether the extension can access twitch.tv, and your local time in debug logs, and explain why a Twitch tab could not be read.
- **Bug Report Form** - Open a new GitHub bug report with your version, browser, and operating system already filled in.
- **Recovery Status in Debug Logs** - Show the current recovery stage, how many of the three player restarts were used, and whether the emergency playlist protection is on.

Changed

- **Lighter Player Checks** - Skip plain page elements when looking for Twitch's player, so the regular playback checks use less CPU while you watch.
- **Long Time Saved Totals** - Show Time Saved in days, hours, minutes, and seconds once it passes a day.
- **Longer Debug Logs** - Keep the last 3,000 events per tab instead of 1,000, so a debug log covers more ad breaks.

## [23.0.1] - 2026-10-15

Fixed

- **Settings After Updates** - Keep your Low Quality Fallback and Ad Break Timer choices when TTV AB updates instead of resetting them with every release.
- **Setting Explanations** - Shorten and update the Ad Spoofing, Low Quality Fallback, and Ad Break Timer explanations in all 12 languages. Ad Spoofing now mentions the ad segment requests it controls, and Low Quality Fallback explains the one player restart after a break that ends at 360p and the slower start to breaks when it is off.
- **Explanation Scrolling** - Let every setting explanation scroll in a short popup so its Got it button stays reachable.
- **Keyboard Access** - Open the Ad Spoofing and Low Quality Fallback explanations from the keyboard with their names read in your language, close any explanation with Escape, and show a clear focus ring on the language selector and Got it buttons.
- **Reduced Motion** - Stop the Retro theme's description shimmer and theme dot pulse and the achievement toast's animations when your system asks for reduced motion.
- **Achievement Toast Flicker** - Stop the achievement toast from briefly reappearing just before it disappears.
- **Ukrainian Store Listing** - Fix a double space in the extension name and a misspelled word in the description.
- **Channel Ad Breaks** - Show a channel's real number of ad breaks in its details instead of a third of it.
- **New Channels in Statistics** - Keep new channels in your statistics once 100 channels are tracked, making room from the channels you have not watched for the longest time while always keeping your top five.
- **Statistics in Embedded Players** - Keep counting ads and watch time in Twitch players embedded on other sites when the browser blocks their site storage, instead of losing them.
- **VOD Watch Time** - Count watch time for VODs and credit blocked VOD ads to the channel that streamed them. TTV AB asks Twitch once which channel a VOD belongs to.
- **Delayed Statistics** - Record statistics delivered after a browser restart on the day they happened instead of the day they arrived.
- **Time Zone Changes** - Keep today's statistics when you move to an earlier time zone or your clock goes back.
- **Time Saved Display** - Show Time Saved in whole seconds.

Added

- **Low Quality Fallback Diagnostics** - Log once per ad break when Low Quality Fallback is off and the break is not identified as a preroll or midroll, which leaves the 360p fallback unavailable.
- **Individual Ads** - Count each blocked ad as well as each ad break, shown in a channel's details and the daily chart. Ads blocked before this update are not included.
- **Daily History** - Hover a day in the chart to see its ad breaks, ads, Time Saved, and watch time.
- **Reset Statistics** - Clear your counters, history, channel statistics, and achievements from the Statistics panel after confirming, without changing your settings.
- **Export Statistics** - Save your statistics as a JSON file from the Statistics panel.

Changed

- **Retro Colors** - Show Time Saved in light orange, and the Status text in light green when active and gray when inactive, in the Retro theme.
- **Last 7 Days** - Show the last 7 days in the chart instead of starting over every Monday, and leave today out of the daily average since the day is not over.
- **Fewer Statistics Writes** - Save watch time once a minute instead of every 15 seconds and save only what changed, so the browser writes to disk less often.

## [23.0.0] - 2026-10-15

Fixed

- **Midroll Rewind** - Continue the backup stream from exactly where the live stream left off when a midroll starts, instead of jumping back a few seconds and replaying them with Twitch Low Latency on. Switching to another backup during the break and returning to the live stream afterwards continue the same way.
- **Midroll Start** - Switch to the backup stream as soon as it is ready when a midroll starts, instead of waiting a few seconds for its next segment or showing a short black screen. Switching to HD during the break and returning to the live stream afterwards no longer wait for the next segment either.
- **Slow Connections** - Wait twice as long before each repeated reload when the player keeps running out of video, so a slow connection that needs a few seconds per segment is no longer stuck reloading every few seconds. A truly stuck player is still reloaded, and the shorter wait returns after five minutes without such a reload.
- **Ad Spoofing Toggle** - Stop downloading ad segments for Twitch while Ad Spoofing is off, download them one at a time instead of cancelling the previous one, and stop downloading them for the rest of a midroll once it is identified, so a slow connection keeps more bandwidth for the stream when it starts on an ad.
- **Ad Completion Reports** - Count a report that Twitch answers with an error as failed instead of sent, and stop a replacement player started during an ad break from reporting the same ads again.
- **Previews for Twitch Quality** - Follow the player quality set by the Previews for Twitch extension, and ask it to re-apply that quality after the player reloads, so the stream no longer drops to Twitch's saved quality after an ad break.

Added

- **Midroll Start Diagnostics** - Log one line per midroll that starts without ad segments, showing what the stream offered and whether playback waited for a backup, reused the last clean playlist, or showed the silent hold. Also log when the player cancels a request that is waiting for a backup and when a background backup search fails.
- **Ad Break Type Diagnostics** - Name the ad break type, preroll or midroll, in each ad break summary, and log when the type cannot be recorded because the page is on other media.
- **Ad Spoofing Diagnostics** - Say in the log that ad completion reports were sent rather than completed, show which stream is playing at the time, and warn once per ad break, instead of once per session, when Twitch's ad markers cannot be reported.

## [22.0.3] - 2026-10-14

Fixed

- **Ended Stream Reloads** - Stop reloading the player every couple of seconds when a live stream ends, and space out end-of-stream recovery like the other playback fixes.
- **Offline Playback** - Pause the stall fixes while the browser is offline instead of pausing and reloading the player during a connection drop, so playback resumes from its buffer once the connection is back.
- **Quieter Background Logs** - Log a hidden tab's late worker heartbeat once per step instead of repeating it past the limit while waiting before recovery.
- **Smoother Return From HD Backups** - Return to Twitch's own stream without rebuilding the player when it trails the HD backup by less than a segment, by waiting a moment for the next segment instead of reloading for several seconds.

Changed

- **Diagnostic Saves** - Save the crash diagnostics snapshot only when the log has changed, or at most once a minute, instead of every 15 seconds.
- **Buffer Gap Diagnostics** - Show the player's buffered ranges and the active backup in the log when playback jumps over a gap in its buffer, to help trace short freezes at the start of a break.

## [22.0.2] - 2026-10-14

Fixed

- **Playback While Away** - Stop the check for frozen video after an ad break from pausing or reloading the stream while the tab is hidden, since browsers stop drawing video in background tabs on purpose.
- **Media Keys** - Keep a pause from keyboard media keys, headset buttons, or system media controls while Twitch is out of focus, instead of resuming the stream on its own.
- **Background Resume** - Retry restarting playback a few times after a quick pause in a hidden tab, so the stream no longer stays paused until you return.
- **HD Switch With Several Sources** - Keep each HD source's clean time while sources take turns falling slightly behind the 360p backup, so long breaks can still switch to HD instead of staying at 360p.

## [22.0.1] - 2026-10-13

Fixed

- **Faster Return After Long Breaks** - Return to Twitch's own stream about 8 seconds sooner after a break whose ads have all played, when ad markers did not come back during it. Breaks where ads came back or the ad count is unknown keep the full checks.
- **Midroll Black Screen** - Wait a few seconds for the clean backup to catch up at the start of a midroll instead of playing several seconds of black video, so the stream continues from where it left off.
- **HD Backups During Long Breaks** - Keep checking a new HD source when an older session of the same source just showed ads, and stop counting HD sources that were never played toward the retry limit, so long breaks no longer stay at 360p.
- **Fewer Quality Jumps** - Switch from the 360p backup to HD only after the HD source has stayed clean for 6 seconds, so sources that start showing ads moments later no longer bounce the video between HD and 360p.

## [22.0.0] - 2026-10-13

Fixed

- **Faster Return After Ads** - Return to Twitch's own stream about 15 seconds sooner after a break whose ads have all played, by reusing the clean checks already made instead of repeating them while the backup is held. Breaks with an unknown or unfinished ad count keep the full checks.
- **Stream Return Checks** - Stop counting clean checks of Twitch's own stream as failures while they wait for confirmation, which could keep playback on the backup stream after the break had ended and log it as still showing ads.
- **Log Privacy** - Hide more types of private values, such as access tokens, from the console and from exported logs.
- **Error Details** - Preserve error types, messages, stack traces, and causes in diagnostic logs, with privacy filtering and size limits.
- **Recent Debug Logs** - Keep the newest failure messages when a tab's export reaches the size limit, with an explicit count of omitted entries.
- **Log History** - Keep errors and ad break summaries in Generate Log after a long session pushes older entries out, and show how many older entries were trimmed.
- **Token Request Logs** - Report how many backup token attempts were actually made, and name relay failures correctly instead of calling them spoofing errors.
- **Ad Pod Tracking After Recovery** - Keep counting ads per pod when a replacement player takes over or the backup recovery mode is active, so a preroll before a midroll no longer makes the midroll look finished early.
- **Picture-in-Picture Channel Changes** - Follow a raid or channel change inside an open Picture-in-Picture window, so watch time, ad handling and reloads apply to the channel actually playing.
- **Recovery Cleanup** - Switch off the backup recovery mode once a replacement player has stayed healthy, instead of keeping it for the rest of the page.
- **Ended Streams** - Stop treating a live stream that has ended as a player crash, so the extension no longer reloads the player up to three times or shows the Refresh tab notice when a streamer goes offline.
- **Ad Break Timer** - Stop the ad break timer from flickering when Twitch updates the page address without changing the stream.
- **Ad Completion Reports** - Keep reporting rejected ad completion reports every 10 minutes with a running count, and report the best known ad count when Twitch does not say how many ads a break has.

Changed

- **Logging Efficiency** - Stop reading object values and formatting older log entries once their size limits are reached.
- **Quieter Console** - Show routine successful backup token requests only in debug output and Generate Log, while failures and unusual responses still appear in the console.
- **Fewer Backup Requests** - Wait longer before checking a backup source again when it keeps showing ads in the same break, cutting repeated requests during long breaks.
- **Quieter Ad Break Logs** - Log repeated ad break states and returning ad markers only when they change, with a running count, and move per-source search lines to debug output.
- **Page Efficiency** - Skip page changes that cannot contain an ad video and reuse the known player during ad breaks, reducing work in busy chats.

## [21.3.0] - 2026-10-13

Fixed

- **HD Backup Quality** - Keep the selected HD backup during an ad break instead of dropping it to 360p every few seconds while Twitch's quality list is still the low one from a preroll.
- **Ad Pod Tracking** - Track each ad pod in a break separately, so when a preroll is followed by a midroll the last midroll ad is still reported as watched and the clean backup is kept until that pod has really finished.
- **Worker Stability** - Keep an error in the extension's own player message handling from being treated as a player crash, which could restart the player and use up recovery attempts.
- **Recovery Logs** - Log each worker recovery wait once instead of every 5 seconds, so a long wait in a background or paused tab no longer pushes earlier diagnostics out of Generate Log.
- **Worker Watchdog** - Keep checking every player's heartbeat when another watchdog check fails, so one error can no longer stop crash detection.
- **Navigation Safety** - Keep Twitch's page navigation working if the extension's own navigation tracking hits an error, and stop removing other extensions' navigation hooks when the page is hidden.
- **Ad Break Summaries** - Show how playback returned to the stream in the log summary for ad breaks that end normally, not only after a silent backup hold.

Changed

- **Code Cleanup** - Remove an unused player helper left over from an older version.
- **Monitor Efficiency** - Check the page's player once per playback monitor pass instead of twice on pages without a stream.

## [21.0.5] - 2026-10-13

Fixed

- **1440p Ad Break Freezes** - Keep every verified quality option when Twitch shortens the quality list just before an ad on HEVC or AV1 1440p streams, so playback switches to a clean backup instead of freezing for up to a minute and the quality menu is no longer cut down to 1440p only.
- **Silent Hold Stalls** - Stop an old stall report from sidelining a healthy backup when an ad break moves into its silent hold, which caused repeated freezes while Twitch kept serving ads.

## [21.0.4] - 2026-10-13

Fixed

- **HD Backup Retention** - Keep a clean HD backup playing after it proves itself during an ad break, instead of dropping back to 360p because it had shown ads earlier in the same break.
- **Firefox Startup Error** - Stop Firefox from logging an XML parsing error while the player starts.

## [21.0.3] - 2026-10-13

Fixed

- **Backup Stream Rewinds** - Stop the stream from jumping back a few seconds each time an ad break switches to a fresh backup session, which repeated every few seconds when backups kept receiving ads ([#88](https://github.com/GosuDRM/TTV-AB/issues/88)).
- **Ad Break Reporting** - Recognize ad markers when Twitch lists their details in a different order or uses Windows line endings, so ad progress is still tracked and ad completion is still reported.

Changed

- **Code Cleanup** - Remove unused route helpers left over from an older version, keeping a single list of non-channel Twitch pages so the two copies can no longer drift apart.

## [21.0.2] - 2026-10-12

Fixed

- **Worker Recovery** - Give a player crash its own restart attempt when it follows a recovered player, instead of giving up because an earlier wait for the player had already run out.
- **Device ID Sync** - Pass a changed Twitch device ID to running players so backup stream requests keep using the current one.
- **Test Reliability** - Allow more time for full-project type checks so slow build machines do not fail them by chance.

Added

- **Ad Break Summaries** - Log one line per ad break listing each source served, when it started, and how playback returned to the stream, making stalls and long low-quality periods easier to diagnose.
- **Recovery Diagnostics** - Explain why the player was restarted after an ad, show the backup search order with remaining cooldowns, and report whether waiting for a late playlist update succeeded.

## [21.0.1] - 2026-10-12

Fixed

- **Native Stream Return** - Switch back to Twitch's own stream without restarting the player when it is just short of where the HD backup left off, waiting a moment for fresh video instead.
- **Playlist Retries** - Wait briefly for fresh video when a playlist update arrives slightly behind, instead of failing the request and making the player stall while it retries.
- **HD Backup Retries** - Keep retrying HD backups while the low-quality backup plays, so a break no longer stays at 360p after an HD source showed ads once.

## [21.0.0] - 2026-10-12

Fixed

- **Silent Hold Stalls** - Keep every temporary silent hold segment listed long enough for the player to load it, so long ad breaks no longer freeze on a black screen while a clean backup catches up.

## [20.0.5] - 2026-10-12

Fixed

- **Post-Ad Quality Stability** - Revalidate and retain the native stream when Twitch offers a reduced quality catalog just after playback restarts, preventing a conflicting session from interrupting recovery.

Added

- **Recovery Diagnostics** - Log when a reduced catalog is replaced with verified native qualities while playback is recovering.

## [20.0.4] - 2026-10-12

Fixed

- **Backup Handoff Stalls** - Keep the temporary silent hold advancing while a clean backup catches up to the live stream. Switch only when fresh content is available, without replaying older segments.

Added

- **Backup Wait Diagnostics** - Log when a backup is behind the live boundary and which hold sequence is being served, with repeated warnings summarized.

## [20.0.3] - 2026-10-12

Added

- **Playback Diagnostics** - Help investigate playback repeats and gaps with source, quality, and transition timing details. Summarize repeated warnings and keep signed stream URLs private.

## [20.0.2] - 2026-10-12

Fixed

- **Playback Rewinds** - Prevent a returning quality with different segment timing from replaying older content after an ad. Keep ongoing playlist updates stable and preserve new content at the transition.

## [20.0.1] - 2026-10-09

Fixed

- **Post-Ad Recovery** - Keep bounded recovery active through brief startup playback until video advances steadily, so an early buffer stall does not lose its recovery context.
- **HD Backup Timing** - Start normal-quality checks when the low-quality dwell ends while keeping the clean backup refreshed.
- **Backup Ownership** - Keep quality upgrades selected across later playlist refreshes and track the backup actually served.
- **Test Isolation** - Prevent leftover state, timers, and mocks from affecting other regression checks.

Changed

- **Recovery Logs** - Include buffer, readiness, visibility, and worker details to distinguish playback stalls from suspended or replaced media.
- **Stream State Types** - Add explicit stream, backup, and recovery types to catch invalid state updates during development.
- **Type Checks** - Add regression checks for missing ownership fields and invalid state updates.
- **Test Setup** - Share runtime-loading helpers and run regression checks in normal and shuffled order.

## [20.0.0] - 2026-10-09

Fixed

- **Quality Switching** - Keep playlist numbering stable when native qualities use different segment timings after ads.
- **Playlist Recovery** - Accept fresh live updates with wider windows without replaying older segments or stopping playback.
- **Backup Recovery** - Keep the player informed when its clean backup changes while waiting for native playback to return.

Changed

- **Worker Builds** - Build the playback worker from automatically collected dependencies and minify shipped scripts with esbuild.
- **TypeScript Coverage** - Check all runtime modules and add explicit types for global state, worker initialization, and messages.
- **Worker Messages** - Validate command and event payloads before playback changes, network requests, or heartbeat acknowledgement.
- **Build Tests** - Test worker dependencies, message validation, and the assembled scripts and worker bootstrap.
- **Extension Packages** - Exclude development TypeScript and diagnostic modules from installable archives, and fail builds when packaging fails.
- **Development Tools** - Update Biome to 2.5.15 and Knip to 6.40.0 for formatting, linting, and unused-code checks.

## [19.2.2] - 2026-10-08

Fixed

- **Ad Transition Replay** - Preserve confirmed timing for prefetched media so ad-start, quality upgrades, and native recovery do not replay those segments.

## [19.2.1] - 2026-10-08

Fixed

- **Quality Transitions** - Keep new content at clean source boundaries instead of skipping nearly a full segment when stream timings differ slightly.
- **Ad-Start Buffering** - Keep temporary silent media available between playlist updates while a clean backup loads.

## [19.2.0] - 2026-10-07

Fixed

- **Quality Transitions** - Prevent playback from freezing when clean backup sessions use different segment numbers, including low-to-high switches without a silent hold.
- **Concurrent Quality Requests** - Share continuous silent hold media across quality requests to prevent gaps and repeated buffering.
- **Live Timeline** - Preserve source boundaries and account for published partial and prefetched media when switching streams.
- **Recovery Timing** - Preserve playback timestamps during worker recovery and accept usable playlists whose first timestamp appears after the first segment.

## [19.1.4] - 2026-10-07

Fixed

- **Ad Transition Playback** - Preserve playback timing through temporary silent holds, preventing a freeze when the clean backup takes over.
- **Native Return** - Keep the playback timeline continuous after a low-to-high quality change, including breaks that did not need a silent hold.

## [19.1.3] - 2026-10-07

Fixed

- **Post-Ad Playback** - Return from a compatible HD backup without pausing or restarting playback, while keeping recovery available if playback stalls.

## [19.1.2] - 2026-10-07

Fixed

- **HD Transitions** - Keep the clean backup playing until an HD stream is ready to take over, preventing premature switches that interrupt playback.

## [19.1.1] - 2026-10-06

Fixed

- **Backup Quality Stability** - Prevent late playlist refreshes from undoing an HD upgrade or switching playback back to a replaced backup.

## [19.1.0] - 2026-10-06

Fixed

- **Backup Rotation** - Respect cooldowns when a clean backup turns ad-marked, reducing repeated session changes during a break ([#81](https://github.com/GosuDRM/TTV-AB/issues/81)).
- **Quality Continuity** - Keep returning qualities aligned across different playlist windows and prevent stale numbering after ads.
- **Hold Compatibility** - Reject incompatible temporary media when a stream requires an initialization map, guarding a possible decoder-failure path reported in [#82](https://github.com/GosuDRM/TTV-AB/issues/82).

Changed

- **Playback Defaults** - Enable Low Quality Fallback and disable Ad Break Timer on installation and every extension update. Later choices are preserved across ordinary restarts.

## [19.0.9] - 2026-10-06

Fixed

- **Quality Transitions** - Keep playback aligned when returning to a previously idle quality after ads.
- **Stall Recovery** - Ignore detached players so old freeze reports cannot interrupt current playback.

## [19.0.8] - 2026-10-06

Fixed

- **Ad Transitions** - Prevent stalled playlist updates and replay of old native segments during ad transitions.

Changed

- **Recovery Diagnostics** - Report why post-ad recovery was skipped, including pauses and missing resume intent.

## [19.0.7] - 2026-10-05

Fixed

- **HD Quality Recovery** - Fix a recovery path that could leave only low-quality options after later ad breaks.
- **Player Lookup** - Stop searching once the player and playback state are found, while preserving fallback state and player replacement handling.
- **Default Settings** - Disable Low Quality Fallback on every install and update, then preserve later user choices.

## [19.0.6] - 2026-10-03

Fixed

- **Backup Stall Recovery** - Rotate stalled backups while waiting for ad-end confirmation, instead of continuing to serve the frozen source.
- **HD Quality Recovery** - Keep verified HD options when a higher quality times out, and retain the full catalog for later checks.

## [19.0.5] - 2026-10-03

Fixed

- **Midroll Fallback** - Use a temporary clean low-quality stream when normal-quality backups fail during midrolls, even with Low Quality Fallback off.
- **Default Settings** - Enable Low Quality Fallback for new installs and once on update, then preserve later user choices.

## [19.0.4] - 2026-10-03

Fixed

- **Playback Preferences** - Preserve newer mute, volume, and quality choices during recovery, and restore PiP audio only to its own stream.
- **Hidden Playback Recovery** - Require fresh freeze evidence after video replacement or a playback timeline reset.
- **Playlist Compatibility** - Preserve encrypted clean segments when removing ads and resolve redirected backup playlists correctly.
- **Build and Release Checks** - Fail builds when packaging fails, select browser packages from the manifest, run the full test suite in CI, and pin Firefox releases to an exact commit.
- **Development Dependencies** - Update affected development packages to patched versions.

## [19.0.3] - 2026-10-02

Fixed

- **Playback Handoffs** - Keep clean segments when stream timestamps overlap by up to 50 ms, avoiding unnecessary skips when switching backups or returning to native playback.
- **Small Buffer Gaps** - Recover across small gaps after playback freezes, avoiding unnecessary pause/play nudges or player reloads.
- **Backup Recovery Attempts** - Allow all three backup searches before reporting that recovery attempts are exhausted.

Changed

- **Playback Diagnostics** - Include browser details, selected and playing video quality, Twitch Low Latency status, handoff timing, and retained segment counts in Generate Log without exposing private stream links.
- **Default Settings** - Start with Low Quality Fallback off and Ad Break Timer on. Apply these settings once when updating, then preserve later user choices.
- **Ad Break Timer** - Show a simpler timer label, such as "Ad break · 1:23".

## [19.0.2] - 2026-10-01

Fixed

- **Empty Player Recovery** - Attempt one player rebuild when previously advancing live playback stays empty, while respecting user pauses and current playback ownership.
- **Playback Controls After Player Replacement** - Follow the current video when Twitch replaces the player, preventing events from retired videos from changing pause or resume intent.

## [19.0.1] - 2026-09-29

Fixed

- **Backup Stall Detection** - Require fresh stall evidence when Twitch replaces the video element, avoiding premature backup switches and keeping recovery attempts bounded.

## [19.0.0] - 2026-09-29

Fixed

- **Faster Preroll Checks** - Recheck normal-quality sources sooner when Low Quality Fallback is disabled, while requiring two clean, advancing checks before switching.
- **Preroll Search Continuity** - Keep temporary hold playlists advancing during full backup searches with Low Quality Fallback disabled, preventing slow searches from blocking playlist updates.
- **Preroll Playback Handoff** - Keep segment numbering continuous when switching from temporary holds to clean streams, including backup rotation and native return, to avoid playback freezes from large sequence jumps.
- **Preroll Codec Stability** - Keep backup searches, refreshes, and early retries compatible with the active video codec, avoiding repeated black holds and timeline errors when 1440p and 1080p use different codecs.
- **Preroll Video Bridge** - When Low Quality Fallback is disabled and normal-quality sources fail, use a verified clean low-quality stream during prerolls, then switch to a verified higher-quality backup without reloading. Midroll behavior is unchanged.
- **Backup Search Safety** - Stop outdated searches after navigation, setting changes, or selection of a newer clean stream.

## [18.1.9] - 2026-09-27

Fixed

- **Quality Changes After Ads** - Keep playback timing consistent when switching qualities after repeated ad breaks.

## [18.1.8] - 2026-09-27

Fixed

- **Worker Recovery** - Wait for a usable player without spending restart attempts, allow up to 30 seconds for replacement confirmation, and keep failed reloads spaced apart.
- **Recovery Warnings** - Require fresh playback evidence before accepting a recovered worker, and distinguish temporary ad protection from exhausted recovery.
- **Worker Lifecycle** - Recheck workers after suspended page timers, discard old pause evidence, and require sustained healthy heartbeats before restoring recovery attempts.
- **Worker Cleanup** - Clean up cancelled requests after worker replacement, discard late responses, and release failed bridge requests immediately.

## [18.1.7] - 2026-09-24

Fixed

- **HD Recovery Across Ad Breaks** - Recheck the original HD streams when a later catalog refresh offers only low qualities, restoring options that still pass live playback checks.
- **HD Backup Target** - Preserve the requested backup quality through an aging native catalog, avoiding skipped HD searches and unnecessary drops to 360p.
- **Recovery Diagnostics** - Improve logs to help troubleshoot missing HD quality options after ads, without exposing private stream links.

## [18.1.6] - 2026-09-24

Fixed

- **Playback Buffer** - Avoid unnecessary jumps toward the live edge after recovery and while video is advancing, with Low Latency on or off.
- **Low Latency Recovery** - Use the current player's latency mode for buffer and recovery checks, and clear the recovery prompt when low-latency video resumes.
- **Latency Preference** - Preserve changes to Twitch's Low Latency setting made during player recovery.

## [18.1.5] - 2026-09-24

Fixed

- **Faster HD During Ads** - Complete the next clean HD check without the extra 15-second wait, while keeping the fallback stream playing.
- **Backup Validation** - Keep clean checks tied to the same stream and ad cycle, and keep checks spaced apart when a backup needs extra validation.

## [18.1.4] - 2026-09-24

Fixed

- **HD Recovery After Ads** - Restore HD options after long sessions when refreshed Twitch stream links change, provided the original HD stream still passes live playback checks.

## [18.1.3] - 2026-09-24

Fixed

- **HD Quality Options** - Retain HD options after Twitch returns a reduced quality list when the original streams still pass playback checks.
- **Worker Recovery Prompt** - Avoid delaying the Refresh tab prompt after a worker crash just because a visible Twitch tab is unfocused. The underlying Twitch worker crash remains unresolved.

## [18.1.2] - 2026-09-24

Fixed

- **Playback Recovery** - Follow Twitch's current player after replacements on the same channel, avoiding unnecessary reloads and missed stalls.

## [18.1.1] - 2026-09-23

Fixed

- **HD Quality Recovery** - Prevent Auto recovery from retaining only low-quality options after prolonged reduced-quality playback and slow HD checks.

## [18.1.0] - 2026-09-23

Added

- **Ad Break Timer** - Add an optional, unobtrusive timer in the stream's top-right corner showing elapsed ad-break time. Disabled by default; enable it in the popup.

## [18.0.8] - 2026-09-23

Fixed

- **Navigation Recovery** - Cancel outdated recovery after channel or VOD navigation, including returning to the same stream, while preserving active Picture-in-Picture playback.
- **Background Playback** - Avoid unnecessary recovery when the video restarts or seeks backward, while still recovering genuine stalls.

## [18.0.7] - 2026-09-23

Fixed

- **Backup Diagnostics** - Report backup quality and session changes without repeating unchanged playlist polls.
- **Recovery Diagnostics** - Include recovery stages, stream ownership, and retry counts in console logs.
- **Recovery Confirmation** - Distinguish verified video advancement from recovery confirmed only by playhead progress.
- **Worker Diagnostics** - Report successful playback interception only after the worker hook is installed.

## [18.0.6] - 2026-09-23

Fixed

- **Playback Continuity** - Prevent backward playlist jumps when temporary ad-blocking playback changes quality.
- **Ad-Time Quality** - Keep upgraded backup playback from dropping back to 360p during playlist refreshes.
- **Post-Ad Recovery** - Prevent early or unusable playlist responses from causing recovery to time out.

## [18.0.5] - 2026-09-22

Fixed

- **Ad Recovery Quality** - Restore missing quality options after later ad breaks during long viewing sessions, including background playback.

## [18.0.4] - 2026-09-22

Fixed

- **Startup Ad Recovery** - Restore missing quality options after startup ads, including when Twitch is in the background.

## [18.0.3] - 2026-09-21

Fixed

- **Background Recovery** - Continue post-ad recovery for live streams and VODs while Twitch is hidden or unfocused, respecting manual pauses and retry limits.
- **VOD Reloads** - Preserve playback position without undoing seeking or applying an older reload's restore.
- **VOD Ad Requests** - Block recognized ad requests from VOD workers and channel-page VOD players.
- **VOD Statistics** - Keep canceled and duplicate ad requests from inflating blocked totals.
- **PiP Ad Blocking** - Keep live and VOD ad blocking and blocked counts attached to the correct player across page navigation.
- **PiP Recovery** - Respect manual pauses, cancel outdated reloads, and avoid reloading a different player or attempting recovery through a stopped playback worker.
- **PiP Playlists** - Reject late playlists after PiP closes and clear released ad state.
- **Rapid Channel Switching** - Reject delayed playlists from an earlier visit when rapidly switching from channel A to B and back to A.
- **Navigation Ad State** - Ignore old ad and reload messages so returning to a channel does not revive earlier ad state or inflate blocked totals.
- **Navigation Recovery** - Cancel pending pause/resume actions and delayed volume or quality restores from the previous visit while preserving active PiP playback.

Added

- **PiP Diagnostics** - Add console messages for PiP ad blocking without repeating them for the same ad cycle or VOD ad request.

## [17.6.7] - 2026-09-20

Fixed

- **Ad Recovery** - Prevents new ad breaks from canceling their own backup recovery when page and worker state synchronize.
- **Native Playback** - Verifies native quality before rebuilding from an ad-session playlist, reducing repeat prerolls after recovery.

## [17.6.6] - 2026-09-20

Fixed

- **Ad Detection** - Blocks ad segments in low-latency prefetch entries and recognizes ad metadata regardless of attribute order.
- **Playlist Handling** - Handles additional playlist layouts without leaving ad media behind or losing track of the stream codec.
- **Backup Validation** - Rejects incomplete or gap-only backup playlists before they can be selected for playback.

## [17.6.5] - 2026-09-19

Fixed

- **Post-Ad Freeze Recovery** - Fixed recovery retries being rejected while playback had buffer but no advancing video ([#75](https://github.com/GosuDRM/TTV-AB/issues/75)).
- **Native Quality Restoration** - Restores the configured stream quality after a completed ad break instead of rebuilding onto a temporary low rendition.
- **Low-Latency Recovery** - Preserves the verified stream session as low-latency playlist requests advance, preventing recovery from getting stuck or losing its session during a rebuild.

## [17.6.4] - 2026-09-19

Fixed

- **Ad Recovery Timing** - Kept pending video and audio from being skipped when temporary ad-blocking playback changes streams.
- **Recovery Stability** - Prevented unnecessary pauses, backup switches, and reloads after playback restarts during an ad break.

## [17.6.3] - 2026-09-18

Fixed

- **Ad Recovery Timing** - Fixed a timing conflict when switching into temporary ad-blocking playback that could cause skipped video or audio desync.

## [17.6.2] - 2026-09-15

Fixed

- **Player Recovery** - Fixed a critical bug that could prevent playback from recovering after Twitch replaces its player during an ad break.
- **Recovery Audio** - Prevented the replacement video from being muted while keeping the old player silent.

## [17.6.1] - 2026-09-15

Fixed

- **Ad Recovery Quality** - Prevented delayed backup responses from undoing a newer quality selection or interrupting a clean backup during an ad break.
- **Stream Compatibility** - Fixed ad recovery for playlists that list audio before video in their codec information, including 1080p and 1440p streams.

## [17.6.0] - 2026-09-14

Fixed

- **Post-Ad Recovery** - Kept the verified stream session through post-ad player rebuilds and the bounded recovery retry ([#74](https://github.com/GosuDRM/TTV-AB/issues/74)).
- **Recovery Status** - Playback is reported as restored only after video advances. Added a Refresh tab prompt when bounded post-ad recovery ends while playback remains stuck.
- **Freeze Diagnostics** - Generate Log records more recovery details, including source-load results, native quality, decoded-frame counts, and current-worker identity, and preserves key events when repeated messages fill the saved log. The cause of the reported full-tab freeze remains under investigation.

## [17.5.9] - 2026-09-13

Changed

- **Startup Recovery** - Added a Refresh tab prompt when playback started before ad blocking could attach, with checks to prevent stale prompts from refreshing another stream ([#74](https://github.com/GosuDRM/TTV-AB/issues/74)).
- **Freeze Diagnostics** - Generate Log can now include the last saved diagnostics when a Twitch tab stops responding, clearly labelled with their capture time ([#74](https://github.com/GosuDRM/TTV-AB/issues/74)).
- **Crash Reports** - Preserved more crash details after player cleanup and clarified startup messages to help diagnose playback failures ([#74](https://github.com/GosuDRM/TTV-AB/issues/74)). The cause of the reported full-tab freeze remains under investigation.

## [17.5.8] - 2026-09-12

Fixed

- **Player Recovery Warning** - Added automatic dismissal after 3 seconds, cleared stale warnings after playback recovery, and prevented repeated prompts during the same recovery episode ([#76](https://github.com/GosuDRM/TTV-AB/issues/76)).
- **Ad Recovery Quality** - Fixed playback sometimes staying at 360p after a blocked ad when the advertised high-quality variant was not the stream actually being served. Recovery now follows the validated backup quality, preserves timeline continuity for delayed backups, and waits for decoded video frames before finishing ([#75](https://github.com/GosuDRM/TTV-AB/issues/75)).

## [17.5.7] - 2026-09-11

Fixed

- **Worker Recovery Loops** - Stopped repeated player reloads after Twitch's playback worker crashes or stops. The existing Refresh tab prompt remains available when recovery cannot restart playback ([#74](https://github.com/GosuDRM/TTV-AB/issues/74)).
- **Channel Banner Recovery** - Prevented unrelated worker failures from restarting healthy banner VODs or recommended live streams ([#74](https://github.com/GosuDRM/TTV-AB/issues/74)). The reported full-tab freeze remains under investigation.

## [17.5.6] - 2026-09-10

Fixed

- **360p Recovery Follow-Up** - Fixed a remaining recovery loop after switching to the temporary low-quality stream during ads ([#74](https://github.com/GosuDRM/TTV-AB/issues/74)). The separate full-tab freeze remains under investigation.

## [17.5.5] - 2026-09-10

Fixed

- **Post-Ad Quality Recovery** - Improved recovery from streams staying at 360p after ads or losing the 1440p option, while preserving the selected quality when Twitch still offers it ([#74](https://github.com/GosuDRM/TTV-AB/issues/74)).

## [17.5.4] - 2026-09-09

Changed

- **Faster Backup Recovery** - Added earlier checks for clean backups to help playback resume sooner when Low Quality Fallback is disabled.

Fixed

- **Backup Playback** - Improved playback continuity when leaving the silent hold, switching backups, and returning to native quality.
- **Audio Sync** - Improved audio and video timing during backup refreshes and quality changes.
- **Low Quality Fallback** - Fixed a cached 360p autoplay backup being selected while Low Quality Fallback is disabled. A clean backup already playing can continue until normal quality is ready.
- **Turbo Watch Time** - Prevented watch time collected during Turbo Mode from being added after it is disabled, including delayed updates recovered after closing a tab.

## [17.4.0] - 2026-09-06

Fixed

- **Preview Playback** - Fixed a worker startup race that could interrupt valid Team-page streams, channel banners, and Previews hover players with Error #2000. Navigation now retires outdated Team-page requests while preserving the exact active Picture-in-Picture worker ([#73](https://github.com/GosuDRM/TTV-AB/issues/73)).
- **Worker Startup Cleanup** - Released temporary worker data when a player worker cannot be created.
- **Background Worker Cleanup** - Stopped background startup checks from keeping unused player workers in memory. The cause of the original crash and high-memory report in [#71](https://github.com/GosuDRM/TTV-AB/issues/71) remains unconfirmed.
- **Paused Playback Cleanup** - Prevented repeated early worker shutdowns from accumulating recovery checks while paused, while preserving recovery deadlines and Picture-in-Picture ownership.
- **Statistics Recovery** - Bounded pending statistics requests during storage delays, avoided duplicate replay requests, and preserved recovery when storage resumes. Discarded updates no longer return after toggling Turbo Mode.

## [17.3.0] - 2026-09-05

Fixed

- **Channel Banner Playback** - Fixed channel-page banner VODs and recommended streams failing with a black screen or player error while the extension was enabled, including when Ad Blocking was turned off ([#72](https://github.com/GosuDRM/TTV-AB/issues/72)).
- **Post-Ad Recovery** - Improved recovery from black loading screens when Low Quality Fallback is disabled and Twitch's player temporarily disappears or remains unready. Repeated soft reloads are ignored, expired recovery stops, and healthy playback avoids an extra rebuild ([#70](https://github.com/GosuDRM/TTV-AB/issues/70)).
- **Player Recovery Failures** - Source reloads now handle asynchronous failures and resume only while their playback context is still current. Recovery avoids reloading a source through a crashed worker and offers a manual tab refresh when recovery is exhausted. This does not establish or fix the cause of Twitch's original worker crash ([#71](https://github.com/GosuDRM/TTV-AB/issues/71)).

## [17.1.2] - 2026-09-01

Fixed

- **Low Quality Fallback Recovery** - Fixed a repeat black-screen loading loop after ads when Low Quality Fallback is disabled. The verified native session is now retained for the final recovery step, while the enabled fallback retains its guarded return to normal quality ([#69](https://github.com/GosuDRM/TTV-AB/issues/69)).

Changed

- **Lower Statistics Overhead** - Counter replay reuses the journal it just persisted instead of immediately scanning storage again, while retaining crash recovery, validation, expiry, and size limits.
- **On-Demand Page Ad Monitoring** - The independent video-ad observer disconnects when ad blocking is disabled and reinstalls before the next enable-time scan.

## [17.1.1] - 2026-08-31

Fixed

- **Channel Switching Stability** - Fixed rapid channel switching and out-of-order playlist requests so old channel activity can no longer interfere with the stream you are currently watching.
- **Long-Session Worker Cleanup** - Improved worker tracking for long-running and multi-tab sessions while keeping the correct active and Picture-in-Picture players protected.
- **Watch-Time Accuracy** - Improved focus, hidden-tab, Picture-in-Picture, and watch-time tracking so hover previews and directory previews are not counted as watched streams.
- **Preview Recovery Logs** - Generate Log now keeps recent Previews hover-player recovery failures even after the temporary preview closes, making these issues easier to diagnose.
- **Report a Bug Flow** - Improved the Report a Bug experience. The popup now closes after opening the dedicated debug-log page, which shows localized preparation, save, failure, and GitHub handoff states without an extra duplicate dialog.

## [17.0.0] - 2026-08-29

Added

- **Turbo Mode** - Added opt-in Turbo Mode, which pauses new statistics and achievements, clears the badge, and preserves existing history until the mode is disabled.
- **Playback Unchanged by Turbo Mode** - Turbo Mode changes only popup presentation and statistics handling. Ad Blocking, Ad Spoofing, Low Quality Fallback, worker interception, backup validation, and playback recovery retain their existing settings and behavior.
- **Paused Counters** - Pending, replayed, and in-flight counter updates are discarded while Turbo Mode is active. Disabling it reseeds the tab counter from the preserved stored total so paused activity cannot be backfilled.

Fixed

- **Collapsed Popup** - Fixed the Chromium toolbar popup collapsing into a tiny scrollable strip because its body height was constrained by the popup's initial viewport.
- **Missing Log Files** - Fixed Generate Log sometimes producing no file when the extension popup closed during collection.

Changed

- **Log Export Tab** - Log collection now continues in a dedicated extension tab, waits for an explicit save action, and keeps Firefox download data available until that tab closes.
- **Translation Build Check** - Added a build check that rejects a stale shipped popup translation file.

## [16.3.3] - 2026-08-29

Fixed

- **Loading Circle at 1440p** - Fixed 1440p streams getting stuck on a loading circle after an ad was blocked.
- **Rebuild After Long Breaks** - The final native-player rebuild now remains authorized through long ad breaks and the temporary AVC handoff, while an explicit pause still prevents automatic playback.

## [16.3.2] - 2026-08-29

Fixed

- **Repeated Prerolls After a Break** - Fixed a post-ad recovery loop that could repeatedly block new prerolls and keep 1440p or enhanced-quality playback cycling through the fallback stream.
- **Same Session After a Rebuild** - Decoder rebuilds now stay on the exact verified native playlist session instead of adopting the fresh ad-bearing master Twitch may issue after a long-running stream. The preserved media playlist is still fetched live and remains subject to the normal ad and ownership checks.

## [16.3.1] - 2026-08-29

Changed

- **Lighter Segment Requests** - Reduced ordinary worker segment overhead by checking exact codec ownership first and deferring synthetic-hold and Usher URL parsing until the request shape can need them. Canonical fallback and successful worker observation remain intact.
- **Lighter Playlist Checks** - Clean playlists now avoid duplicate ad-metadata checks, enhanced-only result scans, and a second segment URL canonicalization pass. Explicit and cached opaque ad segments retain their existing detection paths.
- **Lighter Twitch Requests** - Named unrelated GQL operations skip response cloning only after valid request classification. PlaybackAccessToken, malformed, and unknown requests retain response inspection, while Picture-by-Picture token state remains isolated.
- **Lighter Monitoring and Logs** - Disabled independent-video monitoring now skips DOM mutation traversal, and bounded diagnostic exports reuse their text encoder and reverse collected entries once.
- **Known Issue at 1440p** - Known issue: ad blocking at 1440p can leave playback stuck on the loading circle without recovering. A fix is planned for the next release.

## [16.3.0] - 2026-08-28

Fixed

- **Quality Target of Backup Searches** - Fixed backup searches using a temporary 360p autoplay request as a separate quality target even when the same stream had already sustained 1080p playback ([#65](https://github.com/GosuDRM/TTV-AB/issues/65)).
- **One Backup Search** - Backup callers now resolve one owned quality target before entering the single sequential search, preventing duplicate low-quality and normal-quality sweeps from leaving playback on 360p or 480p.
- **Preview Fallback Limits** - Bounded the rejected Previews master fallback to five seconds and cooled down failed retries for fifteen seconds. Token, master, and media validation share the same deadline, while ad-marked candidates remain rejected and the original native error remains fail-closed ([#66](https://github.com/GosuDRM/TTV-AB/issues/66)).

## [16.2.9] - 2026-08-27

Fixed

- **Error 2000 in Hover Previews** - Fixed exact Previews hover streams still ending in Error 2000 when both the native master request and its fresh-cache retry were rejected before playlist bytes arrived ([#63](https://github.com/GosuDRM/TTV-AB/issues/63)).
- **Fresh Preview Sessions** - Affected previews now check fresh Twitch player sessions sequentially and expose only the exact AVC rendition after its live media playlist proves playable and ad-free.
- **Live Preview Playback** - Playback fetches that validated rendition live instead of replaying a snapshot. Cancelled requests, ad-marked candidates, enhanced decoder ownership, and ordinary players remain fail-closed or unchanged.

## [16.2.8] - 2026-08-27

Fixed

- **Error 2000 in Hover Previews** - Fixed Previews hover streams still stopping with Error 2000 when Twitch supplied a master response for `www.twitch.tv` to the `player.twitch.tv` iframe ([#63](https://github.com/GosuDRM/TTV-AB/issues/63)).
- **One Retry for Previews** - An affected preview now retries the same native request once with a fresh Twitch cache key, then continues through the existing AVC and ad-free playlist checks. Ordinary streams and cancelled requests are unchanged.

Changed

- **Ad Spoofing Explanation** - Updated the Ad Spoofing explanation to describe the Twitch ad events it sends and clarify that disabling it leaves ad blocking active.
- **Low Quality Fallback Explanation** - Shortened and corrected the Low Quality Fallback explanation so its temporary 360p bridge, quality upgrade, and disabled-mode playback tradeoff are clear across all 12 supported languages.

## [16.2.7] - 2026-08-27

Fixed

- **Error 2000 in Hover Previews** - Fixed Previews hover streams getting stuck on Error 2000 when a preroll forced the short-lived player to rebuild from an enhanced HEVC or AV1 stream onto AVC ([#63](https://github.com/GosuDRM/TTV-AB/issues/63)).
- **AVC for Previews** - Exact Previews players now start from Twitch's available native AVC variants while ad blocking is enabled, avoiding that ad-start decoder transition without changing media-playlist validation, live backup refresh, or sequential source search.

Changed

- **Enhanced Quality Kept** - Ordinary Twitch playback and other embeds retain enhanced HEVC and AV1 quality. If Twitch provides no AVC fallback, the original master remains unchanged instead of returning an empty playlist.

## [16.2.6] - 2026-08-26

Fixed

- **Firefox Tabs Freezing** - Fixed Firefox tabs freezing or crashing when an ad began before a clean backup was ready. The local hold now provides playable silent media so the decoder keeps advancing safely ([#65](https://github.com/GosuDRM/TTV-AB/issues/65)).
- **Clean Stream During Searches** - Ad breaks now keep an exact recent clean stream flowing while the existing one-at-a-time backup search runs. Stale caches and ad-marked media remain rejected.
- **Playback Left Paused** - Playback that remains paused after accepted resume attempts now reaches the existing bounded post-ad rebuild. The rebuild preserves the verified playback session to avoid opening another preroll, while strict recovery limits remain unchanged.

## [16.2.5] - 2026-08-24

Added

- **TwitchNoSub Support** - Added TwitchNoSub compatibility: copying an already protected preview player worker into a new blob no longer installs the playback hook twice ([#63](https://github.com/GosuDRM/TTV-AB/issues/63)).

Fixed

- **One Hook per Worker** - Copied compatible workers now retain one complete ad-blocking pipeline, preventing duplicate fetch handlers, listeners, and recovery bookkeeping without weakening playlist validation.

## [16.2.4] - 2026-08-23

Fixed

- **Error 2000 in Hover Previews** - Fixed Twitch hover previews still failing with Error 2000 when Low Quality Fallback was disabled and every normal-quality backup remained ad-marked ([#63](https://github.com/GosuDRM/TTV-AB/issues/63)).
- **Last-Resort Preview Fallback** - Previews now use a validated clean fallback only after all normal-quality sources fail, while ordinary Twitch players continue honoring the disabled setting.
- **Checked Preview Streams** - The emergency preview stream retains the existing ad detection and live refresh safeguards, keeping playback moving without weakening native recovery checks.

## [16.2.3] - 2026-08-23

Added

- **Previews Extension Support** - Added compatibility with the Previews extension for Twitch hover previews by preventing TTV AB from intercepting its own already-protected player worker a second time ([#63](https://github.com/GosuDRM/TTV-AB/issues/63)).

Changed

- **Independent Previews** - Preview players keep independent stream ownership and the same ad-free validation as normal playback, without a preview bypass or weaker preroll protection.

Fixed

- **Duplicate Worker Listeners** - Removing duplicate worker listeners prevents repeated playlist failures and recovery bookkeeping from amplifying a failed stream start into additional churn.

## [16.2.2] - 2026-08-23

Fixed

- **Hiccup After Ad Recovery** - Fixed a brief playback hiccup after ad recovery when Twitch rebuilt its internal player without replacing the video element.
- **No Second Rebuild** - Advancing native playback is no longer repeatedly paused, resumed, or rebuilt a second time while recovery confirms the exact reload.
- **Stricter Recovery Proof** - Same-element recovery now requires a clean native response owned by the exact stream, ad cycle, and reload. Ad-marked and backup responses cannot satisfy it, and genuine stalls retain the existing strict recovery limit.

## [16.2.1] - 2026-08-21

Fixed

- **Stuck on Low Quality** - Fixed normal stream quality sometimes staying on the low-quality fallback when an ad ended while the tab was hidden or suspended.
- **Quality Check on Return** - Returning to the stream now starts one normal-quality source check while the clean fallback continues refreshing, so quality can recover without draining the buffer or exposing an ad.
- **Recovery in Picture-in-Picture** - Exact native recovery now survives long Picture-in-Picture sessions and delayed hidden-tab player remounts, while explicit pauses, newer ad cycles, stale streams, and the strict recovery limit still stop it.
- **Saved Quality Kept** - Automatic recovery keeps the viewer's saved quality instead of replacing it with a temporary low rung.

## [16.2.0] - 2026-08-21

Fixed

- **Stuck at 360p** - Fixed channel-open ad breaks treating an initial 360p sample as established native quality, which could leave playback at 360p or cause buffering during a later break ([#61](https://github.com/GosuDRM/TTV-AB/issues/61), [#62](https://github.com/GosuDRM/TTV-AB/issues/62)).
- **Rebuild After a 360p Backup** - Every served low-quality autoplay backup now returns through an owned native player rebuild, without refreshing the already verified playback token. Pinned backup recovery also realigns timestamp jumps in either direction.
- **Low Quality Fallback Turned Off** - Disabling Low Quality Fallback now prevents every new autoplay backup acquisition. An already active clean bridge keeps refreshing only until a normal-quality source passes the existing ad-free probation checks, avoiding a buffer drop or early native return.
- **Recovery Through Player Changes** - Post-ad recovery now survives delayed player remounts, background tabs, and Picture-in-Picture while retaining a strict limit of two accepted rebuilds and one final pause/play attempt. Detached replacement markers use weak ownership so recovery cannot retain an obsolete media element.
- **Safe Rebuild After Fatal Errors** - Fatal recovery for ordinary AVC playback now requires a freshly fetched, playable, ad-free AVC backup before rebuilding, matching the safety gate already used for enhanced-quality decoder failures.

Changed

- **Log Saving** - Generate Log now gives slow tabs longer to respond. On supported Chromium browsers it asks for a destination before collection and writes directly to the chosen file, avoiding ordinary download-manager interception; Firefox retains the standard download fallback.

## [16.1.0] - 2026-08-17

Fixed

- **Endless Black Screen** - Fixed Twitch sometimes staying on an endless black loading screen after an ad ended ([#61](https://github.com/GosuDRM/TTV-AB/issues/61)).
- **Recovery Until Playback Works** - Recovery now stays active until replacement playback is healthy, with bounded retries that stop cleanly instead of abandoning recovery or repeatedly reloading.
- **Recovery Tied to Its Stream** - Backup ownership and native playback restoration now stay tied to the exact worker, stream, and ad cycle so delayed recovery messages cannot take over the wrong player.
- **Normal Playback Recognized** - Native playback is no longer mistaken for an old fallback route during recovery, without weakening ad detection or accepting a different stream session.

## [16.0.9] - 2026-08-15

Fixed

- **Endless Buffering** - Fixed live playback buffering indefinitely when an ad continued immediately after native recovery ([#59](https://github.com/GosuDRM/TTV-AB/issues/59)).
- **Continued Ad Breaks** - Rapid ad continuation now keeps page and worker backup ownership synchronized, so the active player remains monitored and resumes safely.
- **Return to the Live Edge** - When a clean backup is advancing on a new timeline, recovery now returns the exact live player to that backup's current edge instead of exhausting source retries. Stale backups still rotate, and VOD or explicitly paused playback is never repositioned.

## [16.0.8] - 2026-08-14

Fixed

- **Error 4000 on Enhanced Quality** - Fixed error 4000 on enhanced-quality HEVC and AV1 streams when Twitch briefly changes stream quality before an ad break ([#50](https://github.com/GosuDRM/TTV-AB/issues/50)).
- **Stable Enhanced Quality** - Enhanced-quality playback now stays stable across repeated ad breaks and temporary quality changes without receiving an incompatible fallback stream.
- **Freeze During Ad Recovery** - Playback that becomes stuck during ad recovery now verifies a clean compatible stream before rebuilding the player, preventing an indefinite freeze.

Changed

- **Media Error Code in Logs** - Generate Log now includes the browser media error code, making playback failures easier to diagnose.

## [16.0.7] - 2026-08-13

Fixed

- **Doubled Audio** - Detached Twitch players now stay muted when native playback returns, preventing stale and current audio from playing at the same time ([#58](https://github.com/GosuDRM/TTV-AB/issues/58)).
- **Audio and Video Sync** - Backup source, quality, and codec changes now keep HLS discontinuity numbering continuous, helping Firefox align audio and video timestamps during clean stream handoffs.
- **Rebuild After a Low-Quality Backup** - An emergency low-quality backup now keeps the native-return rebuild requirement even after a later quality upgrade, preventing stale decoder timing from carrying into restored playback.

## [16.0.6] - 2026-08-13

Fixed

- **No Reload on Toggle** - Disabling Low Quality Fallback no longer reloads Twitch playback, avoiding the extra preroll and long recovery gap previously caused by changing the setting.
- **Backup Refreshed During Searches** - A verified clean fallback now keeps refreshing while other ad-free sources are checked, so playback can keep advancing without suppressing the higher-quality search.
- **Actual Backup Quality** - Backup quality logs and recovery decisions now use the resolution Twitch actually selected instead of the requested target.

Changed

- **Settings in Logs** - Generate Log now clearly shows whether Ad Blocking, Ad Spoofing, and Low Quality Fallback are enabled.
- **Low Quality Fallback Description** - Low Quality Fallback descriptions now accurately explain that an emergency lower-quality stream may still be used when other safe sources are unavailable.

## [16.0.5] - 2026-08-12

Changed

- **Measured Time Saved** - Time Saved now uses durations declared by Twitch for the stitched ads actually observed, instead of adding a 22-second estimate for unknown ad lengths.
- **Exact Ad Lengths** - Fractional ad lengths are preserved and duplicate measurements are rejected across worker replacement, page reload, and delayed counter replay.
- **Time-Based Achievements** - Time-based achievements now follow the Time Saved total instead of legacy estimates.
- **Limited Counter Retries** - Counter retries and measurement history are bounded so temporary background failures recover without endless retry activity or unbounded memory growth.

Fixed

- **Synchronized Toggles** - Toggle settings now stay synchronized across open tabs, recover automatically after temporary storage errors, and stop all ad-path interception as soon as Ad Blocking is turned off.
- **Popup Controls** - Popup controls now wait for saved settings, keep outside changes authoritative, and recover from missing storage callbacks instead of showing stale values.
- **Unsaved Theme or Language** - Failed theme or language saves no longer leave the popup showing an unsaved choice.

## [16.0.4] - 2026-08-11

Fixed

- **Log Export That Never Finished** - Fixed Generate Log sometimes taking too long or never finishing when a Twitch tab stopped responding or its page bridge was unavailable.

Changed

- **More Detailed Logs** - Added clearer playback, ad-cycle, worker, and media ownership details so exported logs are more useful for diagnosing recovery issues across multiple tabs.
- **Safer Logs** - Redacted credentials, tokens, URL queries, and sensitive page details while bounding each export's size, keeping diagnostic files safer and more reliable to generate.

## [16.0.3] - 2026-08-11

Fixed

- **Small Channels Stuck at 360p** - Fixed some smaller channels remaining at 360p after ads when Twitch returned empty higher-quality streams ([#57](https://github.com/GosuDRM/TTV-AB/issues/57)).
- **Fallback for Empty Streams** - Higher-quality playback now gets one bounded fallback when Twitch's normal response is unusable, without changing successful playback on larger channels.
- **Backup During the Quality Change** - Empty and ad-marked streams remain blocked while the clean backup keeps advancing, preventing ad exposure and freezes during the quality handoff.

## [16.0.2] - 2026-08-09

Fixed

- **Repeated Restarts After a Break** - Fixed ad recovery repeatedly restarting playback and triggering additional prerolls after a break, which could keep backup playback active for many minutes.
- **Rebuild With the Checked Stream** - Required playback rebuilds now keep the stream that already passed recovery checks, allowing normal quality to return without opening another ad session.
- **Backup Until the Return** - Unverified and ad-marked streams remain blocked while clean backup playback keeps advancing, preventing early ad exposure and freezes during restoration.

## [16.0.1] - 2026-08-09

Fixed

- **Needless Second Preroll** - Fixed ad recovery sometimes reloading playback into an unnecessary second preroll after the original break had already ended.
- **Original Stream Recognized** - Recovery now keeps recognizing the verified original stream through Twitch playlist refreshes, allowing normal quality to return without restarting recovery.
- **Backup Until the Return** - Ad-marked or unverified playlists remain blocked while clean backup playback keeps advancing until native restoration is confirmed.

## [16.0.0] - 2026-08-09

Fixed

- **Minutes on Backup Quality** - Fixed single preroll or midroll breaks that could keep playback on backup quality for several minutes after the ad had already ended.
- **Return After Clean Checks** - Playback now returns to normal stream quality after the active stream advances through the required consecutive clean checks.
- **Backup Until the Return** - Ad-marked or stale playlists remain blocked while clean backup playback keeps advancing, preventing early ad exposure and freezes during restoration.

## [15.0.3] - 2026-08-09

Fixed

- **Paused Background Streams** - Fixed background streams that could remain paused or stalled after switching between Twitch tabs, while keeping explicit page and system media controls authoritative.
- **Popouts and Picture-in-Picture** - Closing popouts now restores the source only when appropriate, Picture-in-Picture ad recovery monitors the correct stream, and delayed recovery no longer overwrites newer playback settings from another tab.
- **Watch Time and Counters on Close** - Preserved the final watch-time interval when a tab closes and prevented a committed counter update from being counted again during a later replay.

## [15.0.2] - 2026-08-09

Fixed

- **Stuck on Backup Playback** - Fixed rare ad breaks that could stay on backup playback indefinitely instead of returning to normal stream quality.
- **Ad-Free Return** - Kept native playback blocked until recovery is consistently clean, preventing ads from appearing during restoration.

Changed

- **Fewer Requests During Holds** - Reduced unnecessary network requests during long recovery holds while keeping backup playback advancing.

## [15.0.1] - 2026-08-09

Fixed

- **Frozen After an Ad Break** - Fixed a stream sometimes remaining frozen after an ad break until playback was paused and resumed, especially when Twitch continued the same break shortly after native playback returned ([#56](https://github.com/GosuDRM/TTV-AB/issues/56)).
- **Quick Ad Continuations** - Kept the clean backup and active ad-break state synchronized through a rapid continuation, so the final verified native restore can complete instead of being discarded as stale.
- **Late Worker Messages** - Kept delayed, crashed, and replacement worker events fail-closed, preventing an old event from restoring native playback into an ad or leaving a valid worker unable to finish recovery.

## [15.0.0] - 2026-08-08

Fixed

- **Crashed Playback Workers** - Recovered playback workers that crash before or during stream startup, including in hidden tabs, without treating a newly constructed worker as a successful replacement.
- **Recovery Tied to Its Stream** - Kept recovery tied to the exact live stream, VOD, or Picture-in-Picture session, so a failed worker cannot reload or weaken protection for another Twitch page.
- **Backup Until the Pod Ends** - Kept unfinished ad pods on a refreshed clean backup until the same native stream advances through conservative checks, including when no backup was active when the worker failed.
- **Limited Recovery Attempts** - Retried player recovery only within a bounded budget and kept the playlist guard fail-closed when a reload cannot run, preventing a delayed or retired worker from exposing native ad media or leaving a silent hold permanently stuck.

## [14.0.1] - 2026-08-02

Fixed

- **Streams Stopping in the Background** - Fixed live streams sometimes stopping after their tab or browser window lost focus. Automatic background pauses are now distinguished from manual controls and resumed for the active stream.
- **Viewer Pauses Respected** - Kept pauses made with Twitch's player controls and Picture-in-Picture controls authoritative, including after switching between Twitch pages.
- **Background Ad Breaks** - Kept hidden ad-break recovery active without relying on throttled resume timers or reloading a background player, while clean backup refresh and stall rotation continue.
- **Return to a Cached Page** - Restored focus and back-forward cache monitoring so playback recovery remains active after returning to a cached Twitch page.

## [14.0.0] - 2026-08-01

Fixed

- **VOD Ad Blocking** - Restored VOD ad blocking after Twitch moved archive masters to a new URL format, so current VOD playlists stay inside the normal detection, clean-backup, and recovery path ([#53](https://github.com/GosuDRM/TTV-AB/issues/53)).
- **VOD Video Ads** - Blocked Twitch's separate client-side VOD video-ad requests before an ad player can start, while leaving live streams, disabled blocking, and unrelated requests untouched.
- **VOD Playback During Searches** - Kept VOD playback advancing on clean native media while backup search runs, with the existing live-refresh and conservative restoration gates unchanged to prevent ad leaks and buffer-drain stalls.

## [13.2.7] - 2026-07-29

Fixed

- **Error 4000 on Enhanced Quality** - Fixed the error 4000 regression on enhanced-quality HEVC and AV1 streams that could occur when an AVC or rotated playlist arrived during an ad break. The retiring player now stays isolated until a codec-compatible replacement is ready ([#50](https://github.com/GosuDRM/TTV-AB/issues/50)).
- **Backup During Searches** - Kept clean backup playback advancing while the replacement search runs, including low-quality autoplay holds, so the stricter codec handoff cannot drain the buffer or freeze the stream.
- **Incompatible Segments** - Closed cross-worker timing windows at ad start and during ad-segment replacement so an incompatible empty segment or late response cannot reach the enhanced decoder. Existing ad detection and ad-end confirmation behavior is unchanged.
- **Confirmed Switch to AVC** - A real clean switch down to AVC is now confirmed by consecutive matching native playlists, so brief AVC probes cannot take ownership away from active enhanced-quality playback.

## [13.2.6] - 2026-07-29

Fixed

- **Missing 1440p and 2K Options** - Restored normal 1440p and 2K selection outside ad breaks. Enhanced-quality HEVC and AV1 choices now remain in Twitch's original quality list until an actual ad cycle needs recovery, fixing the v13.2.5 regression that hid 1440p during normal playback ([#50](https://github.com/GosuDRM/TTV-AB/issues/50)).
- **Same Codec First** - During an ad, the player now tries a freshly verified backup with the exact same codec first and uses a compatible AVC handoff only when that bounded search cannot recover, preventing incompatible media from reaching the retiring enhanced-quality player.
- **Stale Backups** - Stale, ad-marked, or codec-ambiguous backup media is no longer reused across ad cycles, and retiring requests have a hard recovery deadline so a late response cannot expose an ad or leave playback waiting indefinitely.

## [13.2.5] - 2026-07-28

Fixed

- **Error 4000 on 1440p and 2K** - Fixed the remaining error 4000 recovery failure on 1440p and 2K HEVC or AV1 streams. The player now waits for a freshly verified clean compatible backup before switching, so recovery cannot expose an ad or leave playback frozen ([#50](https://github.com/GosuDRM/TTV-AB/issues/50)).
- **Backup Through Multi-Ad Breaks** - Multi-ad breaks now remain on the clean backup when Twitch replaces its playback session, preventing a partly finished break from being mistaken for a completed one.
- **One Controlled Recovery** - Fatal playback errors during an ad now trigger one controlled recovery only after the replacement stream is ready, avoiding duplicate reloads and stalled playback.

## [13.2.4] - 2026-07-27

Fixed

- **Error 4000 on 1440p and 2K** - Fixed error 4000 that could still appear when 1440p and 2K channels changed to a clean backup during an ad. The switch now begins only after a clean compatible backup exists, and retiring enhanced-quality requests no longer receive fabricated or incompatible media ([#50](https://github.com/GosuDRM/TTV-AB/issues/50)).

## [13.2.3] - 2026-07-26

Fixed

- **Late Requests on 1440p and 2K** - Fixed the remaining 1440p and 2K handoff race that could still show error 4000 after a clean backup was ready. Late requests from the retiring enhanced-quality player are now isolated until the compatible replacement stream takes over, without exposing the ad or interrupting backup playback ([#50](https://github.com/GosuDRM/TTV-AB/issues/50)).

## [13.2.2] - 2026-07-26

Fixed

- **Early Reload on 1440p and 2K** - Fixed 1440p and 2K streams reloading before a compatible backup was ready, which could leave playback black, show error 4000, or expose the ad during the handoff ([#50](https://github.com/GosuDRM/TTV-AB/issues/50)).
- **Backup Through Multi-Ad Breaks** - Multi-ad breaks now stay on the clean backup until every ad declared by Twitch has been observed, so a temporary clean probe cannot restore native playback partway through the break.
- **Codec-Aware Backups** - Backup selection and post-ad recovery now account for codec compatibility as well as resolution, keeping HEVC and AV1 channels on a decodable AVC handoff without unnecessary reload loops.

## [13.2.1] - 2026-07-25

Fixed

- **Second Ad Break Right After the First** - Fixed an ad break sometimes being followed straight away by a second one. The player no longer restarts once the break ends if the backup stream was already running at your normal quality, so Twitch stops treating it as a brand new session and serving another ad, which used to add around a minute on the backup stream.
- **Glitches in Longer Breaks** - Fixed the video briefly glitching a few times during longer ad breaks. The extension was switching back and forth between backup streams instead of staying on the one it had already checked, and now it keeps the stream it picked.

## [13.2.0] - 2026-07-25

Changed

- **Experimental Release** - This build changes how enhanced-quality (1440p and 2K) streams are handled during ad breaks and is going out for wider testing, so please report anything that looks wrong.
- **Higher Backup Quality** - Backup streams on enhanced-quality channels now aim for the highest quality the player can actually decode, instead of one it has to reject, so the video returns sooner after a break.

Fixed

- **Black Screen on 1440p and 2K** - Fixed 1440p and 2K streams going black or showing error 4000 when an ad started, which could leave the player reloading over and over until the page was refreshed ([#49](https://github.com/GosuDRM/TTV-AB/issues/49), [#50](https://github.com/GosuDRM/TTV-AB/issues/50)).
- **Ads During the Quality Switch** - Ads are now always removed from the stream while the player switches to a compatible quality, so an ad can no longer slip through on an enhanced-quality channel during that switch.
- **Duplicate Quality Entries** - The compatible quality list built for enhanced-quality channels no longer contains duplicate or mislabelled entries that some browsers refused to play.

## [13.0.0] - 2026-07-25

Changed

- **Empty Ad Panels Removed** - Separate video ads shown beside the player or above chat are now removed together with the empty panel they sit in, so the stream and chat reclaim the space instead of sitting next to a blank box.
- **No Ad Flash** - The two placements Twitch uses most for these ads are now hidden the moment the page paints, so the ad no longer flashes into view before it is removed.
- **Only the Ad's Own Space** - Chat, the live player, and the rest of the page are never affected by the new removal, which only ever collapses the ad's own slot.
- **Ad Details in Logs** - Generated debug logs now include the surrounding page structure of any separate video ad, so new ad placements can be identified much faster from a single report.

## [12.1.0] - 2026-07-18

Added

- **Ukrainian** - Added Ukrainian language support, so the popup can now be viewed in Ukrainian and is selected automatically when the browser language is Ukrainian. Thanks to [@lowl1f3](https://github.com/lowl1f3) for contributing the translation ([#48](https://github.com/GosuDRM/TTV-AB/pull/48)).

## [12.0.9] - 2026-07-17

Fixed

- **Black Screen With AV1** - Fixed 1440p enhanced-quality streams going black for the entire ad break when the browser plays the AV1 version of the stream; the player now switches to a compatible quality for the break and returns to full quality afterwards, matching the existing HEVC behavior ([#47](https://github.com/GosuDRM/TTV-AB/issues/47)).
- **Playable Backups** - Backup streams served during ad breaks now always use a codec the player can decode, so enhanced-quality streams (HEVC and AV1) no longer risk a frozen or black player mid-break.

## [12.0.8] - 2026-07-16

Fixed

- **Picture-in-Picture Ad Blocking** - Picture-in-Picture streams now keep blocking and counting ads when you browse to another Twitch page.
- **Picture-in-Picture Recovery** - Automatic Picture-in-Picture recovery now retries playback safely instead of leaving the video randomly paused when the first resume attempt fails.
- **Picture-in-Picture Watch Time** - Watch time is now credited to the channel actually playing in Picture-in-Picture after page navigation.
- **Release of Removed Ad Videos** - Removed separate ad videos are now paused and released on time even when no later page update occurs.

## [12.0.7] - 2026-07-16

Fixed

- **Invisible Ad Sound** - Separate video ads removed by Twitch mid-ad can no longer keep playing sound invisibly in the background.
- **Memory in Long Sessions** - Abandoned ad video elements are now released after removal so long viewing sessions do not slowly use more memory.
- **More Separate Ads Recognized** - Separate video ads that describe themselves as advertisements are now hidden even when they are not hosted on Amazon's ad servers, while normal Twitch stream playback can never be hidden by mistake.

Changed

- **Separate Ads Counted** - Blocked separate video ads now count toward the blocked ads statistics shown in the popup.

## [12.0.6] - 2026-07-16

Fixed

- **Side and Chat Ads** - Amazon-hosted side and chat ads now remain hidden and silent when Twitch temporarily reports their video element as the primary player ([#46](https://github.com/GosuDRM/TTV-AB/issues/46)).

## [12.0.5] - 2026-07-15

Changed

- **Ad Markup in Logs** - Generated debug logs now include the full markup for separate Amazon-hosted video ads, captured when the ad is blocked and again when the log file is created.
- **Missing Ads in Logs** - Log exports now say when no matching ad video remains on the page, making intermittent reports easier to diagnose.

## [12.0.4] - 2026-07-15

Fixed

- **Separate Ads That Change** - Separate video ads beside the player or chat now stay hidden and silent when Twitch changes their label or source after playback starts ([#45](https://github.com/GosuDRM/TTV-AB/issues/45)).
- **Guard From Page Load** - The separate video-ad guard now starts reliably at page load, closing an intermittent timing gap that could let those ads appear.

## [12.0.3] - 2026-07-14

Fixed

- **Silent Side and Chat Ads** - Hardened separate video-ad blocking against late unmute attempts and player startup races, keeping side and chat ads silent without touching the primary stream ([#45](https://github.com/GosuDRM/TTV-AB/issues/45)).

## [12.0.2] - 2026-07-14

Fixed

- **Ad Blocking Toggle** - Separate video-ad blocking now follows the Ad Blocking toggle and restores any hidden or muted video immediately when blocking is disabled ([#45](https://github.com/GosuDRM/TTV-AB/issues/45)).
- **Main Player Untouched** - The experimental guard now leaves the primary Twitch player untouched and safely restores videos that Twitch reuses after an ad.

## [12.0.1] - 2026-07-14

Added

- **Separate Video Ads** - Experimental: blocks separate Twitch video ads shown beside the stream or in chat without interrupting the stream.

## [12.0.0] - 2026-07-09

Fixed

- **Frozen Video After Long Breaks** - Fixed streams freezing with audio still running after long ad breaks, most often noticed after switching tabs and coming back. The extension now detects when the video stops producing frames after a break and recovers it automatically with a quick pause and play, or a player reload if that is not enough.
- **Steady Backup in Hard Breaks** - During hostile ad breaks where every ad-free stream keeps turning ad-marked, the extension no longer hops rapidly between backup streams. It holds one stable backup until the break ends, which removes the stream-switch churn that could damage the player and cause those freezes.

Changed

- **Fewer Quality Switches** - Backup quality upgrades during a break are now only attempted when they would genuinely improve on the current backup stream, cutting unnecessary stream switches and network requests.

## [11.0.4] - 2026-07-09

Fixed

- **FrankerFaceZ Conflict** - Fixed a conflict with FrankerFaceZ where featured broadcasters on the Twitch front page could start playing on their own after switching tabs or windows, overriding FFZ's front page autoplay setting. Playback protection now runs only on pages where you opened a stream, so front page pauses always hold.

## [11.0.3] - 2026-07-04

Fixed

- **Slower Connections** - On slower connections, the ad-break backup video no longer starts at the highest resolution, which could stall playback. It now begins at a safe quality and climbs back to your usual quality.
- **Quick Channel Changes** - Fixed a rare case where a stream could briefly be matched to the wrong channel while quickly switching channels.

## [11.0.0] - 2026-07-03

Changed

- **Checked Backup Streams** - Smoother video during long ad breaks. A newly found ad-free stream is now double-checked for hidden ads (about 2 seconds) before the player switches to it, so the video no longer hops between streams and gets stuck.

## [10.0.9] - 2026-07-03

Fixed

- **Frozen Video During Ads** - Frozen video with running audio during ads now recovers on its own within a few seconds, instead of needing a manual pause and play.
- **Fewer Backup Switches** - The extension no longer switches backup streams when the video data is fine and only the player is stuck, which used to make recovery slower.

## [10.0.8] - 2026-07-02

Fixed

- **Ads in Background Tabs** - Ads in background tabs no longer leave the video frozen. The extension now detects and recovers from Twitch video crashes even while the tab is hidden, and recovers within seconds when you switch back.

## [10.0.7] - 2026-07-02

Fixed

- **Frozen Video on 1440p** - Fixed frozen video with running audio during ads on 1440p streams. The backup stream now always uses a video format your player can play, stepping down to 1080p when needed.

## [10.0.6] - 2026-07-02

Fixed

- **Freeze Early in a Break** - Fixed a short freeze a few seconds into ad breaks. The backup stream now keeps refreshing while the extension looks for a higher-quality ad-free stream in the background.
- **Freeze After an Ad** - Fixed the same freeze when it appeared just after an ad ended.

## [10.0.5] - 2026-06-29

Fixed

- **Crashed Video Engine** - Long sessions now recover cleanly if Twitch's video engine crashes, so the player no longer gets stuck on the loading spinner after an ad.

## [10.0.4] - 2026-06-28

Changed

- **Quality During Long Ads** - During long ads, the backup video can now climb from a low resolution back toward your normal quality sooner.

## [10.0.3] - 2026-06-28

Fixed

- **Long Ad Breaks** - Fixed stutter, getting stuck at 360p, or freezing during long ad breaks. The backup stream now stays steady while the video keeps playing and only switches when it actually stalls.

## [10.0.2] - 2026-06-26

Fixed

- **Return After Long Breaks** - After a long ad break, the player now returns to the live stream properly, preventing frozen video with live audio.

## [10.0.1] - 2026-06-26

Changed

- **Faster Start of Ad Breaks** - Low Quality Fallback now starts from a quick ad-free stream the moment an ad begins, reducing black and loading screens on stubborn ads.

## [10.0.0] - 2026-06-26

Fixed

- **Mixed Audio After an Ad** - Old Twitch audio no longer mixes with the live stream after an ad; it stays muted until the real stream is restored.

## [9.9.9] - 2026-06-20

Changed

- **Low Quality Fallback On by Default** - "Low Quality Fallback" toggle now defaults to **enabled**. Previously off by default, it now ships enabled so every user gets faster ad recovery out of the box - the extension starts on a quick 360p stream during ads and climbs back to native quality automatically. Existing users who never touched the toggle will see it enabled on update; anyone who explicitly disabled it keeps their preference.
- **Low Quality Fallback Text** - Info modal text for "Low Quality Fallback" updated across all 11 locales to reflect the new default and describe actual behavior in both states.

## [9.9.8] - 2026-06-13

Added

- **Live Status in the Channel Card** - The channel card now shows a live-status monitor beside the channel name - an animated green heartbeat when the channel is live and a red one when it's offline, checked anonymously from Twitch each time you open the card.

Changed

- **French, Spanish and Portuguese** - Polished the French, Spanish, and Portuguese popup wording so it reads more naturally.

Fixed

- **Long Channel Names** - Long channel names are no longer cut off in the channel card.
- **Close Button of the Channel Card** - The channel card's close button stays reliably clickable when moving the cursor over it.

## [9.9.7] - 2026-06-12

Changed

- **Measured Time Saved** - Time Saved is now measured instead of estimated: each blocked ad's real duration (declared by Twitch in the playlist) is recorded through the same crash-safe pipeline as the ads counter, with per-channel attribution. Existing totals keep the historical 22-second estimate per break and blend with measured values from now on, so the stat only gets more accurate; the time-based achievements use the same blended total.

Fixed

- **Top Channels Without Ads** - Channels you only watched (no ads blocked yet) no longer appear in Top Channels or inflate the channel-rank totals; their watch time still counts and surfaces once their first ad is blocked.

## [9.9.6] - 2026-06-12

Added

- **Channel Photos** - The channel card now shows the channel's real profile photo, fetched anonymously from Twitch's own API and cached locally for a day; only Twitch CDN images are ever displayed, and the gradient monogram remains as the instant fallback when offline or while loading.
- **Top Channels Hint** - An animated hint above the Top Channels list points out that channel rows are clickable.

## [9.9.5] - 2026-06-12

Added

- **Channel Card** - Channels in the Top Channels list are now clickable and open an animated channel card with per-channel stats: ads blocked, real watch time, estimated time saved, ad breaks survived, share of all blocks, blocking-since and last-ad dates, plus a Visit Channel button.
- **Watch Time per Channel** - Per-channel watch-time tracking: time only counts while the tab is visible (or the video is in picture-in-picture) and the player is actually playing, accumulates locally, and persists through the same crash-safe pipeline as the ads counter. Existing stats migrate automatically.

## [9.9.4] - 2026-06-12

Added

- **Log Files for Bug Reports** - The "Report a bug" button now offers to save a TTV AB log file before opening GitHub: it gathers the extension's own console lines (page and worker) from your open Twitch tabs into a timestamped text file via the browser's standard download. Everything stays local - nothing is uploaded - and the dialog is translated in all 11 supported languages.

## [9.9.3] - 2026-06-12

Added

- **Badge on the Toolbar Icon** - The toolbar icon now shows a red badge with your total ads-blocked count, compacted to fit (1,500 shows as 1.5K, 1,000,000 as 1M, and so on) and updating live as ads are blocked.

## [9.9.2] - 2026-06-12

Changed

- **Less Background Work** - Hot-path housekeeping got cheaper: disabled debug log calls no longer pay message formatting, repeated playlist-URL alias parsing is memoized per poll, the player's quality preference is re-read from storage at most every five seconds instead of every monitor tick, and the toast icon ships once instead of twice for a slightly smaller bundle.

## [9.9.1] - 2026-06-12

Changed

- **Earlier Backup Search** - The backup stream search now starts the instant an ad break is detected, overlapping the brief clean-native bridge window instead of waiting for it to expire, and the bridge hands off as soon as a clean backup is ready. This trims roughly a second off the switch to the backup stream on typical breaks - and more on breaks where every source variant is ad-marked - with no extra requests and no change to live-edge latency.

## [9.9.0] - 2026-06-12

Fixed

- **Channel Names Like "stitched"** - Channels whose login contains the ad signifier (for example "stitched") no longer have their master playlist swallowed by the ad-segment interception; playlist URLs are now excluded from the explicit ad-segment predicate while segment blocking is unchanged.
- **Turning the Extension Off and On** - Disabling and re-enabling the extension with a Twitch tab open now reconnects that tab automatically: the content script announces itself once its state is ready and the page re-broadcasts its session token for a stale port, so counters and popup toggles no longer go silently dead until a reload.
- **Starting on a Clip** - Landing directly on a clip link no longer leaves the extension inert for the whole tab session; a lightweight route watcher initializes the extension as soon as the SPA leaves the clip page, reloading the player once if Twitch already mounted it.
- **Failed Token Requests** - Exhausted playback-token fetches now return a real network-error response instead of throwing from the Response constructor in real browsers, so callers log them as token failures instead of misattributed backup or probe errors.
- **Failed Worker Source in Firefox** - Firefox: a failed fetch of Twitch's original worker source now fails loudly during bootstrap and routes into crash recovery, instead of leaving a zombie worker that answers heartbeats with no video pipeline inside.
- **Unreadable Worker Wrappers** - Worker wrapper validation no longer throws on constructors whose source cannot be read (revoked proxies); they are rejected gracefully.
- **Double Counting** - Removed a latent double-count trap in the CSAI fast path: its unreachable inner ad-cycle start carried an unguarded ads-blocked increment, and a source-level test now pins the counter to a single guarded call site.

Changed

- **Welcome and Reminder Pop-Ups** - Redesigned the first-run welcome and donation reminder toasts in the popup's retro synthwave style, with proper exit animations, reduced-motion support, and an auto-dismiss progress bar; the reminder now appears on a randomized 7-14 day cadence persisted across restarts.
- **Internal Cleanup** - Removed the unreachable in-search fallback promotion, the vestigial -CACHED player-type handling, dead strip bookkeeping, and write-only state keys; seeded two previously undeclared tunables; the LQ emergency-append trace now logs once per ad break instead of every poll.

## [9.8.4] - 2026-06-11

Fixed

- **Protection in Picture-in-Picture** - Picture-in-picture on Chromium now really keeps the in-ad protections running: entering PiP marks a secondary-player handoff, and the automatic-playback suppression idled the buffer monitor for the whole PiP session, so pinned-backup stall rotation, in-ad freeze recovery, the competing-media re-sweep, and post-ad recovery never ran. PiP is now exempt from that suppression; popout handoffs still suppress, and PiP-preserving reload downgrades and user pause intent still apply.
- **Auto Quality Kept** - Recovery reloads no longer convert an auto-quality player into a pinned quality. The preference snapshot overwrote the stored setting with the live quality group - the adaptive rung on auto players - and the post-reload restore persisted it as an explicit choice. The override now only applies when an explicit non-auto quality is already stored.
- **Muted Main Player** - The in-ad competing-media mute sweep now skips entirely when no primary player can be identified; previously a lookup race at channel-open prerolls could mute the main player itself for the rest of the break.
- **Monitor That Never Stops** - The buffer monitor tick now always reschedules itself through an error-handling wrapper, so one unexpected exception can no longer silently kill every stall, freeze, and mute protection for the rest of the session.
- **Early Player Rebuild** - A fresh post-ad recovery cycle now gives the player time to decode its first frame before the no-frame dead-player rebuild can fire, removing a spurious rebuild attempt right after post-ad reloads.

Changed

- **Lighter Ad Monitoring** - The in-ad monitor branch validates and reuses the cached player reference instead of walking the React tree every tick during a cache-less ad break, superseded deferred-PiP-reload listeners are removed instead of left neutralized, and secondary-handoff rollback resumes go through the context-guarded recovery scheduler.

## [9.8.3] - 2026-06-11

Fixed

- **Replacement Segment** - The blocked-ad replacement segment now has a single validated source. The worker fetch hook carried its own copy of the empty MP4 segment while a structurally corrupt copy sat unused at module level; the corrupt copy was repaired to the valid bytes, the hook now reads it via the worker bootstrap, and a test validates the MP4 box structure so it cannot drift or truncate again.
- **Pauses From an Old Stream** - A pause/resume request from a previous stream's worker arriving just after channel navigation is now ignored like every other stale worker event, instead of briefly pause/playing the new channel's player.

Changed

- **Smaller Worker Start** - New ad-blocking workers no longer embed the page's tracked-worker list in their bootstrap source, the backup-selection handler's function guards now cover every function they call, and a duplicate pong handler was removed.

## [9.8.2] - 2026-06-11

Fixed

- **Takeover After an Update** - The internal script-takeover version is now derived from the release version and enforced by the build and tests. Versions 9.7.4 through 9.8.1 shipped with the 9.7.3 takeover version, so a content script injected into an already-open Twitch tab after an extension update refused to take over from the previous version until the tab was manually reloaded.

Changed

- **State Cleanup** - Removed the unread ReloadAfterAd state field (the RELOAD_AFTER_AD constant itself remains the live kill switch for post-ad reloads) and aligned the state seeding fallback defaults with the tuned constants.

## [9.8.1] - 2026-06-11

Fixed

- **Picture-in-Picture Counts as Visible** - An active picture-in-picture session now counts as a visible tab, so playback monitors run at full cadence, watchdog heartbeats stay enforced, and worker recovery is not deferred while watching in PiP.
- **Protection in Hidden Tabs** - In-ad protections (pinned-backup stall rotation, frozen-playhead recovery, competing-media muting) now also run while the tab is hidden, covering ad breaks in background tabs and Firefox PiP at the slower hidden polling rate.
- **Picture-in-Picture Stays Open** - Automatic post-ad and recovery reloads no longer close the picture-in-picture window; the reload downgrades to pause/play and the real reload runs once PiP exits, guarded against navigation, staleness, and active ad cycles. Manual reloads and worker-crash recovery still reload immediately.
- **Crashed Worker in a Hidden Tab** - A crashed worker with dead playback now recovers while the tab is hidden instead of deferring until focus; healthy background playback is still left uninterrupted.

## [9.8.0] - 2026-06-11

Fixed

- **Audio After a Stream Change** - Switching to another stream during an ad break now restores any media elements that were muted for ad recovery; previously they could stay silenced and tracked until a full page reload.
- **One Search per Stream** - Backup stream searches for the same stream now share a single in-flight run instead of racing each other, removing duplicate token requests and a backup-type flap when playlist polls overlapped a slow search.
- **VOD Position** - Reloading the player after a stitched VOD ad break returns to the saved playhead position instead of relying on Twitch's periodic resume point, which could jump the VOD back or restart it.
- **VOD Ad Breaks** - VOD ad breaks now run the same pinned-backup stall detection, frozen-playhead recovery, and competing-media muting that live breaks get; previously every in-ad safety net was skipped on VOD pages.

Changed

- **Worker Helpers** - Worker-injected helpers are hardened against page-only globals (reserved route segments are now serialized into the worker, and the debug-log flag check tolerates worker contexts), and two unused legacy ad-context worker messages were removed.

## [9.7.6] - 2026-06-11

Fixed

- **Auto Quality and 360p Backups** - The quality-group sync no longer treats the live adaptive rung as the user's preference, so an auto-quality player that restarted on its lowest rung moments before an ad break no longer pins the backup to 360p; the sustained-quality tracker drives backup quality unless an explicit player quality is set, and switching back to auto clears a stale explicit choice.
- **Ads Counted Twice** - An ad pod that outlasts the silent backup hold no longer counts a second "ad blocked" on re-entry; the hold exit is recorded as an ad-end moment so the immediate re-detection is treated as a continuation of the same break.

## [9.7.5] - 2026-06-11

Fixed

- **Frozen Backup for Up to 90 Seconds** - A client-side ad break whose markers lingered could trap the extension into serving a frozen backup snapshot for up to 90 seconds with the purple "commercial break" slate on top; the held backup now keeps refreshing live through the whole bounce window, and a failed refresh rotates to a fresh backup search instead of starving the buffer.
- **Freeze at a Buffer Gap** - A playhead frozen at a buffer gap during an ad break is detected even when data sits buffered past the gap, and is seeked across within seconds instead of waiting out the break.
- **Sound of Twitch's Ad Player** - Twitch's separate client-side ad player element is muted as soon as it appears, not only at the moment a backup is first selected, so a late-attaching ad element no longer plays unsuppressed through the break.

## [9.7.4] - 2026-06-11

Fixed

- **False Ad Ends** - Midroll breaks no longer thrash through repeated false "ad ended" cycles; the end of a break is confirmed against the player's own playlist with a window that widens after each marker bounce.
- **Backup at Your Quality** - Ad-break backups play at your sustained quality instead of dropping to 360p for the whole break when the player had just rebooted onto a low rung.
- **Tracked Quality** - The sustained-quality tracker ignores ad-break playback, so a long break can no longer drag the tracked quality down to 360p for later breaks.
- **Freeze After Ads** - A frozen playhead with a buffered gap ahead (the post-ad audio-hole freeze) is skipped past within a few seconds instead of stalling for ~30 seconds.
- **Muted Media** - Media elements muted during ad recovery are always unmuted afterwards, even when Twitch detached them mid-break.
- **Recovery Checks** - Native-recovery probes no longer overlap or count stale results after a break ends.
- **Repeated Ad Reports** - The same stitched ad is no longer spoofed twice when markers bounce, and pod-complete accounting heals across the bounce.

Changed

- **Smoother Backup Playback** - Held backup playlists refresh just under the segment cadence, removing the per-segment micro-stalls at the backup live edge.

## [9.7.3] - 2026-06-11

Fixed

- **Post-ad reloads re-evaluate once a midroll chain settles** - When a quick midroll chain taught the extension that reloading the player after a backup escape was counterproductive, it stayed in pause/resume mode for the rest of the session and never tried a reload again. It now clears that state once the chain has ended, so a later isolated ad break can reload normally again while still avoiding reloads during an active chain.
- **Ad-completion spoofing no longer sends pod-complete more than once per pod** - When Twitch omitted the pod-length attribute, the once-per-pod completion signal could be sent on several polls. It is now sent once when the pod size is known and skipped entirely when it is not.

## [9.7.2] - 2026-06-11

Fixed

- **Backup stalls during quick consecutive midrolls now rotate to another player type** - When a stall was flagged mid-burst, the continuation path stepped aside but nothing consumed the flag or cooled down the stalled type, so the follow-up search re-picked the same type and the stuck flag kept the fast path disabled afterwards. The flag is now consumed and the stalled type cools down, so the search genuinely rotates.

Changed

- **Fewer network round trips during ad bursts** - The continuation path now serves the cached clean backup directly when it is under 2 seconds old, matching the other backup paths, instead of refetching on every playlist poll. This mainly helps low-latency streams, where polls arrive faster than once per second.

## [9.7.1] - 2026-06-10

Fixed

- **Ad-recovery reload backoff now actually downgrades to pause/resume** - It logged the downgrade but still hard-reloaded the player, so repeated recovery failures could reload every couple of seconds. The downgrade now performs the pause/resume and skips the reload.
- **The CSAI fast path now fires on every ad break** - Its per-break marker was never cleared, so only the first CSAI-only break per stream got the instant response; later breaks waited on a full backup search.
- **The backup search recovers when every backup type is cooling down at once** - The stale-cooldown reset existed but was never called; it now runs at the start of every backup search.
- **The worker fetch relay no longer throws on bodyless HTTP statuses** - Responses with status 101, 204, 205, or 304 are now rebuilt without a body.

Changed

- **Playlist Request Parameter** - `parent_domains` is only stripped from playlist requests when the access-token player-type rewrite is enabled.
- **Faster Twitch Responses** - Twitch GQL responses are returned to the page immediately; token-state inspection runs in the background.
- **Unused Helper** - Removed the unused `_incrementPlaylistMediaSequence` helper.
- **Regression Tests** - Added regression tests for the fixes above.

## [9.7.0] - 2026-06-10

Changed

- **Smoother playback during back-to-back midrolls** - When ads arrive in quick succession (a burst of short midrolls), the extension holds one continuous clean backup across them - but every poll during that window re-ran the full backup search (iterate player types → fetch → clean-verify) instead of the lightweight refresh, and that per-poll latency could let the player drain to the buffer edge and stutter briefly. During post-ad continuation it now refreshes the already-active backup directly first, falling back to the full search only if that backup goes stale or a stall is flagged. Result: fewer buffer-edge stalls across consecutive midrolls.
- **Checked Fast Refresh** - The fast refresh re-runs the exact same clean-playlist verification as the full search (rejecting any ad-marked / ad-metadata / known-ad-segment playlist) before serving, so it cannot serve an ad - it changes only how quickly the already-verified-clean stream reaches the player, not what is served. If a backup stall is flagged (the 9.6.6 force-refresh signal) it skips the shortcut and lets the full search rotate to another type. No change to ad detection or stripping.
- **Fast Refresh in the Console** - A trace reports each continuation fast-refresh and its latency (e.g. `Continuation fast-refresh: site (14ms)`), so the effect on consecutive-midroll smoothness is visible in the console.

## [9.6.9] - 2026-06-10

Fixed

- **Long ad-break backups no longer get stuck at the wrong quality** - During an extended ad - a long midroll pod, or any break that outlasts the visible ad cycle and enters a silent backup hold - the backup stream's quality was pinned to whatever resolution the player happened to be requesting when the hold began, then re-read repeatedly as the player adapted down to the low backup it was being fed. With no upward pressure while held, that target decayed and stuck low (e.g. 360p) for the entire break even though higher variants were available. (A channel-open preroll escaped this only incidentally: its cold-start player ramps upward, pulling the backup up with it.) The silent backup hold now targets the quality your connection has actually been sustaining on native playback - tracked as a recent high-water mark - or your explicitly chosen quality when one is set, so a held backup matches what you were really watching instead of collapsing to a low rung.

Changed

- **Backup at Your Usual Quality** - The hold targets sustained quality, never the top variant by default - so a viewer who was watching at 360p holds at 360p instead of being forced up to a 1080p stream their connection can't carry, while a viewer sustaining 1080p holds at 1080p. The tracked quality follows real adaptive bitrate up and down (with a short recency window, so a degraded connection is reflected within about a minute), is floored at 360p, and honors a manual quality selection. Scoped to the silent backup hold; the visible ad-recovery path and the Low Quality Fallback first-frame hold still track the live player. The existing stall-rotation recovery remains the safety net, and there's no effect on ad detection or stripping.
- **Tracked Quality in the Console** - A trace fires whenever the tracked sustained native quality changes (e.g. `Sustained native quality: 640x360 -> 1920x1080`), so the quality a hold will target is visible in the console. Backup selection traces continue to report the resolution served (e.g. `Selected: site @ 640x360`).

## [9.6.8] - 2026-06-10

Fixed

- **Backup streams no longer cold-start below 360p on prerolls** - The backup is fetched at the resolution of whatever native variant the player was requesting when the ad hit. On a channel-open preroll the player is still ramping up from its lowest adaptive rung (160p), so the backup faithfully matched 160p - visibly sub-360p video during the break. This was a second, distinct cause from the 9.6.7 fix (which only covered an unparseable target resolution); here the target was a valid-but-too-low resolution. A 360p quality floor now applies to backup selection: a sub-360p target is raised to the lowest available variant at or above 360p. Targets already at or above 360p, deliberate fixed-quality selections, and the unparseable-target path (which still serves the highest variant) are all unchanged.

Changed

- **Limits of the 360p Minimum** - The floor only raises the temporary ad-replacement backup and never lowers a target, so it cannot reduce quality; it has no effect on ad detection or stripping. When no variant at or above 360p is offered, the original target is kept. For a viewer on genuinely low bandwidth the brief backup may attempt 360p during the ad, with the existing stall-rotation recovery as a safety net.
- **Backup Quality in the Console** - Backup selection traces now report the resolution the backup is served at (e.g. `Selected: site @ 640x360`), and a separate trace fires when the 360p floor raises a sub-360p target, making the served quality visible in the console for troubleshooting.

## [9.6.7] - 2026-06-10

Fixed

- **Backup streams no longer drop below 360p when the target quality can't be matched** - The variant picker chose the stream closest to the player's target resolution, but when the target had no usable numeric resolution - only a quality name (e.g. your selected `1080p60`) that didn't exist in that backup playlist's ladder, or no target yet on a channel-open preroll - the "closest pixel area" math collapsed to zero and selected the smallest variant (160p) instead of the largest. It now serves the highest-quality variant whenever the target is unknown or unmatched, instead of the lowest.

Changed

- **Scope of the Quality Choice** - Selection with a valid target resolution is unchanged (exact match, else nearest by area); only the no-usable-target path changed, and it now favors the best available quality. No effect on ad detection, stripping, or the deliberate low-quality first-frame hold during recovery.

## [9.6.6] - 2026-06-10

Fixed

- **Stalled backup during a silent hold now rotates to another stream type** - When the native stream stayed ad-marked long enough to enter a silent backup hold and the pinned backup (e.g. `site`) then dried up - buffer drained to the edge with a frozen playhead - the page's stall detector set a force-refresh flag, but the silent-hold serving path ignored it and kept retrying the same ad-locked type every 2s, falling back to the stale cached window until it froze. The hold path now honors that signal: it cools down the stalled backup type and rotates `_findBackupStream` to a different one (`embed`/`popout`), giving playback a clean, advancing stream to land on instead of freezing on a drained cache.

Changed

- **Checked Backup Rotation** - Rotation only ever serves a backup that passes the existing clean-playlist checks, so no ad content can leak; if every type is ad-locked it still falls back to the cached backup exactly as before. The change is scoped to the silent-hold path and mirrors the force-refresh handling the active backup-search path already used.

## [9.6.5] - 2026-06-10

Fixed

- **Single-ad midroll breaks no longer get doubled by the post-escape reload** - After a CSAI backup escape, the extension soft-reloads the player to correct audio desync - but on some channels Twitch treats that reload as a new session and immediately serves another ad, so every midroll cost a player restart plus a second backup cycle. The extension now detects this: when a post-escape reload is followed within 30s by another ad break, it marks post-escape reloads counterproductive for that stream and downgrades them to a lightweight pause/resume resync (no new player instance, so Twitch does not serve a fresh ad). The full reload is still used until the pattern is observed, and verified-clean escapes that do not bounce keep the desync-correcting reload.
- **Duplicate "Suppressed N competing media element" log entries removed** - Re-running ad-recovery suppression re-counted and re-logged elements it was already muting, because the skip guard only matched paused elements. Already-suppressed elements are now re-muted defensively but counted and logged only once; the saved volume/mute state and single restore are unchanged.
- **Contradictory native-recovery trace clarified** - A clean recovery probe that had not yet reached the required consecutive-clean count was reported as "still ad-marked after max wait," contradicting the "Native recovery ready N/3" line logged the same instant. The hold log now reads "verifying clean; holding clean backup stream" when probes are coming back clean, and only says "still ad-marked" when they actually are.

Changed

- **Ad Blocking Unchanged** - All changes are recovery-bookkeeping and log-clarity refinements; ad detection, stripping, backup selection, and the spoof payloads are untouched, so no ad content can leak through.
- **Audio Sync Kept** - The post-escape reload downgrade only takes effect after observing a reload-triggered ad on that stream, and pause/resume still resyncs audio - the audio-desync protection the reload was added for is preserved.

## [9.6.4] - 2026-06-10

Fixed

- **Background-tab ad breaks no longer trigger player reloads** - The in-ad stall and frozen-playhead checks ran before the buffer monitor's hidden-tab guard, so a throttled background tab could misread a suspended decoder as a stall and reload the player - the same destructive hidden-tab restart the watchdog fix already removed elsewhere. These checks are now skipped while hidden, and their detection state is reset so a tab returning to the foreground cannot fire a false recovery on the first visible tick.
- **Pinned-backup stall recovery no longer exhausts itself for the rest of the session** - The 3-attempt re-search budget only reset when the backup type changed, so after three lifetime stalls on the same type the recovery silently stopped helping on every later ad break. The budget now resets once playback recovers and whenever the ad context clears, making the cap per stall episode instead of per session.
- **Ad-end marker bounce kept backup playback intact** - When ad markers briefly flickered back during recovery, the debounced backup-serving path returned a cached backup playlist without marking backup state, which dropped the seamless splice bridge and could serve a stale prior-break playlist. It now flags backup playback and only reuses the cached backup when it is fresh.
- **Multi-ad pods without a declared pod length now spoof every ad** - When Twitch omits `X-TV-TWITCH-AD-POD-LENGTH`, the per-poll ad count was mistaken for the whole pod size, so the completion-spoof early-out bailed after the first ad and left later ads in the pod unspoofed. The early-out is now gated on an explicit pod length.
- **Triggered player reloads are consumed by the correct stream** - A pending post-reload hint is now applied only to the stream it was issued for, preventing a second concurrent playlist (multi-stream pages) from absorbing it.

Changed

- **Ad Blocking Unchanged** - All changes remove false-positive recovery actions and tighten backup bookkeeping; ad detection, stripping, and the spoof payloads themselves are unchanged, so no ad content can leak through.
- **Real Stalls and Multi-Ad Pods** - Genuine stalls in a visible tab are still detected and recovered, and a real multi-ad pod is still fully spoofed when its pod length is present.

## [9.6.3] - 2026-06-10

Fixed

- **Background tabs no longer falsely declare the player worker crashed** - The worker heartbeat watchdog measured staleness from the last pong while browser timer throttling froze the page's ping schedule, so a backgrounded or just-refocused tab could hit the two-strike limit within seconds and hard-restart a healthy player. The watchdog now skips strike accrual entirely while the tab is hidden (it keeps pinging so a pong is ready on refocus) and only counts a strike when a concrete ping has gone unanswered for the full timeout while visible.
- **Worker-recovery player reloads now wait for the tab to become visible** - Reloading a player in a hidden tab left it half-initialized because throttled resume retries and autoplay restrictions prevented playback from sticking - the visible "player crash" after tab switches. Recovery still installs the degraded page-side fallback immediately; only the player restart is deferred.
- **Blob-injection failure detection no longer fires while hidden** - The initial heartbeat timeout reschedules itself until the tab is visible instead of declaring a throttled worker dead before it had a chance to answer.

Changed

- **Ad Blocking Unchanged** - Ad blocking is unaffected: playlist processing, fallback installation, and recovery attempt caps are unchanged - only the false-positive crash verdicts and hidden-tab player restarts are removed.
- **Dead Workers Still Recovered** - A genuinely dead worker in a visible tab is still detected and recovered within roughly 30 seconds via the same two-strike escalation.

## [9.6.2] - 2026-06-10

Fixed

- **Removed a pointless player restart when an ad cycle ends into a silent backup hold** - When native recovery probes stayed ad-marked and the worker ended the visible ad cycle while keeping the clean backup stream playing, the CSAI post-escape path still reloaded the player. The reload dumped a cleanly playing buffer and showed a loading spinner only to resume on the exact same held backup playlist. Silent-hold ends now skip that reload, matching the extended-hold path that already kept playback untouched.

Changed

- **Served Playlists Unchanged** - Playlist content served during and after holds is unchanged - the held backup keeps playing until the native playlist is verified clean, so no ad content can leak through this change.
- **Reloads That Stay** - Verified-clean CSAI escapes still perform the post-escape soft reload that prevents audio desync after backup playback, and autoplay/HEVC holds still reload at restore time via the existing `NativePlaybackRestored` path.

## [9.6.1] - 2026-06-09

Fixed

- **Leftover Ad Segments** - Known ad segment URLs are now stripped even when a fallback/native recovery path skips automatic full-playlist stripping, preventing explicit ad media lines from surviving in modified playlists.
- **Requests That Never End** - Token, backup and native-recovery fetches now keep their timeout active through response-body reads, so a response that hangs after headers cannot stall recovery indefinitely.
- **Popup Bridge** - The MAIN-world popup bridge now accepts only the session token generated by the extension page context, closing the race where an arbitrary page message could claim the bridge first.
- **Translation Source** - The TypeScript popup translation source now matches the shipped shortened "Report a bug." labels.

## [9.6.0] - 2026-06-09

Added

- **Retro synthwave theme with a popup theme picker** - Two clickable color circles in the popup header switch between the new default Retro theme and the original Neon theme. Retro uses a cohesive magenta/cyan palette on deep indigo with soft neon glows, a subtle grid, and CRT scanlines and blocky animated controls. The selected theme is persisted in local storage.
- **Chromatic aberration glitch animation on the Retro title** - The "TTV AB" title in Retro theme now has a subtle color-separation glitch effect - magenta shifts left, cyan shifts right - using compositor-only `text-shadow` animation that fires every 1.7s.

Changed

- **Retro motion now runs smoother at native refresh rate** - Scanline flicker, status-dot pulse, and donate-button pulse animations now favor compositor-friendly properties (`opacity`/`transform`) with `will-change` hints for GPU promotion. The Retro title keeps its chromatic aberration glitch effect.
- **"Report a bug." translations shortened across all 11 locales** - Natural, concise equivalents replace the longer "Found a Bug? Report it" phrasing so the button fits on one line in all languages (es: "Reportar un error", fr: "Signaler un bug", de: "Fehler melden", pt: "Relatar um bug", it: "Segnala un bug", ja: "バグを報告する", ko: "버그 신고하기", zh-CN: "报告 Bug", zh-TW: "回報錯誤", ru: "Сообщить об ошибке").
- **Reduced Motion and Default Theme** - Retro animations honor `prefers-reduced-motion`, and the picker dots scale/glow on hover and selection. Retro is now the default popup theme for new installs; the original Neon theme remains selectable.

## [9.5.0] - 2026-06-09

Fixed

- **Brief first-frame black screen on consecutive ad breaks** - Backup search now prefers a recently verified clean non-autoplay backup type for the same stream before cold source candidates, so repeated breaks can avoid wasting seconds on source types that just returned ad-marked playlists.

Changed

- **Backup Type Still Checked** - The remembered backup type is still re-fetched and checked for playable, ad-free media before it can be selected.
- **Autoplay Not Preferred** - `autoplay` is never preferred by this fast path, preventing the previous autoplay-first stall tradeoff from returning.
- **Unusable Backup Types Skipped** - Stale, cooling-down, or currently ad-marked backup types are skipped.

## [9.4.4] - 2026-06-09

Fixed

- **Pinned autoplay recovery now rotates during the LQ dwell window** - When pinned-stall recovery cools down `autoplay`, the worker releases the autoplay-only hold so the next backup search can move to another clean source instead of reusing the same starving fallback.
- **Degraded page-side fallback catches more Twitch ad markers** - The worker-crash fallback now uses the broader parser ad-marker detection and can exit cue-out ad blocks on `#EXT-X-CUE-IN`, covering more ad playlists when the worker is unavailable.

Changed

- **Regression Tests** - Added regression tests for stalled autoplay dwell release and degraded fallback marker stripping.

## [9.4.3] - 2026-06-08

Fixed

- **Pinned autoplay fallback recovers from thin-buffer starvation** - The pinned-backup stall monitor now requires safe buffer headroom before treating buffer or playhead progress as healthy, so a clean `autoplay` backup that advances at the live edge still triggers backup rotation instead of repeatedly stalling.

Changed

- **Regression Test** - Added a regression test for the Twitch `Playhead stalling` shape where the playhead and buffer edge both advance but the buffer remains drained.

## [9.4.2] - 2026-06-08

Fixed

- **Native recovery probes can no longer hang playlist delivery** - The worker now bounds the native usher and stream probes with the existing timeout wrapper, so a stalled Twitch recovery request fails fast instead of holding the intercepted M3U8 response.
- **SPA navigation hooks survive Firefox BFCache restores** - After `pagehide` unhooks history methods, `pageshow` now reinstalls the SPA navigation bridge and resyncs page context so workers keep receiving current channel/VOD state.
- **Instant worker crashes now recover automatically** - Explicit worker errors, missed startup heartbeats, and watchdog failures now share the same crash recovery path, install the page-side M3U8 fallback immediately, and defer reload recovery until the cooldown expires instead of dropping replacement-worker crashes.
- **Worker injection validation now covers the native recovery helper chain** - Build guards now fail loudly if a direct helper used by native recovery is removed from the injected worker bundle.

Changed

- **Regression Tests** - Added regression tests for bounded native recovery probes, BFCache SPA navigation rehooking, instant worker crash fallback, and cooldown-delayed worker recovery.

## [9.4.1] - 2026-06-08

Fixed

- **Ad spoof accounting now caps at the declared pod length** - If Twitch exposes more unique stitched-ad DATERANGEs than the playlist's `X-TV-TWITCH-AD-POD-LENGTH`, the worker stops spoofing once the pod is complete instead of sending or logging impossible totals such as `5/2 pod`.
- **Pinned backup stall detection now treats safe playback progress as healthy** - A backup stream with an advancing playhead and safe buffer headroom no longer forces a backup re-search only because the buffer edge has not moved.

Changed

- **Regression Tests** - Added focused regression tests for ad-spoof pod capping and pinned-backup stall progress detection.

## [9.4.0] - 2026-06-08

Fixed

- **Disabled low-quality fallback no longer leaks ads when every source backup is ad-marked** - Source-tier backups are still tried first, but `autoplay` is restored as an emergency last-resort candidate so the popup contract remains true without bringing back autoplay-first stalls. ([#32](https://github.com/GosuDRM/TTV-AB/issues/32))
- **Ad-marked backup playlists are no longer promoted as fallback** - If a backup playlist still contains Twitch ad markers, it is cooled down instead of being treated as a usable fallback that can leak when stripping has no clean cache.
- **Empty stripped playlists now serve an empty hold segment instead of the original ad playlist** - When no clean backup or native playlist is cached, the worker keeps ads out of playback while the next backup search/recovery poll runs.
- **Autoplay backup holds now release after the LQ dwell window** - When autoplay is explicitly enabled and wins a clean backup, it is no longer held until native ad-end detection succeeds. After the short dwell window, source-tier backups can be tried again so playback does not sit on a stalled autoplay playlist.
- **Autoplay backups participate in pinned-stall recovery** - Autoplay is now pinned like other backup types, and a stalled autoplay selection can be cooled down and rotated away from instead of being invisible to the monitor.
- **Worker heartbeat recovery is less trigger-happy** - Startup heartbeat timeout now matches the watchdog timeout, and a late worker gets one retry before being marked crashed and reloading the player.

Changed

- **Build Checks and Tests** - Build validation now guards the newly direct worker-injected autoplay/hold dependencies, and tests cover emergency autoplay, ad-marked fallback rejection, empty-playlist hold recovery, dwell-window release, and heartbeat miss reset.

## [9.3.8] - 2026-06-07

Fixed

- **Worker crash recovery now has a real lifecycle** - Recovery attempts are counted per playback context instead of per Worker object, so repeated replacement workers cannot reset the cap and loop player reloads indefinitely.
- **Missed worker heartbeats recover through the same player-reload path** - A worker that never replies is quarantined, the page-side M3U8 fallback is installed, and a context-checked recovery reload is scheduled so Twitch can create a fresh connected worker.
- **SPA navigation no longer leaves crash recovery tied to an old channel** - Page context updates are mirrored onto tracked worker objects, and late messages from crashed workers are ignored.

Changed

- **Worker Recovery Limit** - The worker recovery cap now resets only after the replacement worker stays healthy for 60s, and tests cover the cap, stable reset, and page-context tracking behavior.

## [9.3.7] - 2026-06-07

Fixed

- **Low-quality fallback no longer stalls while high-quality backups are probed** - After the clean `autoplay` fallback won during an ad, the next playlist polls could still spend several seconds checking source-tier backups before returning a fresh playlist. On a thin live buffer, that delay let the playhead catch the buffer end and Twitch logged `Playhead stalling`. The active ad-cycle now holds `autoplay` as the only backup candidate and refreshes it directly until the ad ends.
- **Low quality → high quality recovery avoids mid-ad source hitches** - The extension now defers high-quality restoration to the existing ad-end recovery path instead of swapping from the low-quality fallback to a source-tier backup while the ad cycle is still active.

Changed

- **Build Check** - Build validation now tracks the new autoplay-hold helper so worker injection fails loudly if the helper is omitted from `hooks.ts`.

## [9.3.6] - 2026-06-07

Fixed

- **Occasional loading circle during ad breaks is gone** - When the extension swapped to a clean backup stream, it captured that backup's media playlist once and replayed the exact same bytes on every subsequent playlist poll for up to 15s (and 4s/20s in the silent-hold and ad-end-wait paths). A live HLS media playlist has to keep advancing - new segments, a higher `#EXT-X-MEDIA-SEQUENCE` - roughly every target-duration (~2s); a frozen snapshot let the player buffer only the ~4s of segments it contained and then starve, leaving the playhead stuck (Twitch's own player logged `Playhead stalling at 3.95, buffer end 3.97` for tens of seconds). The active backup variant's media playlist is now re-fetched on the live cadence (`_BACKUP_MEDIA_REFRESH_MS`, 2s) in all three substitution paths, so the buffer keeps growing the way it would on a real live stream.
- **A stalled backup now rotates to a working type instead of looping on the broken one** - When the playhead-stall watcher fired, the forced re-search re-ordered the stalled type to the front and re-selected it; after 3 attempts it logged "re-searches exhausted, leaving stream as-is" and stopped, so the stream only recovered ~40s later when an unrelated ad-marked cooldown happened to free the type. The stall force-refresh now puts the stalled type on a short cooldown (`"stalled"`, 10s) so the very next search skips it and advances to the next type (e.g. `site` → `embed`).

Changed

- **Playback recovery now runs during ad breaks, not only between them** - All of the video-element recovery (pause/play nudge, live-edge reload) lived behind a guard that returned early whenever an ad was active, so a frozen backup mid-ad had no element-level recovery at all - the only in-ad action was a source re-search. A new in-ad watchdog samples the video element during ad cycles; if the playhead stays frozen on a drained buffer (buffer end within the live-edge danger zone) for ~5s it issues a pause/play nudge, repeats once, then reloads the player at ~15s - regardless of ad state. Worst-case recovery drops from ~40s to ~15s, and most stalls are now avoided entirely by the live playlist refresh above. ([#33](https://github.com/GosuDRM/TTV-AB/issues/33))

## [9.3.4] - 2026-06-07

Fixed

- **No more 5-12s loading circle on preroll** - The cold-start autoplay-first strategy (pin autoplay as the first backup on a fresh ad cycle for a fast first-frame) was the source of the silent autoplay-gate stalls that froze the playhead at ~3.97s while Twitch's "Autoplay is only allowed when approved by the user…" UI sat in the background. Autoplay is now appended as last-resort on a fresh ad cycle, so Source-tier backups (site, embed, popout, mobile_web) are tried first. The LQ→HQ dwell window still uses autoplay-first (continuation case where autoplay is already pinned and we don't want to flicker back to HQ), but that path doesn't re-hit the autoplay-gate. Trade-off: ~500ms slower first clean frame in the rare case autoplay would have been the cleanest backup; gain: 5-12s loading circle eliminated on every preroll that hits the gate.

## [9.3.3] - 2026-06-07

Fixed

- **Long ad sessions ended faster** - The native-playlist recovery loop used to wait up to 90s for Twitch to serve a clean playlist, even when every probe came back ad-marked. A new per-cycle counter caps the wait at 6 failed probes (~24s on the typical 4s poll cadence); the cycle then ends the same way it would have at 90s.
- **Less probing during a clean-pinned hold** - The clean-backup cache windows (3s post-ad-start, 1.5s in the ad-end wait loop) were shorter than Twitch's playlist poll cadence, so every poll triggered a fresh backup search. Raised to 15s and 20s - non-pinned types no longer burn token/usher requests on each poll while a pinned backup is still serving.

Changed

- **Shorter Logs** - Trace log noise reduced. `Cooling down: <type>` and `Whitelisted variants for <type>` now log at most once per (type, ad-cycle) pair instead of on every poll.
- **Pinned backup stalls switch backups within ~3s** - A new playhead-watcher in the buffer monitor samples the video element every 1.5s during active ad cycles. If the pinned backup's buffer stops growing for 3s (the symptom Twitch reports as "Playhead stalling"), the watcher forces a fresh backup search via a new `UpdateBackupSearchForceRefresh` bridge message. Previously the 15s post-ad-start cache window hid this stall for the full window.
- **No more runaway re-searches on a broken stream** - When the watcher fires and a re-search picks the same broken backup, it caps at 3 attempts per pinned type. The 3rd attempt logs a one-time "re-searches exhausted, leaving stream as-is" warning and goes silent, avoiding worker load and log spam when no clean fallback is available.

## [9.3.2] - 2026-06-07

Fixed

- **Brief "Playhead stalling" freeze when the stream switches to the ad-free backup** - To block an ad, the extension swaps the player's playlist over to a clean backup stream without reloading the player. That backup comes from a different Twitch encoder, so its video segments carry their own internal timestamps that don't line up with the stream you were just watching - and the playlist never told the player that the timeline jumps at the swap point. Without that signal, the player couldn't place the incoming segments next to what it had already buffered, so it drained the buffer and rebuilt from scratch; for a fraction of a second there was nothing to play and Twitch's own player logged `Playhead stalling at X, buffer end X+0.04s`. The swapped-in playlist now carries the standard HLS discontinuity marker (`#EXT-X-DISCONTINUITY`) at the exact splice point, and that marker is kept consistent as the playlist refreshes during the ad. The player now resets its timing at the boundary and appends the backup stream right after the current buffer, so the source swap no longer empties it - the switch is seamless. This is the underlying swap-time stall that the 9.3.1 buffer-dwell change reduced but did not fully eliminate.

## [9.3.1] - 2026-06-07

Fixed

- **Brief "Playhead stalling" freeze during the LQ→HQ quality upgrade** - During an ad, the extension first plays a low-quality 360p backup stream (so you get a clean video instantly) and then upgrades to high quality once a clean HQ source is available. The upgrade was happening the moment any HQ candidate was found - but at that point the LQ stream had only been buffering for a few seconds, so the player's buffer was thin. Switching sources emptied the buffer, the player started rebuilding the new HQ source from the live edge, and for a moment there was nothing to play: Twitch's own player reported `Playhead stalling at X, buffer end X+0.04s` and the screen froze for a fraction of a second. The extension now holds the LQ stream for at least 8 seconds before allowing the upgrade. By that time the buffer is comfortably full (5–10 seconds of pre-rolled video), so the source swap no longer drains it. The upgrade itself still happens the moment a clean HQ stream is found - you just don't see the freeze.

## [9.3.0] - 2026-06-07

Changed

- **Near-instant clean video when you open a channel that's showing an ad** - Opening a channel mid-preroll could leave you staring at a black screen for ten seconds or more before any video appeared. Here's why: to get an ad-free stream, the extension requests the broadcast as one of several different Twitch "player types," and during a preroll every one of the standard types is ad-marked - so it tried them one at a time (each needing its own token and playlist fetch) and only reached the single reliably-clean source last. It now goes to that reliable clean source **first** whenever it doesn't already have a fresh ad-free stream to show, which brings the first frame down from roughly ten seconds to about two. Playback starts at a lower quality (360p) and then upgrades to your normal quality automatically and seamlessly the instant the ad window clears - no player reload and no flash of an ad. The same fast path now kicks in for mid-stream ads too, so recovery between ad breaks is quicker.

## [9.2.3] - 2026-06-06

Fixed

- **Firefox ad breakthrough during full-pod ad breaks** - When Twitch serves ads on every player variant simultaneously (site, embed, popout, mobile_web), the extension switches to a clean backup stream - but on Firefox, the injected Worker occasionally failed to load because the blob: URL was created without an explicit MIME type (defaulting to `text/plain`), causing Firefox to attempt XML parsing and throw a SecurityError. Additionally, the blob URL was revoked after only 500ms - sometimes before the Worker finished loading its ~100KB of injected code. Now: the blob is created with `type: "text/javascript"`, revocation is delayed to 30 seconds, and a 3-second heartbeat check detects if the Worker never initialized. If the heartbeat is missed, the Worker is terminated and a page-side M3U8 fetch override is installed as degraded ad-blocking - it strips `stitched-ad` segments directly from playlist responses without needing the Worker at all. ([#32](https://github.com/GosuDRM/TTV-AB/issues/32))

## [9.2.2] - 2026-06-06

Changed

- **Release Focus** - This is a reliability and correctness release focused on the worker layer and player recovery. No changes to how ads are detected or stripped.
- **Unused Buffer Fix Text** - Removed unused "Buffer Fix" interface text (4 strings across all 11 languages) that no longer corresponds to anything in the UI.

Fixed

- **Crashed playback workers now actually recover** - Twitch runs ad-blocking inside a Web Worker, and the extension watches that worker for crashes - but the watchdog was effectively broken in two ways. It "pinged" the worker by posting a message, but posting to a dead or frozen worker never fails, so the check always passed and a hung worker was never noticed. And when a worker did crash, recovery spawned a brand-new worker that Twitch had no idea about - Twitch kept talking to the dead one - so playback stayed broken while the logs claimed success. Now: workers reply to a liveness ping with a pong, the watchdog only flags a worker once no pong has come back for 15 seconds, and recovery reloads the player (the one action that makes Twitch spin up a fresh, fully-connected worker). A 30-second cooldown keeps a persistently broken stream from looping reloads.
- **The "Ads Blocked" total no longer overshoots after a brief disconnect** - When the in-page messaging bridge dropped for a moment, queued counter updates were merged by adding their increments together with no ceiling, so when the bridge reconnected the displayed total could jump well past the real number. The merged increment is now capped to the true running total.
- **The stream you're watching is no longer evicted from the worker's cache** - The worker keeps a URL→stream lookup table; when it filled up it discarded the oldest inserted entries, which could include the currently-playing stream and cause brief moments where ads slipped through. It now discards the least-recently-used entries instead, so the active stream always stays cached.
- **Hardened the statistics counter against tampering** - The background service worker accepted "add to my blocked-ad count" messages without checking who sent them, so in principle any script running on a Twitch page could inflate your counter or unlock achievements. It now only accepts those messages from the extension itself.
- **The popout and Picture-in-Picture hooks can no longer break Twitch's own interface** - The extension wraps `window.open` and Picture-in-Picture to track when playback hands off to a second window. If one of its internal checks ever threw, the error could bubble up into Twitch's code and break things like login popups, clip sharing, or entering PiP. Both hooks now fail safe and always fall back to the browser's native behavior.
- **Recovery timers now respect channel switches** - A few post-ad and player-handoff timers acted on whatever stream happened to be loaded when they fired, so switching channels quickly could pause or seek the new stream by mistake. These timers now cancel themselves the moment you navigate away.
- **Rare popup race** - Closed a rare popup race where the "are you sure you want to disable Low Quality Fallback?" confirmation could be skipped on a later toggle.

## [9.2.1] - 2026-06-02

Changed

- **Low Quality Fallback Off by Default** - "Low quality fallback" toggle now defaults to **disabled**. The previous default (enabled) caused a proactive 360p switch for every ad, which most users found jarring on channels where high quality was available. With the last-resort autoplay injection (below), the system already falls back to 360p automatically when every primary source is ad-marked, so disabling the toggle by default gives a cleaner native-first experience while still preventing black screens. Enable the toggle to opt back into proactive 360p switching during ads.

Fixed

- **Low Quality Fallback Text** - Info modal text for "Low quality fallback" was stale: the warning claimed disabling "may cause a black screen or frozen video during ads", but the last-resort autoplay injection (below) already prevents that. The description and warning are rewritten across all 11 locales to reflect the new default and the actual behavior in both states.
- **Preroll Ads With the Fallback Off** - Ads leaking through during preroll when "Low quality fallback" is disabled: the 9.2.0 emergency autoplay injection relied on `LoggedBackupAdsByType` being populated (all primary types ad-marked), but the check ran before the main loop, so on the first call it never fired. The injection is now unconditional when the toggle is off - autoplay is appended to the backup-search order as a last-resort type, after the configured types. When all configured types are contaminated, the loop reaches autoplay, finds a clean LQ stream, and the existing seamless-hold path (`IsHoldingBackupAfterAd` → `NativePlaybackRestored`) transitions cleanly back to HQ native playback when the ad cycle ends - same UX as when the toggle is enabled, with no ad flash and no black screen.

## [9.2.0] - 2026-06-02

Fixed

- **Ads With the Fallback Off** - Ads leaking through when "Low quality fallback" is disabled: the emergency autoplay injection (gated on `!DisableAutoplayBackup`) never fired with the toggle off, so when all primary types (embed/popout/site) were ad-marked the system promoted an ad-marked `embed` fallback. The injection now triggers whenever all primary types are contaminated, regardless of the toggle, and logs the override. The injected LQ stream serves as the seamless-hold source until the ad ends.
- **Ad-Marked Fallback in the Cache** - Seamless LQ→HQ hold corrupted by ad-marked fallback cache: `_findBackupStream` stored any candidate promoted to the fallback slot in `LastCleanBackupM3U8` regardless of whether the type was in `LoggedBackupAdsByType`. This poisoned the parser's empty-playlist recovery (which falls back to the original playlist to "prevent stall"), causing the exact ad-flash loop visible in the log spam `[Recovery] Empty playlist after stripping ads; falling back to original playlist to prevent stall`. Fallbacks are now only cached as "clean" when their player type is not known to be ad-marked, so the seamless-hold → `NativePlaybackRestored` path engages only with truly clean sources.

## [9.1.5] - 2026-06-02

Fixed

- **Toggles Turning Back On** - Low Quality Fallback and Ad Spoofing toggles no longer silently re-enable in freshly-spawned Twitch workers: the worker state seed in `_hookWorker` set `IsAdStrippingEnabled` but omitted `DisableAutoplayBackup` and `DisableAdSpoofing`, so any worker created after the toggle was set (player reload, SPA navigation, or initial page load with the toggle already off) reverted to the default and re-enabled the feature. Both flags are now seeded at worker creation alongside `IsAdStrippingEnabled`; the `UpdateAutoplayBackupState`/`UpdateAdSpoofingState` messages continue to patch already-running workers.

## [9.1.4] - 2026-05-28

Fixed

- **Hooks in Step With Chrome** - Synced 6 accidental hooks.ts divergences from main: deviceId hex validation, proper gql.twitch.tv URL parser, missing worker function injections (_forceClearBackupCooldownsIfStale, _incrementPlaylistMediaSequence, _fetchWithTimeout), previousMediaKey cleanup with object-type guards.
- **Firefox Package Scripts** - Removed stale zip:chrome and package:chrome scripts from Firefox package.json.

Changed

- **Debug Output** - Removed debug console.log statements from autoplay backup toggle flow in popup.ts.

## [9.1.3] - 2026-05-28

Fixed

- **Old Stream After a Second Ad** - Consecutive ad stale stream: when a second ad arrives within the 8-second post-ad continuation window, the "buffer drain prevention" path and the 3-second backup search cooldown both served stale cached playlists from the previous ad cycle, causing the user to watch past stream content. Both paths now skip cached returns during post-ad re-entry so a fresh backup search runs immediately.

## [9.1.2] - 2026-05-27

Fixed

- **Fallback Toggle** - Low quality fallback toggle now correctly filters autoplay from backup search when disabled.
- **Reload on Turning the Fallback Off** - Reload trigger on fallback disable no longer blocked by unreachable pinned-type guard.

## [9.1.0] - 2026-05-27

Added

- **Locked Sub-Toggles** - Real-time sub-toggle locking: Ad Spoofing and Low Quality Fallback settings now automatically grey out and disable when the master Ad Blocking switch is turned OFF, ensuring clean UI state tracking. Help/information `i` icons remain fully active and clickable under all states ([#27](https://github.com/GosuDRM/TTV-AB/issues/27)).
- **Return to Full Quality** - Automatic player soft-reload: Disabling the Low Quality Fallback toggle while the stream is actively playing on a 360p backup now immediately triggers a non-disruptive, soft reload of the Twitch player under the hood to return you to your native high-quality stream instantly ([#26](https://github.com/GosuDRM/TTV-AB/issues/26)).

Fixed

- **Fallback Turned Off by "Got it"** - Fixed a bug where clicking "Got it" in the Low Quality Fallback information tooltip would inadvertently turn the feature toggle OFF. The modal context is now fully distinguished between informational reading and disabling warnings ([#25](https://github.com/GosuDRM/TTV-AB/issues/25)).
- **Popup Crash on Start** - Fixed a crash during popup initialization caused by a Temporal Dead Zone (TDZ) reference order mismatch on the backup toggle variable declaration ([#25](https://github.com/GosuDRM/TTV-AB/issues/25)).
- **Popup Crash on Load** - Fixed a crash during popup load caused by a missing translation container element by restoring `<div id="infoText">` back to the DOM and hiding it cleanly via CSS ([#27](https://github.com/GosuDRM/TTV-AB/issues/27)).
- **Clipped Popup Windows** - Relocated popup modals to the root of `<body>` to stop rounded-corner container border clipping under modern browser layouts ([#27](https://github.com/GosuDRM/TTV-AB/issues/27)).

Changed

- **Translation Review** - Comprehensive line-by-line translation audit of all 11 supported locales.
- **More Natural Translations** - Polished and refined translation flows in German (`de`), Spanish (`es`), Portuguese (`pt`), Italian (`it`), Japanese (`ja`), Korean (`ko`), and Russian (`ru`) to use precise, highly natural tech and adblocking phrases (e.g. `"Qualitäts-Fallback"`, `"Werbe-Spoofing"`, and unified modal confirmations).

## [9.0.9] - 2026-05-27

Fixed

- **Audio Out of Sync After a 360p Backup** - Backup hold recovery no longer causes A/V desync when autoplay (360p) was the active backup - `HevcReloadPendingAfterHold` now set when backup player type is autoplay, triggering a hard reload with fresh MediaSource on native restoration instead of an in-place stream swap that corrupts the WASM AVC decoder.
- **Player Rebuilt After a 360p Backup** - `NativePlaybackRestored` handler passes `newMediaPlayerInstance: true` during autoplay recovery reload, ensuring the WASM worker is torn down and re-initialized on the native source-quality stream.

## [9.0.8] - 2026-05-23

Fixed

- **Backup Addresses Kept** - `_resetStreamAdState` no longer clears `BackupVariantUrls` whitelist on ad-end reset - prevents cached encodings from leaking backup variant URLs and causing backup media playlists to be misidentified as native.
- **Backup Addresses Restored** - `_findBackupStream` re-populates `BackupVariantUrls` from cached encodings when reusing a previously fetched master playlist - ensures backup media playlists pass through the `isBackupUrl` gate on consecutive ad breaks.
- **Stream Position After a Reload** - Consecutive midroll backup search no longer contaminates `LastCleanNativeM3U8` with backup stream content, fixing stream position corruption on post-reload ad detections.

## [9.0.7] - 2026-05-21

Changed

- **Fewer Monitor Ticks** - Buffer monitor now throttles to 900ms during steady-state playback (zero stall signals, valid cached player, no post-ad recovery). Drops back to the configured 600ms cadence on the first stall signal. ~33% fewer monitor ticks on healthy streams; worst-case stall detection moves from 3.0s to 3.3s.
- **Cached Player** - Preserve the cached React player reference across transient buffer-monitor skip ticks (idle context, buffer fix disabled, non-live, ad-active). Counters still reset; only the cache lifetime changed. Eliminates fiber-tree re-walks after every ad break and idle interval.

Fixed

- **Faster Player Lookup** - `_findReactRoot` caches the `#root` DOM node and React fiber container key at module scope, re-validating via `isConnected`. Removes a `document.querySelector('#root')` and an `Object.keys()` scan on every `_getPlayerAndState` call.
- **One Player Search** - `_getPlayerAndState` collapses three independent React fiber DFS walks (player wrapper, direct state, fallback state) into a single multi-constraint walk with short-circuit termination when all predicates are satisfied.
- **Faster Ad Checks** - `_hasExplicitAdMetadata` now uses a single compiled regex alternation in place of eight sequential `String.prototype.includes` calls. Hot path: runs on every M3U8 response and was previously also invoked per line inside `_stripAds`.
- **Lighter Playlist Scans** - `_stripAds` skips the per-line ad-metadata scan entirely when the whole-text check found nothing, and only tests tag lines (charCode 35 = `#`) when it does run. Drops up to N regex tests per playlist refresh to zero on clean streams.
- **Playlist Split Once** - `_stripAds` no longer splits the playlist text twice - the redundant `text.split('\n')` inside `_playlistHasKnownAdSegments(text)` was reusing the same input the strip loop had already split. New `_playlistLinesHaveKnownAdSegments(lines, options)` accepts pre-split lines.
- **Fewer Copies per Playlist** - `_stripAds` builds its output via a single forward pass instead of `lines.filter(...).some(...).join(...)`. One fewer intermediate array allocation per playlist; same return shape.
- **Simpler Address List** - `_getPlaylistUrlAliases` returns at most 4 strings - dropped the `Set` plus spread copy in favour of an array with `indexOf` dedupe.

## [9.0.6] - 2026-05-21

Added

- **TwitchNoSub Support** - Worker-hook coexistence with [TwitchNoSub](https://github.com/besuper/TwitchNoSub) - `_isValid` now accepts wrappers matching an AND-combined signature whitelist, allowing TwitchNoSub to chain on top of TTV-AB's `window.Worker` hook so users can run both extensions simultaneously ([#19](https://github.com/GosuDRM/TTV-AB/issues/19)).

## [9.0.5] - 2026-05-21

Fixed

- **Ad Flash on Prerolls** - First poll now awaits backup search synchronously instead of fire-and-forget + stopgap - eliminates all ad-flash leakage paths on prerolls. Player sees loading spinner until clean backup arrives, then plays clean stream directly.
- **Playlists Without Headers** - `_extractPlaylistHeaders` now returns minimal `#EXTM3U\n` fallback instead of null when no headers found - prevents original ad-marked playlist from leaking through when LL-HLS PART-only or malformed playlists have no headers before segments ([#20](https://github.com/GosuDRM/TTV-AB/issues/20)).

## [9.0.3] - 2026-05-21

Fixed

- **Headers Only During Searches** - Stopgap during backup search now returns headers-only playlist instead of ad-marked text on both first request and all subsequent refresh requests.

## [9.0.1] - 2026-05-21

Added

- **Embedded Players** - Embedded-player support: content scripts now inject into all frames matching `*.twitch.tv`, enabling ad-blocking on multistream viewers (e.g. [twitchtheater.tv](https://twitchtheater.tv/)) that embed the official `player.twitch.tv` iframe ([#16](https://github.com/GosuDRM/TTV-AB/issues/16)).
- **Scripts in All Frames** - `all_frames: true` declared on both MAIN and ISOLATED content scripts; build-time manifest validator updated to match.

## [9.0.0] - 2026-05-21

Fixed

- **Stable Version Restored** - Ad-blocking pipeline restored to stable working version - zero decoder corruption.
- **Buffering During Ads** - Fixed persistent buffering and slideshow playback during ad breaks on certain streams ([#18](https://github.com/GosuDRM/TTV-AB/issues/18)).
- **Empty Playlists** - Empty playlist fallback returns original content instead of header-only to prevent player stalls.
- **All Player Types Checked** - Backup search now checks all 5 player types (including autoplay 360p) for clean streams.
- **Black Screen on a New Channel** - Eliminated brief black screen when first loading a channel - backup search now starts immediately with stripped native as stopgap (~100% faster channel load).

Added

- **Fast Path for Live-Only Breaks** - CSAI fast path for all-live ad breaks - strips tracking URLs from native and returns directly with no stream switch.
- **Ad Segment Cache** - Ad segment caching preserves playlist structure for stable playback.

## [8.8.3] - 2026-05-20

Fixed

- **Fast Path That Never Ended** - CSAI Fast Path sticky loop: properly reset the CSAI flag when exiting early due to empty or too short playlists, preventing player buffer freezes.
- **Endless Token Requests** - Fallback backup stream searching: reset the fallback filler count whenever a stripped playlist contains valid segments, preventing infinite token re-fetch loop locks.
- **Midroll Ads on Stream Switches** - Midroll ad leakage: require refreshed backup stream playlists to be clean and verified, successfully blocking late-entering midrolls on stream switches.
- **Test Setup Types** - Vitest configuration type safety: standardized the mock AdSegmentCache in setup files to Map matching the production environment.

Changed

- **Faster Playlist Parsing** - Playlist parsing performance: optimized HLS segment cache validation by passing pre-split arrays directly to avoid redundant split overhead on large VOD files.

## [8.8.1] - 2026-05-20

Fixed

- **Identical Playlists** - Stripped playlists now pass through even when identical to source - removes an unnecessary identity guard that rejected valid stripped results.
- **Blocked Live Segments** - Live-segment lockout cleared when stripping produces empty playlist - allows next poll to retry instead of getting stuck.
- **Fallback Streams** - Fallback backup streams no longer mark the stream as using backup - prevents recovery confusion.

## [8.8.0] - 2026-05-19

Fixed

- **Ads During the Backup Search** - Ad leak during backup search - cached clean playlists served with incremented media sequences while worker searches for backup.
- **Worker Hangs** - 3500ms fetch timeouts on all Twitch Usher, GQL, and stream requests.
- **Duplicate Searches** - A guard prevents redundant searches when multiple m3u8 requests arrive simultaneously.
- **Empty Segments Made Locally** - Empty segments now created in-memory (Blob URL) instead of network fetch, eliminating round-trip delay during ad replacement.
- **Gaps Left by Ads** - Stripped ad segments insert alternating DISCONTINUITY markers to help the video decoder handle segment gaps.
- **Shorter Silent Filler** - Silent filler format changed from 2 long segments to 6 short 1-second segments with DISCONTINUITY for smoother recovery.
- **Limited Token Requests** - Backup search retry loop removed, fresh-token fetch cap added to prevent excessive API calls.

Changed

- **Ad Spoofing On by Default** - Ad spoofing now enabled by default - sends fake ad-watch beacons to reduce anti-adblock fingerprinting.
- **Firefox Packages** - Build process auto-generates .xpi and source .zip during packaging.
- **Slower Recovery Checks** - Native recovery probe cooldown increased (250→500ms min, 750→1500ms default).
- **Fallback Rules** - Fast-fallback promotion policy default fixed, autoplay player type properly flagged for downstream recovery.
- **Faster Return in Low Latency** - Low-latency recovery min clean playlists reduced (12→6) for faster post-ad resume.
- **Shorter Search Logs** - Verbose token error payloads removed from backup search logs.

## [8.7.1] - 2026-05-19

Added

- **360p as the Last Resort** - "autoplay" (360p) player type as last-resort backup when all Source types are ad-marked.
- **Limited Filler** - Fallback filler cycle cap (5 cycles) - triggers player reload instead of Error #2000 crash.

Fixed

- **Client-Side Ads** - CSAI ad leaks: fallback path force-strips segments, serves silent filler on empty result.
- **Silent Video for Empty Playlists** - Empty playlists after stripping serve silent video segments instead of bare HLS headers.
- **Padded Playlists** - Stripped playlists padded with duplicate segments to prevent buffer underrun.
- **Misleading Log Message** - Misleading "Token relay error" log renamed to "Spoof relay error".
- **Longer Spoofing Timeout** - GQL ad spoofing timeout increased 1500ms→5000ms.

Changed

- **One Search at a Time** - Removed parallel backup preload, reverted to serial search.

## [8.6.1] - 2026-05-19

Fixed

- **Segments Kept in the Fallback** - Fallback stripping now preserves segments - only ad metadata removed when all Source types exhausted.
- **No Forced 360p** - Force-add autoplay removed from backup rotation.

Changed

- **360p Left Out of the Rotation** - Autoplay removed from main rotation and pre-fetch.

## [8.5.9] - 2026-05-19

Fixed

- **Fallback for Empty Playlists** - Fallback mode now returns unstripped backup stream when stripping produces empty - prevents ad leak from original playlist.
- **44-Second Hangs** - Removed autoplay escape hatch - caused 44s hangs.

## [8.5.8] - 2026-05-19

Fixed

- **Worker Crash** - Debug-logging variable now declared in worker scope.
- **Failed Worker Requests** - Worker fetch error handler hardened: falls back to ad-strip on processing failure.
- **Loading Circle on the Fast Path** - CSAI fast path now preloads backup in parallel to prevent loading-circle stall.
- **Ad End Too Early** - Ad-end false positive during midroll pods - enforces 8s minimum ad duration.

Changed

- **360p Only When Needed** - Autoplay removed from main backup rotation, added as conditional escape hatch.
- **Ad Spoofing Off by Default** - Ad spoofing now defaults to off.
- **Longer Reload Cooldown** - Reload cooldown increased from 15s to 30s.
- **Reload Backoff Kept** - Ad-recovery backoff counter persists across continuation cycles.
- **Worker Code Built Once** - Worker injection code memoized - function bodies built once per session.
- **More Debug Logs** - Debug logging added to critical silent catch blocks and React fiber diagnostics.
- **Old Stream Data Removed** - StreamInfo stale TTL eviction (30-minute inactivity).
- **Watchdog Stopped on Page Exit** - Worker watchdog interval cleared on pagehide.

## [8.5.7] - 2026-05-19

Changed

- **Return to 8.4.7** - Rolled back to v8.4.7 codebase due to regressions in 8.5.x series.

## [8.5.6] - 2026-05-19

Fixed

- **360p Restored as the Last Resort** - Restored autoplay as last-resort backup - removing it caused fallback-to-original when all 4 Source types were ad-marked, playing real ads.

## [8.5.5] - 2026-05-19

Fixed

- **360p Still Used** - Autoplay was still being force-added to backup player types despite being removed from PLAYER_TYPES - caused loading circle hangs when Source types were exhausted.

## [8.5.4] - 2026-05-19

Changed

- **Longer Reload Cooldown** - Reload cooldown increased from 15s to 30s to reduce reload frequency during multi-ad midroll pods.
- **No 360p Backup** - Removed autoplay (360p) from backup player types - prevented loading circles and failed transitions.
- **Reload Backoff Kept** - Ad-recovery backoff counter now persists across continuation cycles instead of resetting on every ad-end.

## [8.5.3] - 2026-05-19

Changed

- **Ad Spoofing Off by Default** - Ad spoofing now defaults to off - GQL ad-completion beacons no longer fire by default (user must opt in via popup toggle).

## [8.5.2] - 2026-05-19

Fixed

- **Ad End Too Early** - Ad-end false positive during midroll pods - enforces 8s minimum ad duration before candidate ad end, preventing premature reload loop when backup playlists are briefly clean at break start.

## [8.5.1] - 2026-05-19

Fixed

- **Loading Circle on the Fast Path** - CSAI fast path now preloads backup in parallel - prevents 25s loading-circle stall when stripped playlist runs out of segments.

## [8.5.0] - 2026-05-19

Added

- **Low Latency Mode** - Low latency mode compatibility - buffer monitor, ad-end detection, and fix attempts now latency-aware.

Changed

- **Buffer Limits in Low Latency** - Buffer starvation thresholds relaxed in low latency: epsilon 0.35→0.08s, danger zone 1.0→0.3s.
- **Ad-End Checks in Low Latency** - Ad-end minimum clean playlists scaled 4× in low latency (3→12) to compensate for faster polling.
- **No Seeking in Low Latency** - Seek-based buffer fixes suppressed in low latency (disrupts LL-HLS playback path).
- **Partial Segments** - Recovery segment injection now collects and replays partial segments.
- **Faster Repairs in Low Latency** - Fix repeat delay reduced from 8s to 2s in low latency mode.
- **More Recovery Segments** - Recovery segment buffer expanded from 6 to 12 for shorter LL-HLS segments.

## [8.4.8] - 2026-05-19

Fixed

- **Fast Path Loop** - CSAI sticky path recovery loop: `_UsedRecoveryFallback` flag now set on recovery segment injection, CSAI path falls through to backup search when recovery was needed.
- **Fewer Token Requests** - Backup search now skips re-fetching tokens for ad-marked types (parallel pre-fetched results already cache the outcome).
- **Worker Loading in Firefox** - Firefox: restored `_getWasmJs`+`eval(wasmSource)` worker loading (only approach compatible with Firefox blob workers).

## [8.4.7] - 2026-05-18

Fixed

- **Old Backups After a Channel Change** - Worker `ResetPlaybackRecoveryState` handler now cleans up `StreamInfos` and `StreamInfosByUrl` for the previous channel on navigation - prevents stale cached backup playlists from surviving across channel visits.
- **Old Playlist Requests** - `_processM3U8` skips stale in-flight playlist fetches when synthetic info channel doesn't match current page context.

## [8.4.6] - 2026-05-18

Fixed

- **More Ad Markers** - `_hasExplicitAdMetadata` now uses catch-all `EXT-X-DATERANGE:CLASS="twitch-` prefix instead of explicit `twitch-trigger`/`twitch-maf-ad` checks - covers any future Twitch DATERANGE ad marker formats.

## [8.4.5] - 2026-05-18

Fixed

- **Breaks That Skipped the Search** - CSAI sticky flag now cleared when playlist has no ads, preventing subsequent non-CSAI breaks from bypassing backup search.
- **Fast Path Counted** - CSAI fast path now increments ad-blocked counter and fires AdDetected on activation.
- **Empty Result on the Fast Path** - Empty CSAI strip result falls through to backup search instead of returning original ad-laden playlist.

## [8.4.4] - 2026-05-18

Fixed

- **Playlist Address Kept** - Processed playlist Response objects now preserve original URL for compatibility with callers that inspect `response.url`.
- **Fallback Source in Logs** - `_stripAds` recovery path now records fallback source on `info._UsedRecoveryFallback` for diagnostics.

## [8.4.3] - 2026-05-18

Fixed

- **Empty Storage Entries** - Page-exit counter flush no longer creates empty localStorage entries when `pendingAdsDelta` is zero.
- **Unused Fallback on Page Exit** - Removed dead `navigator.sendBeacon` fallback on page exit - primary persistence handled by `chrome.runtime.sendMessage`.

## [8.4.2] - 2026-05-18

Fixed

- **Broken Worker Relay** - Worker fetch relay now uses `self.fetch` instead of `window` - `window` is undefined in web workers, so the bridge relay was silently broken.
- **Exact Address Check** - GQL endpoint check uses exact hostname match instead of substring, preventing spoofed URL matching.
- **One Playlist at a Time** - Concurrent `_processM3U8` invocations on same stream are serialized to prevent backup state corruption during initial variant loading.
- **Leftover Listeners** - Visibility event listeners cleaned up on `pagehide` to prevent stale listener accumulation.
- **Warning for Locked Workers** - `_cleanWorker` logs a debug warning when Worker prototype properties are non-configurable instead of failing silently.
- **Empty Worker Updates** - Empty `updateWorkers` broadcasts skipped to avoid unnecessary worker message overhead.

Added

- **Processor Tests** - Processor helper test suite - 15 tests for `_resetStreamAdState`, `_rememberLastAdEnd`, `_doesPlaybackContextMatchInfo`, `_getBackupPlayerRetryCooldownMs`, `_getFallbackPromotionPolicy`.
- **Debug Logs** - Debug logging infrastructure - `_enableDebugLogging()` toggle via bridge message, gated debug log level.

Changed

- **Shared Counter Check** - `_normalizeCounterValue` / `_normalizeBridgeCounterValue` consolidated into single `_normalizeCount` in state module.
- **Checked Device ID** - `unique_id` localStorage read now validates format (`/^[a-f0-9]{8,64}$/i`) before accepting as GQL device ID.
- **Test Setup** - Test setup loads `_C` constants from built `constants.js` instead of hardcoding - eliminates version drift.

## [8.4.0] - 2026-05-18

Added

- **Fast Path for Live-Only Breaks** - CSAI fast path - skips backup search when all segments are live, strips ads inline from native playlist at full quality.
- **Recovery Segments** - Recovery segment injection with MEDIA-SEQUENCE - cached live segments injected when stripping produces empty playlists.
- **More Backup Types** - `site` and `mobile_web` backup player types.

Changed

- **Unrecognized Ad Segments** - Non-live segments now stripped when ad metadata is present in playlist, preventing unrecognized SSAI ad segments from slipping through.
- **360p Tried Last** - `autoplay` (360p) moved to end of backup rotation - Source-tier types tried first, autoplay only when all are contaminated.

## [8.3.7] - 2026-05-18

Changed

- **Earlier Changes Rolled Back** - Rolled back CSAI sticky path, ad-stripped promotion, and recovery segment injection changes from v8.2.x–v8.3.x.
- **Parallel Tokens Kept** - Kept parallel backup token+master pre-fetch from v8.1.0 - tokens fire simultaneously across all player types eliminating sequential RTT delays.

## [8.0.0] - 2026-05-18

Added

- **Ad Spoofing Toggle** - Ad Spoofing toggle in popup UI - control anti-adblock fingerprinting beacons independently.
- **Ad Spoofing Info** - Ad Spoofing info modal explaining the feature.
- **Ad Spoofing Translations** - Translations for Ad Spoofing in all 11 supported locales.

Changed

- **Shorter Retry Cooldown** - Backup ad-marked retry cooldown reduced from 15s to 5s - prevents stale playlist serving during contaminated backup cascades.
- **Backup Search in the Background** - Initial backup search runs as background fire-and-forget when cached content is available, eliminating buffer drain during mid-roll ad detection.
- **Buffer Fix Always On** - Buffer Fix toggle hidden from popup UI (always-on internally).
- **Ad Spoofing Off by Default** - Ad Spoofing defaults to off - users who want anti-fingerprinting coverage can enable it from the popup.

Fixed

- **Old Backup Playlists** - Backup playlist staleness: force-clears all backup cooldowns when cached playlist exceeds 8s, preventing expired-segment looping.
- **Freezes and Audio Lag** - Stream freezing/audio lag during ad transitions caused by blocked synchronous backup search and cooldown deadlock.
- **Ad Reports You Can Turn Off** - Ad-completion spoofing beacons made user-controllable via popup toggle.

## [7.7.5] - 2026-05-17

Fixed

- **Brief Loading Circle** - Brief loading circle during silent backup hold caused by 10s backup refresh letting HLS segments expire.

## [7.7.4] - 2026-05-17

Fixed

- **All Ad Blocking Broken** - Critical: `_getResolvedSilentBackupHoldMaxMs` not injected into worker context, causing all playlist processing to fail and ads to leak through.

## [7.7.3] - 2026-05-17

Added

- **Ad-Completion Spoofing** - Mimics Twitch telemetry (impression, quartile, pod-complete beacons) to reduce anti-adblock fingerprinting (thanks [@ryanbr](https://github.com/ryanbr)).

## [7.7.2] - 2026-05-17

Fixed

- **Long Low-Quality Playback** - Silent backup hold now capped at 2 minutes to prevent indefinite low-res playback.
- **Rapid Backup Changes** - Ad recovery cascade after player reload: suppressed rapid backup type bouncing.

Changed

- **Fewer Backup Refreshes** - Backup refresh during silent hold slowed from 1.5s to 10s to reduce network pressure.

## [7.7.1] - 2026-05-17

Fixed

- **Loading Circle During Ads** - Loading circle freeze during ad recovery: stale clean backup now served during search instead of falling through to ad-marked content.

Changed

- **Faster Stall Recovery** - Faster stall detection and recovery: post-ad grace stall threshold reduced from 3 to 2 ticks, retry cooldown from 4s to 1.5s.

## [7.7.0] - 2026-05-17

Fixed

- **Memory Leak** - Stream URL cache now prunes old entries during long sessions.
- **Unused Setting** - Removed dead `ALWAYS_RELOAD_PLAYER_ON_AD` constant.

Changed

- **Search Counters** - Backup search now tracks success/failure/fallback counters for easier debugging.
- **Stricter TypeScript Checks** - TypeScript: stricter unused-variable and catch-variable checks enabled.

## [7.6.9] - 2026-05-17

Fixed

- **Ads While Waiting** - CSAI poll wait returns cached clean backup or native playlist instead of ad-marked content.

## [7.6.8] - 2026-05-17

Changed

- **Fallback Removed** - Csai cold-start fallback removed - returning ad-marked playlist caused longer ad flash instead of preventing it.

## [7.6.7] - 2026-05-17

Fixed

- **Ad Flash at the Start** - CSAI cold-start ad flash: background backup search launched immediately on first CSAI detection.

## [7.6.6] - 2026-05-17

Fixed

- **Background Search** - CSAI background backup search now applies to metadata-only playlists; poll-wait strip logic moved out of dead-code block.

## [7.6.5] - 2026-05-17

Fixed

- **Ad-Blocking Pipeline** - Csai poll-wait leak, cache iteration safety, token fetch retry, abort controller for ad fetches.

## [7.6.2] - 2026-05-16

Fixed

- **Fresh Token After Ads** - Ad recovery now properly refreshes the access token to escape the ad window without rebuilding the player.

## [7.6.0] - 2026-05-16

Fixed

- **Audio Out of Sync** - Audio no longer desyncs after ad recovery - player rebuild replaced with soft reload.

## [7.5.9] - 2026-05-16

Fixed

- **Rapid Pausing** - Removed rapid pause and resume cycling during consecutive midroll breaks.

## [7.5.8] - 2026-05-16

Fixed

- **More Ad Markers** - Ad detection now covers more marker types for broader protection.

## [7.5.7] - 2026-05-16

Fixed

- **Ads Inside the Stream** - Ad blocking stays active when ads are embedded directly in the stream - playback now switches to a clean backup immediately instead of waiting.

## [7.5.6] - 2026-05-15

Fixed

- **Stream Shown as Offline** - Stream no longer shows as offline after ads end when Twitch returns an empty playlist.
- **Stalls After Ad Removal** - Playback no longer stalls when ad tracking strips all segments - falls back to original playlist.
- **Ads When Markers Flicker** - Ads no longer leak through during marker bounce - backup returned silently without triggering reload.
- **Rapid Backup Changes** - Backup stream no longer cycles rapidly during consecutive midrolls.
- **Fewer Reloads Between Midrolls** - Consecutive midroll reload suppression extended to 30 seconds.
- **Backup Refresh per Break** - Backup refresh now only triggers for current ad cycle, preventing cross-cycle backup search.
- **Prefetch Hints** - All prefetch hints now stripped when ad metadata is present.
- **A Clean Backup for Every Break** - Inline ad stripping removed - every ad break now finds a clean backup stream to prevent metadata from reaching the player.

## [7.4.1] - 2026-05-14

Fixed

- **Channel Shown as Offline** - Channel no longer shows offline when Twitch returns an empty playlist during an active ad break - the backup stream is now preserved.

## [7.4.0] - 2026-05-14

Fixed

- **Buffer Gap at the First Ad** - First ad detection no longer blocks the playlist response during backup search, eliminating the buffer gap on fresh streams.
- **Duplicate Searches** - Duplicate backup searches prevented when background search is already running.
- **Live-Only Playlists** - When all media segments are live, tracking URLs are stripped inline without switching to a backup stream.

## [7.3.3] - 2026-05-14

Fixed

- **Old Backup Addresses** - Backup variant URL tracking now resets between ad breaks, preventing stale URLs from interfering with new break detection.

## [7.3.2] - 2026-05-14

Fixed

- **Autoplay Not Preferred** - Autoplay no longer gets pinned as preferred backup type in the main thread, keeping it available as a last-resort fallback.

## [7.3.1] - 2026-05-14

Fixed

- **Autoplay as the Last Resort** - Autoplay no longer gets pinned as the preferred backup type, keeping it available as a last-resort fallback when all Source-quality types come back contaminated.
- **Reloads Between Midrolls** - Ad recovery reloads are now properly suppressed on consecutive midroll channels, preventing the reload-expose-next-ad cascade.

## [7.3.0] - 2026-05-14

Fixed

- **Repeated Failing Backups** - Backup player cycling no longer hammers the same failing type repeatedly on channels where all backup types are ad-marked. Rejected types are deprioritized during the break and retried less aggressively.
- **Reliable 360p Fallback** - Autoplay (360p) is now a reliable last-resort backup when all Source-quality types come back contaminated, preventing endless token refresh loops.
- **Autoplay Stays Last** - Autoplay is excluded from backup type pinning so it stays in the fallback position.

Changed

- **Longer Retry Cooldown** - Ad-marked backup retry cooldown increased from 3 seconds to 15 seconds to reduce unnecessary GQL token requests.

## [7.2.1] - 2026-05-13

Fixed

- **Ads in a Row** - Back-to-back midroll ads no longer leak through after recovery - the extension no longer reloads the player when no ad segments were stripped, avoiding the fresh token fetch that was re-exposing the next ad in the chain.
- **Freeze After a Break** - When a backup stream was used during an ad break, playback now properly recovers instead of freezing after the break ends ([#12](https://github.com/GosuDRM/TTV-AB/issues/12)).

Changed

- **Limited Ad Cache** - Ad segment URL cache stays under 1000 entries, with oldest entries cleaned up automatically.
- **Buffer Gaps Skipped** - Buffer gaps are now skipped smoothly before resorting to pause/play or reload.

## [7.1.0] - 2026-05-12

Fixed

- **Consecutive Midroll Handling** - Player reload after ad end is now suppressed when consecutive midrolls are detected (previous ad within 15 seconds), preventing fresh token fetches from re-exposing the next ad break. Pause/resume still nudges playback to refresh when reload is skipped, avoiding player hangs. HEVC quality recovery reloads are unaffected.

## [7.0.7] - 2026-05-12

Fixed

- **Post-Ad Recovery** - Native stream restoration after ad recovery now properly resets the grace window, preventing brief re-blocks when Twitch transitions back from backup streaming. ([#10](https://github.com/GosuDRM/TTV-AB/issues/10))

## [7.0.6] - 2026-05-11

Fixed

- **Ad-End Bounce Loop** - Rapid marker oscillation during ad-end detection no longer traps the blocker in a reset loop. A 3-second debounce on the bounce handler prevents quality-fluctuation ping-pong and excessive API calls while still allowing genuine new ads through immediately after a completed cycle.

## [7.0.5] - 2026-05-10

Fixed

- **Chrome "Video Not Available" Flash** - First-ad backup search no longer blocks the media playlist response. Clean native content continues streaming while backup tokens load in the background, eliminating the brief error screen that appeared on Chrome when ads first started.
- **Faster Token Fallback** - Direct fetch timeout for GQL token requests reduced from 5 seconds to 3 seconds, speeding up backup recovery when the bridge relay is unavailable.
- **Ad Signifier Guard** - Segment URL ad detection now safely handles empty AdSignifier values instead of silently failing.
- **Stale State Cleanup** - Modified master playlist flag now properly resets on every master playlist refresh, preventing stale HEVC handoff state from carrying over between refreshes.

## [7.0.4] - 2026-05-10

Fixed

- **PiP HEVC Recovery** - `_doPlayerTask` now checks `needsRealReload` before the `shouldSuppressAutomaticTask` suppression gate. Real reloads with `refreshAccessToken` or `newMediaPlayerInstance` now bypass PiP protection entirely, fixing 1440p HEVC quality permanently lost after ads in Picture-in-Picture mode.
- **SPA Navigation Cleanup** - `_setPagePlaybackContext` now calls `_resetPlaybackIntentForNavigation` on media key change, clearing user pause intent, playback control interaction state, and secondary player handoff state. Workers now receive `previousMediaKey` in `ResetPlaybackRecoveryState` and clean up stale `StreamInfos` entries.
- **Slow VPN Resilience** - Bridge relay timeout in `_getToken` reduced from 5000ms to 1500ms, halving backup search latency on slow or VPN connections where the local MessageChannel bridge is sluggish.
- **Buffer Fix Info** - Added an "i" icon next to Buffer Fix in the popup explaining what it detects and when to disable it. Translated to all 10 supported locales.
- **Worker Watchdog** - Periodic health ping (every 5s) detects silently-dead workers and restarts them. Extracted shared restart logic for both error-event and watchdog-triggered recovery.

## [7.0.3] - 2026-05-10

Fixed

- **Twitch DATERANGE Ad Marker** - Added `EXT-X-DATERANGE:CLASS="twitch-trigger"` to `_hasExplicitAdMetadata` for broader ad detection coverage. Thanks [@ryanbr](https://github.com/ryanbr) ([#11](https://github.com/GosuDRM/TTV-AB/pull/11)).

## [7.0.2] - 2026-05-10

Fixed

- **Overly Broad Ad Detection** - Removed `processing` substring from `_isExplicitKnownAdSegmentUrl` which incorrectly matched any URL containing that substring. Removed redundant `stitched` and `stitched-ad` URL checks already covered by the configurable `AdSignifier`.
- **Backup Cache Thrashing** - `_syncStreamInfo` no longer resets `BackupEncodingsM3U8Cache` on every master playlist refresh. Previously this forced all 3 backup player types to fetch fresh tokens and usher/playlist URLs on every ad start (~9 round trips of latency).
- **Brittle Variant URL Filter** - `_getStreamUrl` no longer skips variant URLs lacking `.m3u8` or `://`, surviving Twitch CDN format changes that would otherwise break backup stream selection.
- **Empty Attribute Crash Guard** - `_parseAttrs` now guards against empty string attribute values that could trigger undefined index access.
- **Dead Code** - `AdEndBounceCount` removed from `_createStreamInfo`, `_resetStreamAdState`, `_isAdEndStable`, and the bounce-detection block in `_processM3U8`. The counter was incremented but never used for any decision path.
- **Shared Worker Restart Counter** - `hwRestartAttempts` was a single closure variable shared across all hooked Worker instances. Once any worker crashed 3 times, every future worker restart was permanently blocked. Moved to per-instance `__TTVABRestartAttempts` so each worker gets its own 3-attempt budget.

## [7.0.0] - 2026-05-05

Fixed

- **HEVC Fallback State Accuracy** - The HEVC-to-AVC backup handoff path no longer sets `IsUsingModifiedM3U8` unless a clean native playlist is actually being returned. Previously this flag was set unconditionally, causing unnecessary player reloads at ad end even when the original unmodified stream was served.
- **Unbounded Bridge Message Queue** - The bridge message queue now drops the oldest counter message when coalescing fails, preventing unbounded memory growth during long sessions with many distinct ad-block events.
- **Bridge Flush Message Recovery** - When a single bridge message fails to serialize, the flush loop now removes the problematic message and continues processing the remaining queue instead of silently discarding everything.
- **Worker Hook Crash Resilience** - Worker prototype cleanup (`_cleanWorker`) and function reinsertion (`_reinsert`) now wrap their operations in try-catch, preventing the entire Worker constructor hook from breaking if another extension or page script has set non-configurable properties on Worker.prototype.
- **WASM Fetcher Crash Guard** - The synchronous XHR used to retrieve the WASM bootstrap script now runs inside try-catch, returning an empty string on failure instead of throwing and silently crashing the injected worker.
- **Missing State Guards** - Added existence checks for `__TTVAB_STATE__` in `_syncPreferredQualityGroup`, `_resolvePlayerMediaKey`, `_pruneStreamInfos`, and `_getStreamInfoForPlaylist`, preventing crashes when these functions are called before state initialization.
- **Optional Chaining on State Access** - `_resolvePlayerMediaKey`, `_doPlayerTask` (`LastPlayerReloadAt`), and `_broadcastWorkers` (`TriggeredPlayerReload` context) now use optional chaining on `__TTVAB_STATE__` fields, matching the guard pattern used elsewhere.
- **BackupVariantUrls Eviction Strategy** - The backup variant URL whitelist now evicts the oldest single entry when exceeding 200 instead of clearing the entire set. This prevents a legitimate backup URL from being unrecognized mid-cycle and accidentally triggering ad processing on a backup stream.
- **Bridge Port Listener Lifecycle** - The bridge port message event listener is now a named handler that gets removed before the old port is closed, preventing minor memory retention from orphaned listener references.
- **Bridge Handshake Race** - The bridge handshake now starts inside the `chrome.storage.local` initialization callback instead of at top-level execution, ensuring the initial state broadcast carries real stored values rather than stale defaults.
- **Page Exit Counter Delivery** - Counter flushes on page exit now attempt a `navigator.sendBeacon` fallback alongside the existing localStorage replay mechanism, adding a second delivery path for ad-block statistics during tab close.
- **Persist Chain Error Recovery** - The background service worker persist chain now explicitly returns `undefined` from its error handler, ensuring that a permanent storage failure does not silently leave the chain in a resolved-then-failed state.
- **Surgical Prefetch Handling** - Both blanket `#EXT-X-TWITCH-PREFETCH` clearing passes have been removed. Prefetch lines are now only blanked when their URL matches a known ad segment, preserving legitimate content prefetch hints at midroll transitions.
- **Cancellable UI Timers** - All six auto-dismiss and animation timers in the donation, welcome, and achievement toasts now store their timer IDs and clear any previous timer before setting a new one, preventing timer accumulation.
- **SPA Listener Cleanup** - The popstate listener and history method overrides from `_hookSpaNavigation` are now cleaned up on pagehide, restoring the original `history.pushState` and `history.replaceState`.
- **Build Minification String Safety** - The minification step now checks whether a matched identifier falls inside a string literal before replacing it, preventing accidental mangling of underscore-prefixed identifiers that appear in message strings.
- **Scoped Blob URL Revocation** - The extended blob URL revocation delay (3500ms) now only applies to extension-owned blob URLs tracked in a dedicated set. All other page scripts' blob URLs are revoked immediately as normal.

## [6.8.1] - 2026-05-01

Fixed

- **VOD URL v-Prefix** - `_getPlaybackContextFromUrl` now strips the `v` prefix from VOD IDs in path-based URLs (`/videos/v123456`), matching the existing query-param handling for `player.twitch.tv`.
- **Worker Blob URL Revocation** - Increased blob URL revocation delay from 0ms to 500ms to prevent premature revocation before the Worker constructor finishes loading the injected source.
- **Stream Info Pruning Safety** - `_pruneStreamInfos` now collects URL keys before deleting them, avoiding spec-undefined `for...in` with `delete` behavior.
- **Bridge Handshake Recovery** - After exhausting 20 fast handshake retries, the bridge now resets its counter and schedules a 30-second recovery attempt instead of permanently disabling.
- **Buffer State on Hidden** - The buffer monitor no longer resets counter state when the page is hidden, preserving stall detection progress when the tab regains focus.
- **Token Fetch Error Response** - `_getToken` now returns a proper `Response` object on errors instead of a plain object that lacked `clone()` and other Response methods.
- **Welcome Toast Timing** - The first-run welcome localStorage key is now written immediately instead of inside a `setTimeout`, preventing repeated toasts on rapid page reloads.
- **Post-Ad State Cleanup** - The post-ad recovery state reset now also clears `postAdLastCurrentTime`, `postAdStallTicks`, and `postAdSoftReloadAttempted`.
- **Deduplicated Reset Blocks** - Merged the two redundant `if (didMediaKeyChange)` blocks in `_setPagePlaybackContext` into one.

## [6.8.0] - 2026-05-01

Fixed

- **Worker `eval` Crash Guard** - The injected `eval(wasmSource)` now runs inside try-catch so a failed synchronous XHR that returns non-JavaScript content does not silently crash the entire worker bootstrap, leaving it without message handlers or fetch hooks.
- **Crash-Restart Navigation Safety** - The `_getPlaybackContextFromUrl(window.location.href)` call and context mismatch check inside the worker restart timeout are now inside the try-catch block, preventing an uncaught throw from a destroyed browsing context during navigation from aborting the restart permanently.
- **Tracked Worker Pruning** - `pruneTrackedWorkers` now checks both `__TTVABIntentionallyTerminated` and `__TTVABCrashed` so zombie crashed workers are properly evicted from `_S.workers` instead of persisting as dead references.
- **Worker State Injection** - The injected `_S` object now carries only `adsBlocked` instead of the full serialized page-level `_S` (which included non-serializable `Worker` instances as empty objects).
- **Reinserted Function Binding** - `_reinsert` now binds reinserted window functions to `window` so any function that uses `this` keeps the correct context when called on the Worker prototype.
- **Fetch Relay Abort** - The page-side fetch relay now wraps requests with a 10-second `AbortController` so abandoned worker token requests do not keep running indefinitely.
- **Message Switch Defaults** - Both the worker-side and page-side worker message switches now include a `default` case instead of silently dropping unknown message types.

## [6.7.9] - 2026-05-01

Fixed

- **PiP Token Isolation Reverted** - The v6.7.8 PiP isolation change incorrectly replaced the `picture-by-picture` string with `picture-in-picture`. Twitch's actual PiP playerType identifier is `picture-by-picture`, so the v6.7.8 change broke isolation completely. Reverted to the original correct string.
- **BackupVariantUrls Unbounded Growth** - The backup variant URL whitelist Set now clears when exceeding 200 entries, preventing unbounded memory accumulation during long sessions with frequent backup token requests.

## [6.7.8] - 2026-05-01

Fixed

- **PiP Token Isolation** - Fixed a typo (`picture-by-picture` → `picture-in-picture`) in `isPictureInPicturePlaybackAccessTokenBody` that prevented PiP playback token requests from being isolated. PiP tokens no longer overwrite `LastNativePlaybackAccessTokenPlayerType`, keeping native recovery probes on the correct player type.
- **Resolution Fallback Codec Awareness** - `_getFallbackResolution` now prefers non-HEVC variants when `ModifiedM3U8` is active, preventing the fallback from returning HEVC resolution info for AVC backup variants during ad recovery.
- **Bridge Handshake Retry Cap** - `startBridgeHandshake` now stops after 20 retries instead of retrying indefinitely every 75ms.
- **Bridge Queue Overflow Logging** - Dropped bridge messages now emit a console warning with the message type instead of silently vanishing.

Changed

- **Removed Dead Code** - Removed unused `_escapeUiText` helper from `ui.ts`.

## [6.7.7] - 2026-05-01

Fixed

- **Post-Ad HEVC Reload Loop** - When an ad cycle ended and `_resetStreamAdState` cleared `IsUsingModifiedM3U8`, post-ad continuation markers arriving within 8 seconds could trigger a redundant second HEVC player reload because the condition only checked `!info.IsUsingModifiedM3U8`. The reload now also gates on `!_isRecentPostAdReentry(info)`, so post-ad markers fall through to the backup stream path instead of causing an unnecessary player teardown/rebuild cycle.

## [6.7.6] - 2026-05-01

Fixed

- **Preroll HEVC Deferral Black Screen** - The HEVC ad-block deferral in `_processM3U8` could re-trigger after an HEVC player reload during preroll, returning raw ad-marked playlists to a newly-created paused player and producing a black screen. The deferral now gates on `!info.IsShowingAd` so it only activates when no ad cycle is already in progress, letting the backup stream path take over correctly after the reload.

## [6.7.5] - 2026-04-30

Fixed

- **1440p/HEVC Post-Ad Black Screen and Audio Desync** - During an ad cycle on a 1440p (HEVC-only) stream, the worker swaps the master playlist's HEVC variants with the closest non-HEVC URLs (`info.ModifiedM3U8`) and serves an AVC backup. When 6.7.2's silent backup hold ends, native playback was restored with only a pause/play, leaving the MSE source buffer initialized for AVC while the player resumed an HEVC variant - producing either a black screen (codec switch refused) or audio out of sync (different `EXT-X-MEDIA AUDIO` group). The worker now tracks `HevcReloadPendingAfterHold` whenever the ad cycle used the modified M3U8, forwards `requiresReload` on the `NativePlaybackRestored` event, and the page handler reloads the player with a refreshed access token instead of pause/play. Regular HEVC post-ad exits now use the same fresh-token/new-media-player reload instead of the older soft reload. AVC streams keep the 6.7.2 no-flicker handoff unchanged.
- **1440p/HEVC Ad-Start Black Screen on Cold or Paused Playback** - When a 1440p HEVC stream was opened in a fresh tab or Twitch requested pause ads while playback was paused, the HEVC ad-start path could tear down the player to switch the MSE codec from HEVC to AVC at the same moment an ad was detected. The worker now tracks page-side `PlayerHasPlayedOnce` and `PlayerIsPlaying` signals, seeds them into newly hooked workers, and keeps Twitch's native 1440p master during normal playback. During active HEVC ad recovery only, the worker holds the last clean native media playlist for the current HEVC request while arming a fallback master that keeps the original quality-facing resolution/frame-rate entry visible and borrows fallback `CODECS`, `AUDIO`, `VIDEO`, and `SUBTITLES` fields so the fallback video URL keeps matching media groups. AVC streams are unaffected.

Changed

- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.7.5 Firefox branch release.

## [6.7.3] - 2026-04-30

Changed

- **Shared Stream-Info Factory** - Extracted the duplicated stream-info object literal in `hooks.ts` and `processor.ts` into a single `_createStreamInfo` factory. Behavior is unchanged.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.7.3 Firefox branch release.

## [6.7.2] - 2026-04-29

Fixed

- **Early Long-Ad Visible Cycle Cutoff** - Ends the visible ad-blocking state after the backup-hold limit while continuing to serve the clean backup stream until Twitch's native playlist is ready.
- **Native Restore Timing Preserved** - Keeps media restore tied to the native playback restore signal, so the audio-loop recovery remains intact while the visible progress indicator clears earlier.

Changed

- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.7.2 Firefox branch release.

## [6.7.1] - 2026-04-29

Fixed

- **Post-Ad Audio Loop Recovery** - Keeps suppressed media muted during silent backup hold and waits for the native playback restore signal before running media recovery.
- **Native Backup-Hold Handoff Timing** - Sends `NativePlaybackRestored` only after the native playlist is clean, keeping cleanup and recovery aligned with the actual handoff.

Changed

- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.7.1 Firefox branch release.

## [6.6.9] - 2026-04-29

Fixed

- **Long Ad-Blocking Progress Guard** - Ends the visible ad cycle after the backup recovery limit while keeping the clean backup stream active until native playback is safe.
- **Silent Backup Hold Recovery** - Tracks silent backup hold internally so long native ad markers do not restart the same ad cycle or force an ad-marked native reload.

Changed

- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.6.9 Firefox branch release.

## [6.6.7] - 2026-04-29

Fixed

- **Long Ad-Blocking on Bouncing Stitched Ads** - Preserves candidate ad-end timing through short ad-marker bounces so the slow-path native recovery probe can still fire.
- **Ad-End Re-Entry Stability** - Requires three clean native probes with longer grace and cooldown windows before declaring an ad ended.
- **`Media playlist processing failed` Error Loop** - Handles transient post-ad stabilization and backup-refresh errors inside playlist processing.
- **Decoupled Slow-Path Recovery from Clean-Count** - Lets the max-wait recovery gate run even when marker bouncing keeps the clean playlist count low.

Changed

- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.6.7 Firefox branch release.

## [6.6.6] - 2026-04-29

Fixed

- **Tab-Local Volume Recovery** - Automatic reload and buffer recovery now stop restoring Twitch's shared `volume` / `video-muted` localStorage keys. The extension snapshots the current tab's media element mute and volume state before reloads and reapplies it directly to that tab after recovery, reducing volume jumps when another Twitch tab is playing at a different level.

Changed

- **Rollback to 6.6.3 Runtime Behavior** - Restored the runtime ad-recovery modules to the last working 6.6.3 path after newer post-ad recovery experiments could emit `Ad ended` while the worker was still serving backup recovery playlists, leaving the Twitch player stuck on a spinner.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.6.6 Firefox branch release.

## [6.6.4] - 2026-04-29

Fixed

- **Post-Ad Recovery Watchdog Carryover** - Post-ad `AdEnded` and `ReloadPlayer` handling now preserves the matching ad-resume intent instead of clearing it before the returned native player can be observed. The watchdog remains armed through the post-ad reload, treats `post-ad` reloads as guarded ad-recovery reloads, and can apply the pause/play nudge that users reported as the manual workaround for black/loading playback.
- **Two-Tab Volume Bleed** - Automatic post-ad and buffer recovery reloads no longer restore Twitch's shared `volume` / `video-muted` localStorage keys. The extension now snapshots the tab's own media element volume/mute state at ad start and reapplies it directly to that tab after recovery, avoiding volume jumps when another Twitch tab is playing at a different level.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.6.4 Firefox branch release.

## [6.6.3] - 2026-04-28

Changed

- **Rollback to 6.5.3 Baseline** - Reverted the source tree to commit `b48e544` (v6.5.3) after regressions were identified in the 6.5.4 through 6.6.2 post-ad recovery and ad-handoff changes. All modules (`hooks.ts`, `player.ts`, `processor.ts`, `state.ts`, `build.ts`, popup, README, assets) are restored to their 6.5.3 state. Version metadata bumped to 6.6.3 so users on 6.6.x receive the rollback as a normal update.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.6.3 Firefox branch release.

## [6.5.3] - 2026-04-27

Changed

- **Refreshed Extension Icon** - Replaced the 16/48/128 px PNG icons under `assets/icons/` with a new design used by the toolbar action and the Firefox/Chrome add-on listings. No code or behavior changes.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.5.3 Firefox branch release.

## [6.5.2] - 2026-04-27

Added

- **Report a Bug Button** - Added a "Found a Bug? Report it" button in the extension popup that links directly to the GitHub Issues page (`https://github.com/GosuDRM/TTV-AB/issues`). The button sits between the info notice and the footer, uses a red-tinted icon-and-label style, and opens in a new tab.
- **Report Bug Translations** - Added a `reportBugLabel` translation key for all 11 supported locales (en, es, fr, de, pt, it, ja, ko, zh_CN, zh_TW, ru), wired through `data-i18n` on the visible label and applied programmatically to the `title`/`aria-label` attributes in `popup.ts`.

Changed

- **Translation Naturalness Pass** - Audited every locale and replaced strings that read as literal calques with native phrasing. Japanese `allUnlocked` now uses `達成済み` (achieved) instead of the incorrect `解除済み` (released). Russian `timeSaved` drops the clunky leading `Примерно` adverb, and `next` switches from `Следующее` to the standard UI-convention `Далее`. Simplified Chinese `reportBugLabel` changes from the literal `发现错误？报告它` to the more conversational `发现 Bug？告诉我们`. Korean `reportBugLabel` switches the trailing gerund `신고하기` to the politeness-consistent `신고해 주세요`. Portuguese `channels_50` localizes the borrowed `Globetrotter` to `Viajante mundial`. German `bufferFix` swaps the stiff `Puffer-Korrektur` for the more idiomatic `Puffer-Fix`.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.5.2 Firefox branch release.

## [6.5.1] - 2026-04-27

Fixed

- **Post-Ad Stall Grace Window** - Added a 90-second post-ad grace watcher that arms once `_isPlaybackHealthyAfterAd` clears the ad-resume intent. While armed, it ticks alongside the existing buffer monitor and watches `currentTime` advancement plus `videoWidth`. On stall, it first nudges the player with a programmatic pause/play (matching the manual workaround users reported), escalates to a token-refresh soft reload, then to a fresh media player instance if the stall persists. This catches the residual black-screen stalls that arrive 10-30 seconds after quality restoration on streams with frequent ads, where the existing dead-frame detector had already disarmed.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.5.1 Firefox branch release.

## [6.5.0] - 2026-04-27

Fixed

- **BetterTTV "Mute Invisible Player" Compatibility** - Removed the spoofed `document.hidden`/`visibilityState`/`hasFocus` getters and the capture-stage `visibilitychange`/`blur` event swallow so other extensions and page scripts now receive real visibility signals. The player still resumes if Twitch pauses on tab hide, but BetterTTV's "Mute Invisible Player" (and any visibility-driven page script) works again. ([#9](https://github.com/GosuDRM/TTV-AB/issues/9))
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.5.0 Firefox branch release.

## [6.4.9] - 2026-04-26

Fixed

- **Clip Editor Playback** - The extension now skips initialization on Twitch clip editor pages (`clips.twitch.tv` and `/<channel>/clip/<slug>` routes), so moving the clip selection range no longer freezes the preview video. ([#8](https://github.com/GosuDRM/TTV-AB/issues/8))
- **Post-Ad Black Screen Recovery** - The post-ad health check now treats a player with `readyState < 2`, `videoWidth = 0`, or a non-advancing `currentTime` as unhealthy. When those dead-frame conditions are detected, the extension bypasses the 10s soft-reload gate and rebuilds the underlying media player instance instead of just refreshing the access token, so streams that previously went black ~2s after quality restoration recover automatically.
- **Ad-Recovery Reload Escalation** - If a soft post-ad reload (token refresh on the existing media player) fails to restore playback, the next reload escalates to a fresh media player instance instead of reusing the stuck MSE/SourceBuffer state.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.4.9 Firefox branch release.

## [6.4.8] - 2026-04-24

Fixed

- **Native Recovery Probe Stability** - Firefox now requires two clean native recovery probes before ending an ad cycle, reducing false post-ad reloads when Twitch briefly serves a clean playlist before returning ad markers.
- **Pre-Roll Handoff Stability** - Pre-roll recovery keeps the same ad cycle alive longer during Twitch's native-player handoff, reducing duplicate `Ad ended`/reload phases.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.4.8 Firefox branch release.

## [6.4.6] - 2026-04-24

Fixed

- **Native Recovery End Stability** - Native recovery now keeps serving the clean backup stream after the max wait when Twitch's native playlist is still ad-marked, preventing a false `AdEnded`/reload loop during pre-roll handoff.
- **Post-Ad Handoff Guard** - Same-stream ad markers that arrive immediately after an ad-end reload now stay tied to the previous ad cycle, preventing duplicate blocking progress before playback settles.
- **Worker Reload Sync** - Fresh playback workers now inherit the last ad-end context so recovery state remains consistent across Twitch player reloads.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.4.6 release.

## [6.4.5] - 2026-04-23

Fixed

- **Ad-End Recovery Timeout** - Fixed a critical issue where the ad-end stabilization logic could hold indefinitely when native recovery kept reporting ad-marked playlists, causing streams to appear offline or stuck in a non-playable state. The stabilization now forces the ad cycle to end after the maximum wait period (`AD_END_MAX_WAIT_MS`) instead of holding forever.
- **Post-Ad Re-Entry Continuation** - Immediate same-stream ad markers after `AdEnded` are now treated as continuation of the previous ad cycle, preventing the blocker from restarting ad-blocking progress/counts during Twitch's shaky post-ad handoff.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.4.5 release.

## [6.4.4] - 2026-04-17

Fixed

- **Backup Hold Recovery** - Keep serving and refreshing the last clean backup playlist while native recovery still reports ad-marked playlists, preventing Twitch from looping directly back into ad blocking after an ad window.
- **Forced Native Reload Removal** - Removed the timed ad-end reload fallback that could reload the player into Twitch's `edge.ads.twitch.tv` ad path before native recovery was actually clean.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.4.4 release.

## [6.4.3] - 2026-04-17

Fixed

- **Ad-Cycle Recovery Fix** - Reset pending ad-end detection when Twitch returns real ad markers during recovery, preventing premature ad completion and repeated re-entry into ad blocking.
- **Soft Post-Ad Reloads** - Post-ad reloads now reuse the current playback token and media player instance where possible, reducing immediate ad re-entry after an ad break.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.4.3 release.

## [6.4.2] - 2026-04-17

Fixed

- **Midroll Ad-End Stabilization** - Preserves pending ad-end detection through brief Twitch ad-marker bounce during active ads, allowing midroll recovery to reach native reload instead of resetting forever.
- **Version Metadata Sync** - Updated package, manifest, runtime, popup, README, and changelog metadata for the 6.4.2 release.

## [6.3.9] - 2026-04-17

Fixed

- **Post-Ad Player Reload** - Restored post-ad recovery so once ad blocking finishes, the extension reloads the Twitch player with a fresh access token and a new media player instance.
- **Removed Backup Hold Regression** - Reverted the backup-hold behavior from v6.3.8 so recovery reloads the native player instead of staying pinned to the backup stream.

## [6.3.8] - 2026-04-17

Fixed

- **Backup Hold Fix** - When native recovery is still ad-marked after an ad break, the extension now keeps serving and refreshing the backup stream instead of forcing a native reload back into Twitch's ad path.
- **Ad-End Wait Stability** - The worker keeps the active ad cycle alive until native recovery is actually clean, reducing post-ad stalls and IVS worker crashes during long midroll windows.

## [6.3.7] - 2026-04-17

Fixed

- **Post-Ad Restart Loop** - Restored worker-side ad-end stabilization so an ad cycle only ends after multiple clean playlists and a native recovery check instead of ending on the first transient clean playlist Twitch serves during ad transitions.
- **Backup Stream Exit Re-Entry** - Backup and fallback stream ad exits no longer force an immediate native player reload or pause/play pulse unless explicitly required, preventing the blocker from re-entering Twitch's ad-marked path right after `AdEnded`.
- **Continuation Detection** - Same-context ad detections after a guarded recovery reload are now treated as continuations of the active ad cycle instead of a fresh blocked-ad event.

## [6.3.6] - 2026-04-15

Fixed

- **Twitch Channel Switching Bug** - Fixed a critical issue where navigating between channels in Twitch's SPA could cause the ad-blocker to serve a backup stream from the previous channel. Implemented robust SPA navigation hooks for `history.pushState`, `history.replaceState`, and `popstate` to ensure playback context synchronization. Improved state eviction logic to reliably clear stale stream information and ad contexts on channel change.
- **Stream Selection Fallback Leaks** - Tightened the stream selection logic to prevent cross-channel fallback leaks when URL lookup fails, ensuring only streams belonging to the current channel are used for ad recovery.

## [6.3.5] - 2026-04-14

Fixed

- **Ad-Recovery Infinite Preroll Loop** - Fixed an issue where the extension would become stuck in a never-ending ad-blocking loop, rapidly toggling between backup streams and reloading the player. Twich often serves momentary empty `.m3u8` payloads during ad transitions; the extension now requires multiple consecutive clean playlists to declare an ad "over." Additionally, the experimental `REWRITE_NATIVE_PLAYBACK_ACCESS_TOKEN` is now disabled by default, and ad-recovery reloads no longer forcefully refresh access tokens, preventing immediate pre-roll triggering on re-entry.
- **Fetch Response Property Synchronization** - Fabricated `Response` objects generated within the worker bridge were missing native `url`, `ok`, `redirected`, and `type` attributes. This caused Amazon's WASM binary (`amazon-ivs-wasmworker`) to fail when validating tracking (Spade) and media requests, triggering internal `NetworkError` exceptions that halted playback. The extension now synchronizes the full response state across the worker bridge to ensure WASM compatibility.

## [6.3.4] - 2026-04-14

Fixed

- **Worker Crash Recovery** - A dying IVS WASM worker fires multiple `RuntimeError: index out of bounds` error events from a single crash. Each error event was incrementing the restart counter, exhausting all 3 restart attempts before any scheduled restart could actually fire. The worker instance is now marked as crashed on the first error event, and subsequent error events from the same instance are ignored. This ensures each real crash consumes exactly one restart attempt, giving the restart mechanism a chance to recover playback.

## [6.3.3] - 2026-04-14

Fixed

- **Ad Flash After Ad Break** - The ad-end recovery path was clearing `BackupEncodingsM3U8Cache`, `BackupVariantUrls`, and `LastCleanBackupM3U8` via `_resetStreamAdState`. When the playlist still carried residual ad markers after the post-ad reload, the extension re-entered ad mode with an empty cache and had to re-probe all player types from scratch - a multi-second window where raw ad content reached the player. These caches are now preserved across ad-end resets so re-entry uses the known-good backup instantly.
- **Simplified Ad-End Recovery** - Removed the `_isAdEndStable` native recovery probing path that fetched a fresh token + usher + stream playlist to verify the native stream was ad-free before ending an ad break. This added 2-4 seconds of latency during which the backup stream continued playing unnecessarily. Ad breaks now end immediately on the first clean playlist, matching upstream behavior.

Changed

- **Grace Window Suppression** - Removed the `FORCED_AD_END_REENTRY_WINDOW_MS` grace window and `_isForcedAdEndReloadContinuation` logic. These were bandaids for the native recovery probing latency - with instant ad-end and preserved backup caches, re-entry is handled seamlessly without suppression.

## [6.3.1] - 2026-04-13

Fixed

- **V2 API Ad Blocking** - Twitch's v2 API returns variant URLs without `.m3u8` extensions (raw CDN URLs). The extension was silently skipping these during master playlist parsing, leaving the variant URL registry empty. All subsequent media playlist lookups failed, causing mid-roll ads to pass through completely undetected. Variant URL detection now accepts any absolute URL alongside `.m3u8` URLs across all three affected paths: `_syncStreamInfo`, `_getStreamUrl`, and backup variant whitelisting.
- **Stream Info Lookup Fallback** - When the variant URL registry misses (e.g. due to CDN URL format changes), the extension now falls back to hostname matching and then to the most recently active stream, instead of silently passing through ad-marked playlists.
- **Critical: Worker Resolution Crash** - `_getResolutionByQualityGroup` and `_getSortedResolutionList` were never injected into the worker, causing `_processM3U8` to crash with "is not defined" during ad processing. The catch block then returned the unmodified ad-containing playlist to the player, letting full ads play through.
- **Ad Flash from Prefetch Hints** - All `#EXT-X-TWITCH-PREFETCH` hints are now stripped unconditionally during ads. Previously, only prefetch hints for cached ad segment URLs were stripped - on the first ad playlist, uncached ad segment prefetch hints survived and the player pre-fetched ad content before the extension could block it.
- **Empty Segment MP4** - Replaced the minimal empty segment with a complete valid fragmented MP4 containing proper `ftyp`, `moov`, `trak`, and `mvex` boxes, preventing WASM decoder crashes.

Changed

- **Channel Switch Speed** - Removed a blocking network request that validated cached M3U8 URLs on every channel switch, eliminating 1-3 seconds of unnecessary latency. The fresh usher response already provides authoritative stream data.

## [6.2.9] - 2026-04-12

Added

- **New Achievements** - Added "Diamond" (block 10,000 ads) and "Globetrotter" (block ads on 50 channels) achievement badges, bringing the total to 12. Fully translated across all 11 supported languages.

Fixed

- **Post-Ad Re-Entry Loop** - The main ad detection in `_processM3U8` now uses only the primary ad signifier (`stitched`) and explicit known ad segment URLs instead of the broad `_hasPlaylistAdMarkers` check. Residual metadata tags (`X-TV-TWITCH-AD`, `SCTE35-OUT`, etc.) that Twitch's CDN can briefly serve after the actual ad ends no longer trigger a false new ad cycle. A 5-second grace window after ad-end reloads provides additional protection against re-entry from stale playlist data.
- **Ad Recovery Backoff Stability** - The exponential backoff counter for ad recovery reloads (`_AdRecoveryConsecutiveFailures`) now resets on channel navigation, ad cycle completion, and when ad blocking is toggled off. Previously the counter could grow indefinitely across ad cycles, causing increasingly long delays before recovery attempts.
- **Midroll Detection False Positives** - `_hasExplicitAdMetadata` now matches quoted `"MIDROLL"` and `"midroll"` JSON values instead of bare substrings, preventing false-positive ad detection on URLs or text that coincidentally contain "midroll" as a path component.
- **Player Startup Crash Guard** - `_getPrimaryMediaElement` now guards against `__TTVAB_STATE__` being undefined during early page load, preventing a reference error before the extension state is initialized.
- **Initial State Declaration** - `_AdRecoveryConsecutiveFailures` is now declared in the initial state object, ensuring the field exists from bootstrap rather than being implicitly created on first use.
- **Route Segment Consistency** - Added the missing `"video"` entry to the parser's `_RESERVED_ROUTE_SEGMENTS` set, aligning it with the bridge module and preventing VOD routes from being misidentified.

## [6.2.8] - 2026-04-12

Fixed

- **Firefox Midroll Recovery Fix** - Native `PlaybackAccessToken` requests now stay pinned to the forced recovery player type whenever token rewriting is enabled, preventing midroll refreshes from slipping back onto Twitch's ad-marked path before ad recovery takes over.

## [6.2.7] - 2026-04-12

Changed

- **DOM Cleanup Scope Reduction** - Removed the broad anti-popup / overlay DOM cleanup runtime because it was interfering with Firefox ad blocking. The extension now relies on playlist interception, playback recovery, and the narrower post-ad display-artifact cleanup that remains in the hook layer.
- **Build Validation Cleanup** - Removed obsolete minify aliases for the deleted DOM cleanup helpers and dropped the stale `init` route-context validation that only existed for that path.
- **Streamlined Popup UI** - Removed the separate DOM Ads Blocked counter for a cleaner popup layout; all ad blocking activity is now reflected in the main Ads Blocked counter.
- **Achievements Update** - Reduced achievement count from 12 to 10 for a tighter set of milestones.

## [6.2.6] - 2026-04-12

Fixed

- **Ad Recovery Loop Fix** - The DOM-driven player recovery no longer loops indefinitely when all backup player types return ad-marked streams. Recovery attempts are now capped per ad cycle with exponential backoff (15s → 30s → 60s), preventing rapid-fire reloads that disrupted playback.
- **Fallback Stream Promotion** - Ad-marked but playable backup streams are now kept as fallback candidates for ad stripping, ensuring the worker always has a stream to clean instead of returning nothing when every backup player type serves ads.
- **Emergency Playlist Fallback** - When no fresh backup stream is available, the processor now falls back to the last known clean backup or native playlist, keeping playback alive during difficult ad windows.
- **Ad Recovery Backoff Reset** - The exponential backoff counter now resets when an ad cycle ends, so the next ad cycle starts with a fresh recovery budget.
- **Turbo Lower-Third Shell Cleanup** - Hidden Turbo and lower-third display-ad seeds are now still mapped back to their player wrappers, so stale shell layouts collapse even after Twitch hides the inner ad node.
- **Faster Visible Turbo UI Suppression** - Strong visible in-player Turbo and display-ad signals now bypass the old shell-confirmation delay and force an earlier cleanup pass, reducing brief visible flashes before the shell is collapsed.
- **Shell-Only UI Recovery** - UI-only recovery once again responds to real player-shell ad states even when Twitch does not expose visible CTA or banner copy, closing a path where the player could stay on the ad shell.
- **DOM Fast-Path Hardening** - Forced mutation scans now ignore hidden residue and already-collapsed extension-owned artifacts, reducing repeated DOM churn after cleanup.
- **DOM Cleanup Counter Stability** - The immediate-shell path is now limited to strong visible ad UI signals, reducing cases where stale layout residue after navigation could be counted as a fresh DOM cleanup.
- **DOM Counter Consistency** - `DOM Ads Blocked` now only counts persisted cleanup kinds, so recovery-only player reload signals no longer drift away from popup and stored totals.
- **SDA Iframe Cleanup** - Stream display ad iframes are now detected by their ad host URLs, so video-based SDA overlays collapse even when Twitch embeds them outside the lower-third shell.
- **Selector Indentation Fix** - Fixed display ad selector constants that had incorrect scope indentation.

## [6.2.4] - 2026-04-11

Fixed

- **Post-Ad UI Recovery Loop** - Firefox now collapses stale in-player display ad shells before escalating into UI-driven player recovery, preventing the player from immediately re-entering ad recovery after an ad ends.
- **Scoped Native Token Rewrite** - Native `PlaybackAccessToken` requests are now rewritten only while an ad is active or during the immediate post-ad recovery window, reducing brief ad flashes before blocking fully takes over and preventing the player from staying pinned to the forced recovery type.

## [6.2.3] - 2026-04-11

Fixed

- **Playback Monitor Resiliency** - Playback-intent and live-buffer monitors now idle instead of stopping on transient context loss, and automatically restart on ad-detection, toggling, and route resyncs to prevent the player from stalling.
- **Route-Less Player Surface Recovery** - DOM cleanup now stays active whenever Twitch still exposes a real player surface, even if the URL no longer carries a normal playback route, so cleanup and recovery logic do not go cold on route-less player views.
- **Bridge Counter Queue Hardening** - Pending ads-blocked and DOM-cleanup stat updates are now coalesced and retained more safely during temporary bridge outages, reducing dropped counter deltas without letting the queue grow unbounded.
- **Post-Ad Recovery Speed** - Reduced the native-recovery confirmation window to a single clean probe with a shorter cooldown, removing a bottleneck that delayed the return to native playback.
- **Continuous Post-Ad Reloads** - Treats in-place stripped-ad recovery the same as backup/fallback recovery so the player reliably reloads at the end of an ad cycle.
- **Playlist Cache Tightening** - Shortened the reuse window for stale clean-playlists, drastically reducing the chance of the player getting stuck on a lower-quality backup state after an ad cycle.
- **Minimal Requests Ad Leak** - Fixed an edge case where an ad-marked backup playlist could still be selected during minimal requests fallback.

## [6.2.2] - 2026-04-11

Fixed

- **Popout / PiP Playback Handoff** - Opening Twitch's popout player now pauses the original page player and suppresses automatic visibility, ad-recovery, direct-player recovery, and buffer-recovery restarts on the source tab, while Picture-in-Picture and failed popout launches no longer leave the main player in a broken or duplicated playback state.
- **Popout Playback Context Recovery** - `player.twitch.tv` popout windows now resolve their playback context from query parameters, so popout playback opened during active ad blocking can finish recovery and return from the backup stream normally.

## [6.2.1] - 2026-04-11

Fixed

- **Low-Latency Playback Regression Fixes** - Fixed the worker bootstrap so the new low-latency playlist helpers are available at runtime, added clean recovery for part-only stripped playlists, shortened stale reuse windows for part-only cached playlists, and extended the ad-entry warm-up path to cover low-latency media entries.

## [6.2.0] - 2026-04-11

Fixed

- **Low-Latency Ad Entry Hardening** - The worker now detects and strips ad-marked `#EXT-X-PART` and `#EXT-X-PRELOAD-HINT` playlist entries, reducing brief ad flashes that could happen before the backup path fully took over.

## [6.1.9] - 2026-04-11

Fixed

- **Prefetch Ad-Hint Hardening** - Once the worker enters an ad-stripping path, it now removes Twitch low-latency prefetch hints as well, reducing intermittent cases where ad media could still be prefetched and leak into playback.

## [6.1.7] - 2026-04-11

Fixed

- **Tab-Switch Pause Regression** - Visibility and focus hardening now actively guards playback across tab changes, so Twitch is less likely to pause the player when the tab loses focus.
- **Faster Post-Ad Native Reload** - Reduced the ad-end grace window and native recovery probe spacing so validated backup/fallback ad exits return to the native player about 50% faster without removing the existing clean-playlist and clean-probe safety gates.
- **Hidden-Tab Resume Retry Parity** - Background-tab playback guards now retry through the same primary-media resume path used by the immediate visibility handler, reducing cases where a hidden tab stayed paused until it became visible again.
- **Firefox Native Recovery Path Parity** - Firefox now validates the same forced native `PlaybackAccessToken` player type that it reloads into after an ad break, so ad-end recovery no longer wastes probe cycles checking Twitch's ad-marked `site` path before switching back to `popout`.
- **Tighter Ad-End Timing** - Tightened Firefox's ad-end confirmation window to one clean playlist plus two quick native recovery probes, making post-ad returns noticeably faster while still keeping a minimal guard against false-positive reloads.
- **Backup Playlist URI Normalization** - Firefox backup media playlists now absolutize segment, key, map, and prefetch URLs before returning them to Twitch, fixing black-screen / spinner cases where a clean backup playlist was selected but its media URIs were invalid in the active request context.

## [6.1.6] - 2026-04-10

Fixed

- **UI-Driven Midroll Recovery** - When Twitch shows clear in-player ad UI but does not expose a suppressible Amazon MP4 node, the extension now forces ad-recovery player reloads instead of letting the main player sit on the ad path.
- **Safer Live Ad Recovery** - The worker no longer short-circuits ad-marked live playlists through the CSAI fast path, so live midrolls still get full backup-stream recovery instead of being misclassified as metadata-only ads.
- **Broader Player Ad Copy Detection** - Player overlay detection now recognizes additional Twitch copy such as `Subscribe for ad-free viewing`, improving live ad signal detection before and during recovery.

## [6.1.5] - 2026-04-10

Fixed

- **Turbo Direct-Ad Video Detection** - The player-side ad detector now recognizes more Twitch Turbo promo copy, so Amazon-hosted direct ad videos are less likely to slip through when Twitch changes the CTA text around the player.
- **Direct-Media Ad Corroboration** - Direct media suppression now accepts active worker ad state as a second signal instead of relying only on the older player CTA/banner checks, which makes live direct-ad cleanup more resilient.
- **CSAI Fast Path** - Metadata-only CSAI playlists now skip unnecessary backup stream searches when all segments are still marked live, reducing pointless player switching and long rebuffer gaps.

## [6.1.4] - 2026-04-10

Fixed

- **Midroll Empty-Playlist Leak Fix** - When every backup route is ad-marked, the worker no longer restores stripped ad segments back into an empty playlist, preventing ad-only midroll playlists from leaking back into playback.
- **Clean Playlist Recovery Cache** - The runtime now remembers recent clean native and backup playlists and reuses those during empty-playlist recovery, keeping playback alive without replaying stripped ad segments.
- **Native Token Rewrite Hardening** - Firefox now keeps native `PlaybackAccessToken` requests pinned to the forced recovery player type so later midroll cycles are less likely to drift back onto Twitch's ad-marked site path after a clean ad-end reload.

## [6.1.3] - 2026-04-10

Fixed

- **Live Direct-Ad Video Cleanup** - Direct player ad videos served from Twitch's Amazon media path are now suppressed on live streams too instead of only VOD pages.
- **Picture-in-Picture Token Isolation** - Picture-in-Picture and mini-player playback token requests no longer overwrite the stored native recovery player type used by normal stream recovery.
- **Background Playback Hardening** - Visibility state is now hardened so ad recovery is less likely to pause or stall when Twitch is running in a background tab.
- **Stable Ad-End Detection** - Ad recovery now waits for a stable clean native stream window before ending the block cycle, preventing immediate re-entry during shaky post-ad handoff.
- **Pinned Backup Cooldown** - The worker now retries the last good backup path first and temporarily cools down rejected backup player types, reducing repeated backup-path thrash during the same ad break.
- **Post-Ad Resume Intent Tracking** - The page now snapshots whether playback should resume when the ad cycle starts, preventing post-ad native recovery from losing the stream's pre-ad play state.
- **Post-Ad Recovery Watchdog Wiring** - The existing post-ad recovery handler is now actually driven by the live buffer monitor instead of having its counters reset every tick, allowing stalled native returns to recover through pause/play and guarded reload escalation.
- **Less Disruptive Native Recovery Reload** - The first ad-end native return now reuses the existing player instance before escalating to heavier recovery, reducing black-screen and immediate post-ad stall cases during the backup-to-native transition.

## [6.1.1] - 2026-04-09

Fixed

- **Firefox Runtime Parity** - Rebased the Firefox build onto the current main-branch ad-blocking runtime so Firefox no longer ships the stale forked playback, parser, processor, and state logic that had fallen behind Chrome.
- **Picture-in-Picture Recovery** - Included the merged [PR #4](https://github.com/GosuDRM/TTV-AB/pull/4) (`Support PiP mode`) change so player recovery downgrades reloads to the existing pause/play path while Picture-in-Picture is active, instead of creating a new player instance and forcing PiP to close. Thanks [@ryanbr](https://github.com/ryanbr).

## [6.1.0] - 2026-04-08

Fixed

- **React-Safe Display-Ad Cleanup** - Post-ad cleanup now hides and resets Twitch-managed display-ad nodes instead of removing them from the DOM, preventing Twitch's React teardown from collapsing the player into the big `?` placeholder during live and VOD navigation.
- **SDA Teardown Compatibility** - Stale display-ad shell cleanup now keeps Twitch-owned nodes attached under `#root` until Twitch unmounts them itself, avoiding `SDAContextManager` `Node.removeChild` exceptions after ad recovery.

## [6.0.9] - 2026-04-08

Fixed

- **Console Log Noise** - Silenced the repetitive `Fetch intercepted exception: NetworkError` logs that could flood the browser console during certain network conditions.
- **Debug Logging** - Updated the global logger to suppress all `debug` level messages by default, ensuring a cleaner development console.

## [6.0.7] - 2026-04-08

Fixed

- **Post-Ad Native 360p Lock** - Ad recovery no longer explicitly rewrites the native `PlaybackAccessToken` to `autoplay` during the recovery window, which previously locked the player's resolution menu down to 360p indefinitely after an ad block completed.
- **Pre-roll Recovery Loops** - Implemented background simulated ad-impression tracking by headless fetching of blocked ad segments. This actively clears Twitch's backend pre-roll state, putting an end to infinite looping reload cycles caused by continuously receiving ad markers upon Native Player reload.

## [6.0.6] - 2026-04-08

Fixed

- **Broader Stitched Ad Variant Coverage** - Worker-side ad detection now matches broader stitched Twitch playlist markers again, reducing cases where recent stitched ad-break variants could slip through to native playback.
- **Turbo Break Overlay Cleanup Loop** - Full-page Twitch Turbo / ad-break promo surfaces now route through stronger popup and promoted-page detection, and repeated cleanup of the same surface is signature-deduped so `DOM ad cleanup (overlay-ad)` no longer counts the same break screen indefinitely.

## [6.0.5] - 2026-04-08

Fixed

- **Post-Ad Native Quality Recovery** - Recovery reloads now prefer the forced native `PlaybackAccessToken` player type before any remembered backup type, preventing post-ad reloads from getting stuck on the reduced-quality `autoplay` ladder.
- **Delayed Native Return After Backup Ads** - Backup-stream ad exits now trigger the native player reload and access-token refresh path immediately instead of waiting for the later stall watchdog, reducing prolonged fallback playback and helping the normal quality ladder return sooner.

## [6.0.0] - 2026-04-07

Fixed

- **Exit-Time Counter Flush Durability** - Bridge-side ad and DOM-ad counter flushes now persist each pending batch before unload-time delivery and replay them safely, preventing valid totals from being dropped when Twitch tabs close or MV3/runtime delivery is late.
- **Cross-Tab Counter Replay Queue Race** - Pending bridge counter flushes are no longer stored in a single shared `localStorage` array; each flush now persists under its own key so simultaneous Twitch tabs cannot overwrite or resurrect each other's replay batches.
- **Single-Slot Retry Starvation** - Counter persistence retries now track each failed flush independently instead of keeping only one in-memory retry payload, so transient runtime failures no longer strand older batches until the next page reload.
- **DOM Counter Startup / Toggle Drift** - Page-side `DOM Ads Blocked` counting now waits for the resolved toggle state and stored DOM count before incrementing, and it no longer keeps counting while ad blocking is disabled.
- **DOM Counter Route Debounce Suppression** - DOM cleanup debounce is now scoped to the current playback route/media instead of only the cleanup kind, so the next stream or page does not lose a legitimate same-kind DOM cleanup count during fast Twitch SPA navigation.
- **Worker Eviction Regression** - Worker tracking no longer hard-caps active Twitch workers at two, preventing legitimate player, mini-player, or preview workers from being terminated during normal site use.
- **Reload Preference Restore Race** - Delayed native-player preference restoration is now scoped to the originating playback context, so channel or VOD navigation cannot restore stale quality, mute, or volume settings onto the next route.
- **Long Ad Resume Expiry** - Post-ad resume intent now stays armed across longer Twitch ad pods instead of expiring after the original short window and leaving playback paused or stalled at ad exit.
- **Ad-Ended Cleanup Recovery Jank** - Post-ad artifact cleanup no longer does a large synchronous DOM sweep directly inside the `AdEnded` recovery task; cleanup is now deferred and grouped so playback resume and media restore stay responsive.
- **DOM Display-Ad Signal Coverage** - Display-shell detection now uses bounded near-player preflight signals and includes CTA-only and banner-text-only Twitch variants, so newer player-surface display ads reach the existing collapse path reliably.
- **Popup Cleanup Starvation** - Anti-adblock / Turbo popup cleanup now runs even when the same scan already suppressed another DOM ad path, preventing overlays from surviving just because display-shell or direct-media cleanup matched first.
- **Popup Fallback Scan Gating** - The broad anti-popup fallback sweep now only runs on forced scans, recent popup-like mutations, recent popup cleanup, or a low-frequency background interval, reducing steady-state whole-page scan cost during normal playback.
- **Turbo Popup Copy Detection** - Popup detection now recognizes newer Twitch anti-adblock wording such as `Consider Turbo`, `ad-free viewing`, and `fully enjoy Twitch`, improving cleanup against current Twitch copy changes.
- **Channel Subpage Playback Context Leak** - Twitch channel subpages such as `/channel/videos`, `/channel/about`, and similar non-player routes no longer inherit the live playback context just because the first path segment matches a channel name.
- **SPA Recovery Timeout Staleness** - Playback recovery timers now validate against the current URL-derived route context immediately instead of waiting for delayed page-state sync, preventing stale resume or reload callbacks from firing after Twitch SPA navigation.
- **Stale Worker Navigation Leakage** - Worker `AdDetected`, `AdEnded`, and `ReloadPlayer` events now validate against the event's own stream context before accepting the rebased page context, preventing old workers from mutating the next Twitch route after SPA navigation.
- **Per-Stream Reload Marker Scoping** - Player reload markers now carry explicit playback context and are consumed only by the matching playlist stream, preventing multi-context workers from applying reload hints to the wrong stream.
- **Worker Bridge Protocol Collisions** - Hooked worker control messages now travel through a private TTV AB bridge envelope, so unrelated worker traffic is no longer swallowed just because another script or Twitch uses a generic `{ key: ... }` message shape.
- **Early-Ad User Pause Override** - The player now tracks recent explicit playback interactions so a real user pause during Twitch's early ad-start and backup-player suppression windows is preserved instead of being treated as extension-owned and auto-resumed after the ad.
- **Late Ad-Pause Recovery Suppression** - Pauses caused by Twitch during an active ad or pending post-ad recovery are now treated as ad-owned unless they were paired with an explicit user interaction, so long ad pods no longer disable the post-ad resume and reload path.
- **Replay-On-Live Post-Ad Loading Stall** - When a live channel temporarily exposes replay/VOD-style player content, post-ad recovery no longer drops that player from the recovery path; the resume intent now stays armed and the watchdog can escalate into the guarded native-player reload instead of leaving the player stuck loading after `AdEnded`.
- **Startup Ads Counter Restore Drift** - Page-side `Ads Blocked` restore now merges any blocked-ad deltas captured before the initial stored count sync, preventing startup prerolls from being undercounted if they land during extension initialization.
- **Worker Bootstrap Main-Thread Stall** - Hooked worker startup no longer clones the original Twitch worker source through a synchronous page-thread `XMLHttpRequest`; it now boots the original script with `importScripts(...)` or `await import(...)` inside the worker itself, reducing jank during worker creation and crash recovery.
- **Post-Ad Backup Recovery Loop Guard** - Backup-stream ad exits now avoid the immediate native-player reload and pause/play pulse that could trigger a fresh Twitch ad request right after `AdEnded`, preventing the blocker from restarting the ad cycle unnecessarily.
- **Playlist Lifecycle Scoping** - Unknown backup playlists no longer inherit the active ad lifecycle, and stale cached ad segments are no longer treated as proof that an ad is still active, reducing stuck-loading and repeated backup-selection loops after ad recovery.
- **Obfuscated React Tree Recovery** - Fallback structural discovery was added for the Twitch internal player state component after it was obscured from the standard DOM node lookup hook, ensuring that the post-ad recovery sequence is no longer permanently suppressed by a failed component validation during the pause/play routine.
- **Post-Ad Recovery Bypass Loop Guard** - Post-ad recovery now dynamically memorizes the specific ad-free backup stream type that circumvented Twitch pre-rolls. This prevents the extension from blindly falling back to default ad-bearing proxy tokens which recently triggered post-ad stalling and artificial ad loop cycles.

## [5.1.4] - 2026-04-05

Fixed

- **Counter Persistence On Navigation / Close** - Bridge-side ad and DOM-ad counter deltas now survive Twitch SPA route changes and flush on tab close, preventing valid blocked-ad totals from being lost during channel switches or page unloads.
- **Reserved Twitch Route Parsing** - Playback-context parsing now recognizes Twitch popout, embed, and moderator routes correctly instead of treating reserved path segments as live channel names.
- **Bridge Session Rebind Hardening** - The page bridge now binds to a per-session token and rejects unrelated later port swaps, reducing spoofable page-side event injection into counter and toggle state.
- **Buffer Recovery Pause-State Guard** - Buffer-fix recovery now checks the player wrapper, core state, and media element together before attempting pause/play or reload recovery, avoiding false interventions on already-paused playback.
- **Media-Clock Drift Correction** - Live-edge drift repair now uses the actual HTML media clock instead of stale core position snapshots, preventing unnecessary seek jumps during healthy live playback.
- **Backup Playlist Playability Gate** - Ad recovery no longer promotes non-empty but unplayable backup playlists; candidate backups must contain real media segments before they can replace the current stream.
- **Playlist URL Alias Matching** - Worker-side stream-info and resolution lookup now normalize playlist URL aliases so token/query churn and current-live VOD transport mismatches do not break backup recovery routing.
- **Metadata-Only Strip Empty-Playlist Recovery** - When Twitch marks an ad playlist only with metadata tags, the strip path now restores stripped segments rather than returning an empty playlist if no clean backup is available.
- **Post-Ad Spinner Recovery** - Post-ad recovery intent now survives Twitch's false "not paused" loading state, fallback/backup ad exits now escalate into one guarded native-player reload when playback remains unhealthy, and ad-start intent is preserved even if the player instance is still being rebuilt.
- **Hidden-Tab Monitor Backoff** - Playback-intent and live-buffer watchdog loops now consult Twitch's native visibility state and back off sharply in hidden tabs, reducing background CPU work when several Twitch tabs are open.
- **Popup Fallback Scan Scope** - Anti-popup cleanup no longer walks every button, link, heading, paragraph, and span in the document; it now inspects bounded popup-root candidates and only searches text inside those overlays.
- **MutationObserver Hot-Path Trimming** - DOM mutation prefiltering no longer does subtree-wide `querySelector(...)` checks inside the synchronous observer callback, and hidden tabs now defer rescan bursts until the page is visible again.
- **Cross-Tab Counter Fanout Reduction** - Storage-driven `Ads Blocked` restores no longer rebroadcast absolute count updates into every worker in each open tab; worker-side totals now reconcile from the reported event delta instead.

## [5.1.3] - 2026-04-04

Fixed

- **Post-Ad Recovery Without Buffer Fix** - Fixed a regression where disabling the Buffer Fix toggle could leave live playback stuck on a loading spinner after ads because the post-ad recovery path exited before it could resume or reload the player.
- **Ad-Recovery / Buffer-Fix Separation** - Kept the Buffer Fix toggle scoped to normal live-buffer interventions only, while preserving the dedicated post-ad resume and reload safety net so ad blocking still recovers cleanly when Twitch ends playback at ad exit.
- **Less Aggressive Buffer Fix** - Tightened live stall detection so the buffer fix no longer fires just because Twitch is intentionally running a low-buffer catch-up window with future data still available.
- **Safer Live-Edge Drift Correction** - Limited automatic live-edge seeks to cases where the media element still reports future-ready playback data, avoiding forced jumps during active rebuffers.

## [5.1.2] - 2026-04-03

Added

- **Buffer Fix Toggle** - Added a new "Buffer Fix" toggle to the popup UI, allowing users to enable or disable the experimental player buffer recovery behavior dynamically without needing to reload the page or extension.
- **Toggle UI Redesign** - Compacted the popup layout into a sleek dual-toggle container, giving both Ad Blocking and Buffer Fix controls equal prominence without expanding the popup's spatial footprint.

Fixed

- **Ad Cleanup Zero-Width Obfuscation** - Hardened internal DOM ad detection against zero-width Unicode characters (`\u200B`, `\u200C`, etc.) which Twitch was using to obfuscate "Ad" labels and bypass cleanup.
- **Ad Cleanup Pipeline Optimization** - Refactored the DOM ad and shell cleanup routines so direct media stripping, display shell flattening, and promoted page collapsing all execute in a single sweep rather than short-circuiting on the first match.
- **Buffer Recovery Stability** - Changed the buffer fix recovery chain to explicitly re-fetch the live Twitch player instance before applying unpause intent, preventing the script from crashing or operating on a recycled React fragment.
- **Cross-World Bridge Plumbing** - Added full isolated-bridge protocol support for the new buffer toggle, ensuring real-time toggle changes serialize reliably into the page context.
- **VS Code Type Resolution** - Refactored `tsconfig.json` into a proper Solution Project configuration separating global module contexts from module-scoped runtime contexts to fix IDE type-checking collisions.

## [5.1.1] - 2026-04-01

Fixed

- **Post-Ad Pause Intent Preservation** - Ad end cleanup no longer clears a real user pause, and the delayed resume path now only runs when the stream was actually playing before the ad cycle started.
- **Buffer Lifecycle Reset Hardening** - Buffer-fix counters, cached player references, and recovery cooldown state now reset on reloads, route changes, and disable transitions so fresh playback sessions do not inherit stale recovery state.
- **Live-Edge Buffer Guard** - The buffer monitor now distinguishes a true frozen player from a temporary empty live edge, skipping the old pause/play recovery in that state and only escalating to a reload if live-edge starvation persists.
- **Toggle-Off Recovery Cleanup** - Disabling ad blocking now immediately clears page and worker ad-recovery state, restores suppressed media, and stops stale post-ad resume behavior without waiting for another playlist transition.
- **Stream State Isolation** - Stream-info fallback now prefers the active media key, and per-stream reset no longer clears the shared ad-segment quarantine cache for unrelated playback contexts.

## [5.1.0] - 2026-04-01

Fixed

- **Infinite Buffer Fix Loop** - Resolved a race condition where the extension's buffer recovery logic (which rapidly pauses and plays the stream) could be ignored by Twitch's React player causing the stream to stick in a paused state and spam `EventEmitter` memory leak warnings.
- **Buffer Fix Reload Failsafe** - If the stream buffer stalls and the lightweight recovery fix fails 3 consecutive times, the extension will now automatically escalate to a full playlist reload to force the stream to recover.

## [5.0.9] - 2026-04-01

Fixed

- **Buffer Fix Pause Freeze** - Fixed a race condition where the extension's programmatic playback pause during a buffer recovery attempt could be misinterpreted as a user-initiated pause, which would permanently block subsequent resume attempts and leave the player stuck in a paused state.

## [5.0.8] - 2026-04-01

Fixed

- **Post-Ad Player Pause Fix** - Widened the programmatic-pause detection guard window and made pause-intent suppression null-safe so Twitch's native ad-transition pause events are no longer misinterpreted as user intent, which previously could leave the player stuck paused after ad recovery.
- **Post-Ad Audio/Video Desync Fix** - After an ad-recovery player reload on a live stream, playback now explicitly seeks to the live buffer edge when the video position drifts more than 2 seconds behind, preventing the audio-ahead / video-behind desync that could persist after ad breaks.
- **Live Playback A/V Drift Correction** - The buffer monitor now continuously checks for audio/video sync drift during live playback and auto-corrects by seeking to the live edge when the video position falls more than 4 seconds behind the buffered head, catching desync that develops gradually after ad transitions.

## [5.0.7] - 2026-03-27

Fixed

- **Queued Counter Delta Preservation** - Persisted ad counters now preserve queued local deltas when another Twitch tab updates storage first, preventing valid ad and DOM-ad counts plus per-channel attribution from being dropped before the background flush completes.
- **Bridge Handshake Reconnects** - Page-side bridge handshakes can now bind again after a port disconnect, allowing the isolated bridge channel to recover cleanly instead of retrying forever against a one-time listener.
- **Exact Backup Variant Framerate Matching** - Backup stream selection now compares parsed frame rates numerically, so same-resolution `30fps` and `60fps` variants pick the correct clean fallback instead of the first resolution match.
- **Playback Context Recovery Reset** - Route and media-context changes now clear stale reload and recovery cooldown state, preventing the previous stream's recovery markers from suppressing a required reload on the next stream.
- **Removal-Triggered Stale Shell Cleanup** - DOM ad cleanup now reacts to ad-node removals as well as additions, so lingering display-shell wrappers collapse immediately when Twitch tears the ad DOM out of the player.
- **Bridge Reconnect State Replay** - Reconnected page-side bridge ports now immediately replay the current toggle and counter state, preventing stale enabled status or ad counts after a transient port drop.
- **Stale Navigation Event Rejection** - Worker, bridge, and rescan paths now reject playback events as soon as Twitch navigation leaves the originating media context, preventing old-stream counters, reloads, and cleanup work from leaking into later routes.
- **Popup Transition Timing** - The popup statistics panel now derives its collapse fallback from the actual computed transition timing, preventing the close animation from snapping shut before the CSS transition finishes.

## [5.0.6] - 2026-03-26

Fixed

- **Lingering Display Shell Layout Flattening** - Stale display-shell roots now stay flattened until Twitch clears leftover shell classes, preventing black L-shaped layout artifacts from lingering beside the live player after ad cleanup.
- **Lower-Third Layout Wrapper Collapse** - Lower-third display-ad wrappers near the player are now promoted into the layout-reset path, preventing bottom black bars from staying behind after the ad iframe is hidden.
- **Right-Side Inset Wrapper Collapse** - Explicit display-shell ads now also probe inferred side-inset player wrappers even without an ad label, preventing right-edge black columns from lingering after the DOM ad is hidden.
- **Ad Recovery Resume Hardening** - Post-ad resume intent now survives transient player pauses and keeps retrying through the live buffer monitor until playback actually resumes, reducing cases where ad recovery leaves the stream paused.
- **Stale Side Inset Collapse Hardening** - Previously reset player-shell wrappers now stay collapsed until the residual right/bottom inset actually clears, preventing paused ad-recovery transitions from reintroducing the side black bar.

## [5.0.5] - 2026-03-25

Fixed

- **Navigation Cleanup Hardening** - Twitch SPA route changes now clear stale competing-media suppression state so old media elements do not stay retained or muted across long channel-hopping sessions.
- **Stale Recovery Timeout Cancellation** - Ad-detected, backup-selection, and ad-ended playback recovery retries are now tracked against the active media context and canceled on navigation, preventing old-channel resume/reload work from waking up after a route change.
- **Idle DOM Scan Backoff** - The page-side DOM cleanup watchdog now backs off its idle polling during stable clean playback and ramps back up on relevant ad or route activity, cutting periodic whole-page scan work during long sessions.
- **Playback Intent Heartbeat Backoff** - The 500ms playback intent monitor now slows down during no-media gaps and caches empty primary-media lookups, reducing repeated React/player discovery on non-playback pages and during Twitch SPA transition windows.
- **Live Buffer Monitor Scoping** - The live buffer watchdog now sleeps off non-live routes and drops cached player references when the active media key changes, preventing stale player polling after channel navigation.
- **MutationObserver Hot-Path Cleanup** - The observer prefilter now stays layout-free before it schedules a deferred scan, avoiding near-player detection and size reads inside the synchronous callback.
- **Stale Display Shell Cleanup Scoping** - Residual display-shell cleanup now only trusts recent real display-ad activity or extension-owned markers, reducing repeated stale cleanup passes and log noise without changing blocked-ad or DOM cleanup counting behavior.
- **Lingering Display Shell Layout Flattening** - Stale display-shell roots now stay flattened until Twitch clears the leftover shell classes, preventing black L-shaped layout artifacts from lingering beside the live player after ad cleanup.

## [5.0.4] - 2026-03-25

Fixed

- **Performance Audit & Fixes** - Fixed 9 distinct hot-path performance bugs in the ad-scanning and player monitoring pipelines.
- **Cache Hit Restoration** - Fixed broken `undefined` cache guards in player and overlay bounding-box lookups (which recently broke after migrating to `null` sentinels), restoring zero-cost cache hits on every scan cycle.
- **Layout Thrashing Removed** - Removed expensive per-node `getBoundingClientRect()` and `getComputedStyle()` calls from the visible element checks, replacing them with cheap `offsetWidth`/`offsetHeight` fast paths.
- **Set Deduplication** - Replaced O(n) array lookups in the overlay bounding-box aggregator with O(1) Set tracking.
- **MutationObserver Calm Down** - Avoided triggering synchronous layout flushes inside the MutationObserver callback (which could run dozens of times per second during heavy chat).
- **Scan Pipeline Early Returns** - Added early-return shortcuts to the display-ad cleanup scan, bypassing 20+ heavy DOM queries on every cycle during clean native playback.
- **Player Monitor Stabilized** - The 500ms playback intent monitor now caches the active React/fiber tree lookup and skips the traversal entirely when the stream's media key hasn't changed.
- **Counter Route Hardening** - Worker `Ads Blocked` persistence now accepts the page-scoped media key in addition to the stream media key, so current-live VOD pages no longer drop valid ad counts when Twitch serves `/videos/<id>` playback through the live channel transport.
- **DOM Cleanup Counter Scope** - The DOM cleanup debounce now applies per cleanup kind instead of globally, preventing one overlay/display cleanup from suppressing a different cleanup that lands within the same second without changing scan cadence or adding new hot-path work.

## [5.0.3] - 2026-03-24

Changed

- **JavaScript-to-TypeScript Repo Conversion** - The repo was converted from checked-in JavaScript source files to a TypeScript-based layout, `npm run build` now compiles the TypeScript build runner before execution for wider Node compatibility, unpacked-extension loading now targets `dist/manifest.json`, and Chrome store packaging can be generated locally with `npm run package:chrome`.

Fixed

- **Spoofable Bridge Messages** - Sensitive page-to-extension state sync no longer relies on raw `window.postMessage` traffic for toggles, counter restores, achievements, and ad-count persistence events. A dedicated `MessagePort` bridge now carries those messages through a private channel instead.
- **Counter / Worker Event Hardening** - Bridge-side stat persistence no longer stops retrying after a couple of transient runtime failures, DOM cleanup kinds now stay aligned with emitted runtime events, explicit per-event deltas are preserved through the bridge pipeline, VOD/live route filtering now uses media keys instead of only live-channel names, and stale worker restarts are skipped after Twitch SPA navigation.
- **DOM Scan / Navigation Hot Path** - Player-side popup, display-ad, and direct-media detection no longer repeat the same full-document selector passes and O(nÂ²) dedupe patterns on every scan. The runtime now reuses Set-based selector dedupe, combines visible/near-player checks, filters mutation noise with grouped selectors, tries the cheaper targeted popup selectors before the broad fallback sweep, defers route-change rescans into a short settled burst, and keeps fewer stale Twitch workers alive during SPA channel navigation.

## [5.0.2] - 2026-03-23

Fixed

- **Twitch Page Stutter** - Reduced the popup/display-ad cleanup hot path that could make Twitch pages hitch or briefly freeze when ad UI appeared, especially during prerolls, display ads, or popup detection.
- **Player Overlay Search Scope** - CTA, banner, and ad-label detection now searches near the active player instead of repeatedly sweeping the full document, cutting unnecessary layout and selector work during normal playback.
- **Mutation Scan Noise** - Generic button and link churn no longer counts as an ad-scan trigger, so routine Twitch UI updates do not keep scheduling extra rescans.

## [5.0.1] - 2026-03-21

Fixed

- **Channel Navigation Pause Fix** - SPA channel switches now clear stale pause intent from the previous player instance and ignore disconnected/non-primary media pause events, preventing the next stream from inheriting a paused state.
- **Post-Ad Resume Hardening** - Ad-end and buffer-fix recovery now suppress false pause intent and run guarded resume retries so playback is less likely to remain paused until a manual click after ads.

## [5.0.0] - 2026-03-21

Added

- **VOD Ad Blocking Support** - Added `/videos/<id>` playback-context detection plus VOD usher and token handling so Twitch VODs run through the same ad-strip and backup-stream recovery flow as live streams.

Fixed

- **Playback Context Isolation** - Worker state, stale-event checks, and post-ad cleanup now track a shared media key, preventing live and VOD routes from leaking ad or recovery events into the wrong player.
- **Current-Live VOD Event Routing** - When Twitch serves an active livestream's VOD page through the live channel transport, worker ad and reload events now keep the page's media key so recovery is not rejected as stale.
- **Live-to-VOD SPA Player Recovery** - Route changes from a live stream into its VOD now trigger a guarded player resync when Twitch leaves the old live player attached, preventing the large static `?` placeholder until a manual refresh.
- **Direct Amazon MP4 VOD Ads** - VOD cleanup now detects standalone `m.media-amazon.com` ad video playback near the main player, suppresses that injected media element, nudges playback back onto the actual archive stream, and now requires matching player-ad UI signals so live/VOD transition media is not treated as a standalone ad.

Changed

- **DOM Scan Performance Hardening** - Popup and display-ad cleanup now coalesces repeated rescans, ignores noisy chat-only DOM mutations, and backs off idle polling so the extension does not keep hammering full-page scans during normal playback.
- **VOD Display-Ad Overlay Detection** - Player-side display-ad cleanup now recognizes generic `Learn More` CTA overlays and the `right after this ad break` banner shell, improving cleanup on current-live VOD pages.
- **New Lower-Third SDA Banner Variant** - Added explicit handling for Twitch's `data-test-selector="sda-frame"` / `#stream-lowerthird` lower-third subscription-display banner so the newer DOM variant is hidden like the older iframe-based SDA banners.

## [4.4.0] - 2026-03-21

Fixed

- **Display Ad Feedback Button Artifacts** - Player-side display-ad cleanup now upgrades matched `Ad` labels to their enclosing feedback-button wrapper when Twitch renders the `Leave feedback for this Ad` overlay, so the full lingering control is hidden instead of only the inner text node.

## [4.3.9] - 2026-03-21

Fixed

- **Lingering Display Ad Labels** - Display-ad cleanup now gathers matching player-side ad label elements and hides them directly, removing leftover `Ad` / countdown-style badges that could remain visible near the stream player.

## [4.3.8] - 2026-03-19

Fixed

- **Auto Locale Resolution** - The popup's `Auto` language mode now prefers Chrome's UI locale plus the browser's preferred-language list instead of only `navigator.language`, and it correctly treats Traditional Chinese variants like `zh-HK` and `zh-MO` as `zh_TW`.

Changed

- **Locale Polish** - Refined shipped non-English popup strings and manifest locale metadata so labels, descriptions, and helper text read more naturally across the supported locales.

## [4.3.7] - 2026-03-19

Fixed

- **Lower-Third Display Ad Iframes** - The DOM blocker now treats Twitch `sda-iframe-*` / `Stream Display Ad` lower-third iframes as explicit display-ad signals, so Amazon-backed `srcdoc` lower-third banners are hidden and cleaned up reliably during and after ad recovery.

## [4.3.6] - 2026-03-19

Fixed

- **Cross-Tab Counter / Stats Races** - Persisted counters and statistics now update through a dedicated extension background worker, eliminating the per-tab read/modify/write races that could lose totals, daily buckets, per-channel stats, and achievement unlocks.
- **Backup Policy Bypass** - Backup stream selection no longer promotes fallback or minimal-mode playlists after the clean-playback policy rejected them, preventing ad-marked backups from slipping back into playback.
- **Token Relay Fallback** - Backup token requests now create a fresh abort controller for direct-fetch fallback after a relay timeout, so relay failures do not poison the retry path with an already-aborted signal.
- **Bridge Event Validation** - The bridge now ignores cross-channel and malformed DOM cleanup events before they reach persisted counters, reducing bad state from stale or invalid page-side events.

## [4.3.5] - 2026-03-19

Fixed

- **Post-Ad Audio Delay** - During ad recovery the page now suppresses competing `video` and `audio` elements, then restores their original mute/volume state when the ad ends so stale backup-player audio cannot linger behind native playback.
- **Ad-End Channel Matching** - Worker ad events now normalize observed channel names before stale-channel checks, preventing valid `AdEnded` cleanup from being skipped because of casing or route-format differences.

## [4.3.4] - 2026-03-18

Fixed

- **Worker Crash Recovery** - Worker restarts now recreate the original Twitch worker instead of attempting to relaunch from a stale injected blob URL.
- **Player Preference Preservation** - Player quality, mute, volume, and related preferences are now preserved through explicit snapshot/restore during reloads instead of a global `localStorage` monkey patch.
- **Route-Change Handling** - Popup-blocker route resets no longer monkey-patch `history.pushState` / `history.replaceState`; URL changes are now handled through native events and the existing DOM observers.
- **Device ID Capture** - Twitch `unique_id` synchronization no longer overrides `localStorage.getItem`; the runtime now syncs the device ID directly during initialization, worker bootstrapping, and GQL interception.

Changed

- **Tooling Updates** - Updated Biome to `2.4.7` and Knip to `6.0.0-1`, including the corresponding schema metadata refresh.

## [4.3.1] - 2026-03-17

Fixed

- **DOM Counter Race Condition** - Persisted DOM deduplication state across route changes so stale picture-in-picture shells are only counted once.
- **Post-Ad Player Resume** - Added state-gating to player resumes after ads so it respects the user's manual pause choice.
- **Transient Ad-End Resets** - Debounced ad-end evaluations in the processor to prevent premature test resets from spurious clean playlists.
- **Worker Initialization Guards** - Guarded worker blob instantiation to prevent SecurityErrors on revoked URLs during crash recovery, and strictly checked worker reloads against current channel contexts.
- **Unused Variables** - Removed unused variables in the worker hooks to resolve Biome linter warnings.

## [4.2.7] - 2026-03-13

Fixed

- **Post-Ad Reload Loops** - Ad recovery no longer drops back into a native reload path right after `AdEnded`, preventing the player from immediately restarting the same ad cycle.
- **Post-Ad Resume Safety** - Player resume intent is now tracked across ad cycles so playback is only resumed when the viewer had actually been watching before Twitch interrupted the stream.
- **Blocked Counter Inflation** - Worker ad-end detection now waits for confirmed clean media playlists instead of treating a transient clean-looking playlist as the end of the ad, which stops repeated `AdBlocked` increments during a single ad pod.
- **Stale Display Shell Cleanup Churn** - Residual display-shell and mini-player artifacts are now signature-deduped during stale cleanup, preventing repeated DOM cleanup counting and redundant layout-reset passes on the same leftover shell.
- **Duplicate Worker Helper Injection** - `_getStreamVariantInfo` was being serialised into the worker blob twice, doubling that code path in every spawned worker and risking a redeclaration error in strict-mode contexts. The duplicate injection has been removed.
- **Worker Restart Failure** - Worker auto-restart was calling `new Worker(blobUrl)` with a URL that had already been revoked via `URL.revokeObjectURL`, causing all restart attempts to silently fail with a `SecurityError`. The injected code is now stored so each restart creates a fresh blob URL.
- **Cross-Channel Player Reload** - `ReloadPlayer` messages from the worker carried no channel identifier, allowing a background tab's worker completing an ad cycle to trigger a player reload on a different foreground channel. The message now carries the channel name and the handler applies stale-channel gating consistent with other worker events.
- **ReloadAfterAd Default** - The `ReloadAfterAd` state flag used `?? true` as its undefined-fallback, which would silently enable post-ad player reloads if the constant was ever absent. The fallback is now `?? false`, matching the constant's intended default.

## [4.2.6] - 2026-03-11

Fixed

- **Popup Safety Guards** - The popup now exits safely when required UI nodes are missing, guards startup/toggle/statistics storage failures, normalizes malformed persisted counters/stats, and recovers invalid saved locale values instead of breaking the UI.
- **Popup Accessibility / Interaction Polish** - Improved keyboard and focus behavior for the stats toggle and achievement badges, restored native button/label semantics, stabilized helper status messaging, added chart/list semantics, localized live labels, and preserved reduced-motion behavior.
- **Footer / Version Label Cleanup** - Footer link hover text and aria labels were tightened to shorter, more natural wording across locales, and the version badge now keeps both its static fallback text and localized accessibility label in sync.
- **Achievement Rendering Hardening** - Popup achievement labels, progress, and next-achievement messaging now fall back safely when locale data is missing or malformed, while runtime toast rendering escapes dynamic text and avoids body/null timing crashes.
- **Channel / Counter Normalization** - Popup and bridge logic now normalize channel names, channel totals, daily buckets, achievement lists, numeric-string counters, finite event counts, and malformed stats maps so persisted data is rendered consistently.
- **Stats Write Reliability** - Repeated ad and DOM-ad increments are now batched more safely, retry paths are bounded, fresh storage state is re-read after failures, and queued deltas are dropped when stored totals reset so stale writes do not clobber good data.
- **Bridge / Message Validation** - Bridge and page message handlers now require same-window trusted payload shapes, finite counts, boolean toggle state, and string achievement ids before mutating runtime or popup state.
- **UI Toast Safety** - Welcome, donation, and achievement toasts now avoid duplicate scheduling/listeners, guard localStorage access, reuse existing nodes more safely, skip rendering when `document.body` is unavailable, and use opener-safe external links.
- **Popup Stats Presentation** - Weekly chart bars now keep localized number formatting and explicit aria labels, collapse transitions are more stable, the panel resizes to content, and top-channel rows render through safe DOM APIs instead of string HTML.
- **Locale Polish** - Popup copy and extension metadata across all shipped locales were reviewed and updated so phrasing, labels, and descriptions read more naturally.

Changed

- **Build Validation Expansion** - `build.js` now validates popup element/link wiring, translation coverage and placeholders, shared counter/date/achievement definitions, locale-directory parity, canonical repo/homepage metadata, safe external-link behavior, and docs wording around privacy/storage metrics.
- **Manifest / Metadata Sync** - The manifest now keeps localized action titles plus canonical homepage/short-name metadata, while package/package-lock/README/changelog/generated bundle metadata are enforced in sync for the 4.2.6 release line.
- **Docs Refresh** - README and changelog release notes were expanded to better reflect the full 4.2.6 popup, stats, localization, and validation hardening work.

## [4.2.5] - 2026-03-11

Fixed

- **Worker Crash Loops** - Hardened worker/bootstrap message handling and playlist parsing to prevent restart loops caused by malformed or non-standard frontpage, home, and outstream worker contexts.
- **Worker Runtime State Sync** - Newly created or restarted workers now receive current toggle state, blocked-ad counts, current ad channel, and pinned backup player state immediately instead of waiting for later rebroadcasts.
- **Intentional Worker Eviction** - Workers intentionally terminated during worker-cap cleanup are no longer misclassified as crashes and restarted unnecessarily.
- **Paused-Player Recovery** - Recovery reloads are no longer suppressed just because Twitch reports the player as paused.
- **Ad-End Channel Handling** - Worker `AdEnded` events now carry channel context so stale-channel protection can correctly reject old ad-end events.
- **Native-Restore Cleanup** - Disabling ad blocking during an active ad cycle now clears stale ad-cycle and page-side recovery state more reliably when returning to native playback.
- **Playback Token Parsing** - `_extractPlaybackAccessToken` now unwraps nested, batched, and array GraphQL payloads more defensively and preserves payload/error diagnostics when Twitch returns unexpected response shapes.
- **Worker Backup Token Requests** - Backup `PlaybackAccessToken` fetches now relay through the page fetch context instead of depending on direct worker request behavior that could return unusable `server error` responses.
- **Backup Switch Recovery** - Selecting a usable backup player type now triggers a guarded player reload and tracks backup-stream state so the player actually leaves Twitch's static ad shell instead of getting stuck with ad audio still playing.
- **Post-Ad Freeze Recovery** - Added a direct ad-end reload path so the player is less likely to remain frozen or visually stale after Twitch hands playback back to the native stream.
- **Fallback Candidate Tightening** - Reduced dead-end fallback churn by removing weaker backup candidates and tightening minimal-request fallback selection around the more reliable recovery paths.
- **Duplicate Toggle Propagation** - Removed overlapping popup and bridge rebroadcast paths so toggle changes are applied once through the canonical storage-sync flow.
- **Toggle State Ordering** - Bridge toggle handling now lets storage changes drive canonical runtime state updates, avoiding out-of-order bridge-state mutation.
- **Duplicate Startup Replay** - Startup count/toggle replay now ignores identical restores instead of reapplying duplicate state or rebroadcasting redundant worker updates.
- **Duplicate Backup Selection Churn** - Repeated same-value backup selection events no longer reapply pinned backup state or rebroadcast unnecessary worker updates.
- **Storage Failure Hardening** - Added guards for popup and bridge storage read/write failure paths so toggle state, counters, and popup statistics fail safely instead of silently drifting or throwing.
- **Counter Persistence Reliability** - Counter deltas are now requeued after storage write failures instead of being silently dropped.
- **Stats Retry Safety** - Stats updates now retry from fresh storage state after write failures, avoiding stale snapshot overwrites and reducing lost achievement/stat updates.
- **Stats Read Guards** - Hardened `getAdsBlocked`, `updateStats`, `flushCounters`, popup init, and popup statistics reads against empty or failed storage results.
- **Stats Schema Hardening** - Popup and bridge now normalize malformed stats shapes, finite counts, per-channel totals, chart data, and achievement lists before rendering or writing.
- **Finite Count Validation** - Runtime message restores and popup/bridge counter paths now reject `NaN` and other non-finite values instead of treating any JavaScript `number` as valid state.
- **Retry Loop Bounding** - Bridge counter flushes and stats refreshes now cap retry chaining on persistent storage failures instead of requeuing forever.
- **Hidden-Tab Crash Recovery** - Hidden-tab crash recovery now has a fallback refresh path and avoids duplicate refresh triggers when the tab becomes visible before the timer fires.
- **Wrong-Route Rescan Safety** - Channel-tagged ad-blocked rescans are now ignored on the wrong route instead of triggering follow-up cleanup outside the active channel context.

Changed

- **Worker Helper Injection Guard** - Build-time validation now fails if worker-injected helpers like `_getFallbackPromotionPolicy` or `_extractPlaybackAccessToken` are referenced without being bundled.
- **Worker Helper Dependency Coverage** - Build validation now also checks the helper dependency chain used by playback-token parsing so worker bundles cannot reference newly introduced token helpers without injecting them too.
- **Shared Definition Parity Checks** - Build-time guards now keep popup, bridge, UI, locales, README, changelog, and manifest metadata synchronized for achievements, translations, routes, versions, and documented counts.
- **Localized Manifest Guardrails** - `build.js` now fails if `manifest.json` stops using `__MSG_extName__` / `__MSG_extDesc__`, protecting locale-backed extension naming from accidental plain-string drift.
- **Popup Status Message Tuning** - Opening the popup or receiving remote state syncs now keeps the helper text stable on `Changes take effect instantly`; the temporary green/red status flash is reserved for user-initiated toggle changes.
- **Native Player-Type Truth Source** - Native player-type state is now learned from token responses instead of request bodies, so observational `site` requests no longer overwrite the effective `popout` state.
- **Message Payload Validation** - Page-side message listeners now require trusted same-window sources plus well-typed payloads for toggles, counts, channels, and achievement ids before mutating runtime state.
- **Removed-Path Lockouts** - Build-time guards now fail if removed reload-after-ads, dead backup-tracking, stale stats, or dead worker-message identifiers reappear in live source.
- **Removed-Feature Residue Cleanup** - Deleted the last leftover bridge cleanup wiring for the removed reload-after-ads setting so the feature is fully gone instead of being lazily migrated forever.
- **Intentional Sharp-Edge Isolation** - Build-time checks now keep the worker bootstrap `eval(wasmSource)` and synchronous worker-source XHR isolated to their known bootstrap path instead of silently spreading.
- **Safer External Opens** - Popup footer, donate buttons, and runtime UI reminder opens now use `noopener,noreferrer`, and build validation now enforces that `_blank` opens keep that opener-safe pattern.
- **DOM-Safe Rendering** - Popup next-achievement rendering and runtime achievement toasts now avoid or escape dynamic HTML content instead of trusting interpolated strings.
- **Popup State Recovery** - Popup language, counters, channels, charts, and achievements now normalize malformed persisted values before rendering so corrupted local state does not break the popup.
- **Biome Cleanup** - Resolved remaining Biome formatting and lint violations so the repo stays clean under the current lint baseline.
- **Knip 6 Readiness** - Updated the `knip` dependency and schema to `6.0.0-0` and reverified the production scan with the new analyzer baseline.

## [4.2.4] - 2026-03-10

Changed

- **Display Ad Detection Tightening** - Refined stream-display and picture-in-picture shell detection so DOM-side cleanup now requires stronger visible ad signals near the main player before it counts or collapses anything.
- **Ad Label Gating** - Visible `Ad` labels near the player are no longer treated as enough on their own; DOM-side display-ad cleanup now also requires a matching shell, PIP, or layout-state signal before it counts as a blocked ad.
- **Explicit vs Inferred Display Shell Handling** - DOM-side stream-display cleanup now separates explicit ad evidence from inferred shell geometry. Explicit player-ad nodes or promo CTAs can count as blocked ads, while geometry-only shell inference is limited to silent layout cleanup.
- **Player Surface Safety** - Limited display-ad cleanup to explicit ad nodes and layout reset paths, reducing cases where broad player overlay removal could blank the video surface or mis-handle stale ad events.
- **Offline Page Ad Handling** - Added dedicated offline channel-page promo ad detection so Twitch's non-live "watch after this break" cards can be hidden and counted without relying on live player ad flow.

Fixed

- **False-Positive Ad Counts** - Clean channels are less likely to increment `Ads Blocked` from leftover stream-display layout classes or unrelated page elements.
- **Label-Only False Positives** - Fixed cases where ordinary player UI or transient `Ad` labels could increment `Ads Blocked` even though no real worker-side ad cycle or display-ad shell was present.
- **Geometry-Only Shell False Positives** - Fixed cases where inferred stream-display wrappers on normal layouts could still fire `ttvab-ad-blocked` and achievements even though only silent shell cleanup should have run.
- **Black Screen With Audio** - Fixed a regression where overly broad display-ad cleanup could leave the player visually black while audio kept playing.
- **Stale Cross-Channel Ad Events** - DOM-side ad handling now ignores stale `ttvab-ad-blocked` events from other channels instead of applying cleanup to the wrong tab.
- **Warning Log Level** - Warning messages were silently routed to `console.info` instead of `console.warn`, making them invisible when filtering by console level.
- **Backup Cache Data Structure** - `BackupEncodingsM3U8Cache` was initialized as an `Array` but used with string keys, causing silent data loss if the cache was ever serialized.
- **Minify Name Collision** - `_reinsert` minified to `_$ri` which was a substring of `_REMINDER_INTERVAL`'s `_$ri2`, risking interference across replacement passes.
- **Tab Visibility Auto-Resume** - Auto-resume after visibility change required the video to be muted, preventing unmuted streams from resuming on tab refocus.
- **Playlist Parser Out-of-Bounds** - The final ad-strip loop computed `lines[i+1]` outside the bounds guard, performing unnecessary work on the last line.
- **Null TextContent Guard** - Popup scan could throw on nodes with null `textContent` during span-length checks.
- **Health-Check False Alarms** - The bridge counter health-check could false-alarm when the `StorageQueue` hadn't finished flushing yet.
- **Popup Chart Average Reset** - `applyTranslations` reset the weekly chart average display to 0 on every language change instead of preserving the real value.
- **Worker Blob URL Timing** - `URL.revokeObjectURL` was called synchronously after worker creation, risking revocation before the browser loaded the blob.
- **Missing Reserved Routes** - `_getCurrentChannelName` in the popup blocker was missing `"jobs"` and `"wallet"` from its reserved-routes set, differing from the equivalent check in the worker hook.
- **Incomplete Minify Map** - 8 internal function names (`_hasPlaylistAdMarkers`, `_syncStreamInfo`, `_resetStreamAdState`, `_getStreamInfoForPlaylist`, `_getFallbackResolution`, `_hasExplicitAdMetadata`, `_isKnownAdSegmentUrl`, `_playlistHasKnownAdSegments`) were missing from the build minification map.
- **DOM/Worker Double-Count** - Display-ad shell and promoted-page ad detection on the DOM side could both fire `_incrementAdsBlocked` while the worker's HLS ad detection already counted the same ad, inflating the Ads Blocked counter.
- **localStorage Hook Chaining** - `_hookLocalStoragePreservation` was initialized after `_hookStorage`, causing the preservation hook to capture the already-wrapped `getItem` instead of the real one. Reordered to preserve the native reference.
- **Perpetual Backup Skip** - `LastPlayerReload` was set on every master playlist refresh, not just actual player reloads. This kept the minimal-requests window perpetually active, permanently skipping early backup player types during ad recovery.
- **Buffer Fix Counter** - After the buffering fix triggered a pause/play or reload, `numSame` was not reset to 0, preventing re-triggering if the same stall persisted after the fix attempt.
- **Crash Monitor Death** - The crash monitor's MutationObserver and interval were disconnected even when `handleCrash` returned early (during `Error #2000` ad-recovery grace period), permanently killing crash detection.
- **Backup Cache Wipe During Ads** - `_syncStreamInfo` cleared `BackupEncodingsM3U8Cache` on every master playlist refresh, forcing expensive token and usher re-fetches during active ad breaks instead of reusing cached backups.
- **Next-Achievement Overwrite** - `applyTranslations` in the popup unconditionally reset the next-achievement hint to the first achievement ("Ad Slayer") on every language change, ignoring the user's actual progress.
- **Stats Silent Failure** - `updateStats` in the bridge script did not check `chrome.runtime.lastError`, causing silent data loss and false achievement notifications when storage operations failed.
- **Achievement Persistence** - The `stats.achievements` array was only written to storage when new achievements unlocked, leaving it uninitialized (`undefined`) until the first unlock.
- **Request-State Source Check** - The `ttvab-request-state` message handler in the bridge was missing an `e.source === window` guard, allowing iframes to trigger state broadcasts.
- **Achievement Progress Denominator** - The popup showed a hardcoded `/12` achievement count instead of using the actual `ACHIEVEMENTS.length`.
- **Achievement Badge Guard** - `renderAchievements` could throw on `badges[i]` if the popup HTML had fewer badge elements than the `ACHIEVEMENTS` array.
- **Worker Header Updates Dropped** - `_hookMainFetch` sent batched header updates (Client-Integrity, Authorization, Client-Version, etc.) to workers as a single array message, but the worker's message handler expected individual `{key, value}` messages. All header updates were silently dropped for the entire session.
- **Stream Info Fallback Sort** - `_getStreamInfoForPlaylist`'s fallback sort used `LastPlayerReload` as tiebreaker, which was `0` for most streams. Now uses a new `LastActivityAt` field set on every master playlist poll.
- **Stale Stream Check Flooding** - The liveness check for existing stream info fetched a variant URL on every master playlist poll (15-30 extra requests/minute). Now throttled to once every 10 seconds.
- **Hook Chaining Order** - Restored `_hookStorage()` before `_hookLocalStoragePreservation()` so that `unique_id` reads through the preservation hook's fallback path still go through the device ID capture hook.
- **Missing Minify Entry** - `_broadcastWorkers` was missing from the build minification map, leaving it unminified in the output.
- **Cross-Tab Counter Race** - Each tab's bridge did a non-atomic read-increment-write on `ttvAdsBlocked`, causing lost counts when multiple tabs blocked ads simultaneously. Replaced with debounced delta-based flush that reads fresh values at write time.
- **Cross-Tab Stats Clobber** - The `ttvStats` object suffered the same cross-tab race, with concurrent writes from different tabs overwriting each other's channel/daily data. Now batched via the same debounced flush.
- **Health Check False Positives** - The counter health check produced false alarms in multi-tab scenarios because it didn't account for cross-tab increments. Removed in favor of the self-correcting delta-based approach.
- **Toggle State Not Propagated** - The `chrome.storage.onChanged` listener updated `bridgeState.enabled` but never posted `ttvab-toggle` to the content script, causing stale toggle state when the popup's `sendMessage` failed to reach a tab.

## [4.2.3] - 2026-03-10

Changed

- **Ad Recovery Stability** - Reworked backup stream recovery so Twitch token, playlist, and reload handling stay synchronized more reliably during preroll and midroll transitions.
- **Native Token Control** - Tightened native `PlaybackAccessToken` handling so the player follows the intended recovery path more consistently instead of drifting back to Twitch's default token flow.
- **Display Ad Shell Handling** - Expanded DOM-side cleanup for Twitch's newer stream-display / picture-in-picture ad layouts, including direct shell selectors, layout-state resets, and post-block rescans when the player leaves white `L`-shaped ad framing behind.
- **Worker and Playlist Hardening** - Strengthened worker bootstrap, playlist parsing, and fallback validation so recovery is less likely to stall, misclassify playback, or accept ad-bearing backup content.
- **Popup, Stats, and Localization Polish** - Consolidated the popup, local-day stats, and localization fixes shipped during the 4.2.2 cycle into the current release baseline.

Fixed

- **Visible Ad Shells After Blocked Ads** - Stream-display ad shells that could survive after `ttvab-ad-blocked` now get explicit DOM collapse and player-layout reset handling, reducing cases where the ad video is blocked but the visual shell stays on screen.
- **Reload and Buffer Loops** - Reduced duplicate ad-recovery reloads, false-positive refreshes, and unstable fallback transitions that could bounce the player during ad windows.
- **Fallback Ad Leaks** - Closed several cases where ad-marked or metadata-only fallback playlists could still slip through as apparently clean playback.
- **Worker Runtime Regressions** - Fixed helper injection, worker sync drift, and compatibility issues that could break recovery or crash the player after Twitch updates.

## [4.2.2] - 2026-03-09

Changed

- **Stream Mapping Refresh** - Master playlist refreshes now rebuild `StreamInfosByUrl`, resolution lists, usher params, and related backup caches on every successful usher fetch. This keeps backup selection aligned with Twitch's latest rotated playlist URLs instead of reusing stale stream metadata.
- **Relative Variant URL Mapping** - Stream metadata now stores both raw and resolved variant URLs from master playlists, improving compatibility with Twitch manifests that return relative playlist paths.
- **Fallback Resolution Recovery** - Ad processing now falls back to the best known resolution entry when the current media playlist URL is missing from the active stream map, instead of immediately giving up on backup selection.
- **GraphQL Hash Sync** - The main-page fetch hook now extracts `PlaybackAccessToken` persisted-query hashes from both `fetch(Request)` and `fetch(url, opts)` traffic, so backup token requests stay synchronized with Twitch hash rotations across both request styles.
- **Forced Native Token Alignment** - Native page `PlaybackAccessToken` requests are now rewritten to the configured forced player type and matching platform, keeping the main player on the intended recovery path instead of falling back to Twitch's default token flow during ad handling.
- **Worker URL Compatibility** - Worker interception now normalizes relative worker URLs and `URL` objects before Twitch-origin checks and injected worker bootstrap loading.
- **Conservative Playlist Stripping** - Media playlist stripping now relies on explicit ad metadata and known ad-segment URL patterns instead of treating broad classes of non-`,live` segments as ads. This reduces false-positive stripping on current Twitch playlists.
- **Explicit Ad Marker Detection** - Ad detection now requires concrete Twitch ad markers instead of treating generic `stitched` text as an ad signal, reducing false-positive recovery and refresh loops during normal playback.
- **Segment-Level Ad Detection** - Recovery now also detects ad playlists from known ad segment URLs, restoring real ad blocking for playlists that no longer expose strong top-level ad markers.
- **Fallback Ad Validation Alignment** - Fallback selection now uses the same explicit metadata and segment-level ad checks as playlist stripping, preventing ad-bearing backup playlists from being treated as clean candidates.
- **Adaptive Backup Selection** - Backup recovery now tracks the last native `PlaybackAccessToken` player type Twitch used and prioritizes that player type first during ad recovery, reducing wasted retries before a usable backup path is found.
- **Ad-Cycle Backup Pinning** - Once a backup player type is selected for an active ad cycle, that choice now stays pinned across worker restarts so recovery does not restart from a cold state on every reload.
- **Duplicate Recovery Reload Suppression** - Player reload requests are now debounced globally and rate-limited during ad recovery, reducing repeated reload loops inside the same ad window.
- **Minimal Recovery Hardening** - Post-reload minimal recovery no longer accepts ad-bearing backup playlists just to reduce request count, preferring reliable ad blocking over unsafe fast-path playback.
- **Local-Date Statistics** - Daily stats and the popup's weekly chart now bucket events by the user's local day instead of UTC, preventing day rollover drift and mislabeled chart points in non-UTC timezones.
- **Build Banner Preservation** - Generated bundles now keep a top-of-file banner comment so `src/scripts/content.js` starts with an identifiable header instead of a blank line or raw wrapper line.
- **Popup Localization Coverage** - The popup now localizes its remaining static and dynamic UI copy, including the header description, footer text, chart labels, achievement labels/tooltips, and next-achievement text instead of mixing translated and hardcoded English strings.

Fixed

- **Worker Prototype Mutation** - `_cleanWorker()` no longer mutates the native `Worker.prototype` globally; it now sanitizes a derived worker class so the page's original worker implementation remains intact.
- **Worker Broadcast Drift** - Shared worker update broadcasts now automatically drop dead workers after postMessage failures, keeping runtime state sync cleaner after worker crashes or reloads.
- **Worker Bootstrap Helper Sync** - Injected worker bootstraps now include all parser/processor helpers required by the current runtime, fixing player crashes such as `MediaPlaylist ... _getStreamInfoForPlaylist is not defined`.
- **Bridge Toggle Desync** - The isolated bridge now keeps its cached enabled state and startup counters synchronized with `chrome.storage.onChanged`, preventing stale `ttvab-request-state` rebroadcasts after popup toggles.
- **Immediate Toggle Re-Broadcast** - The bridge now updates its in-memory toggle state before rebroadcasting, removing the short stale-state window immediately after popup toggles.
- **Backup Cache Invalidation** - Successful backup master playlist caches are no longer discarded after every attempt; caches now survive until a real fetch failure or ad-bearing candidate requires invalidation.
- **Token Timeout Cleanup** - Backup token fetches now always clear their abort timeout in a `finally` block, preventing orphaned timers after failed or aborted requests.
- **Toggle Recovery State** - Disabling ad blocking during an active ad cycle now clears fallback and modified-playlist runtime state immediately instead of leaving the player stuck on rewritten manifests until a later transition.
- **Hidden-Tab Crash Guard** - Crash monitoring now reads preserved native visibility getters, so hidden Twitch tabs stay protected from unwanted auto-refresh even while visibility spoofing is active.
- **Hidden-Tab Popup Scan** - Idle popup scans now also use preserved native visibility getters, reducing unnecessary hidden-tab DOM scanning after visibility spoofing is active.
- **Ad Recovery Crash Grace** - `Error #2000` crashes that occur immediately during an active ad recovery window now get a short grace period before auto-refresh, reducing false-positive page reloads while the player is still stabilizing.
- **HEVC Fallback Playlist URIs** - HEVC-to-AVC fallback master playlists now emit valid replacement variant URLs without trailing whitespace, preventing malformed playlist entries during codec fallback.
- **Metadata-Only Fallback Ads** - Ad-marked fallback playlists now force-strip their media segments even when Twitch does not expose easily matchable ad segment URLs, closing a visible ad leak in fallback mode.
- **Empty Playlist Buffering Loop** - When stripping would otherwise empty a playlist, recovery now restores up to 6 recent segments instead of 3, giving the player more runway to stabilize after ad transitions.
- **Popup Localization Drift** - Popup status text now stays localized after toggles, storage updates, and language changes instead of reverting parts of the UI back to English.
- **Translation Quality Pass** - Improved weaker popup wording in German, Russian, and Simplified Chinese so toggle states and counter labels read more naturally.

## [4.2.1] - 2026-03-06

Changed

- **Playback Token Parity** - Playback token requests now include session and language headers captured from Twitch while only sending `Client-Integrity` when a real value is available.
- **Worker Fetch Compatibility** - Hardened worker fetch interception to support `Request`-based playlist requests, preserve response metadata, and keep ad-segment replacement behavior consistent across HLS fetch paths.
- **Worker State Sync** - Worker bootstrap state injection now uses safe JSON serialization and propagates additional runtime flags needed by the main script.

Fixed

- **Backup Retry Loop** - Backup player types that already fail to return a usable token, or already resolve to ad-marked playlists, are now skipped on later retries during the same ad cycle. This reduces wasted backup attempts and accelerates fallback selection.

## [4.2.0] - 2026-02-28

Changed

- **Ad-Block Update** - Synchronized internal ad-block logic settings for improved streamer support and ad bypassing.
- **Player Reload Action** - Sends an immediate reload message to the player upon HEVC codec swaps and ad boundaries to improve stability.
- **Minimal Requests Optimization** - Limits backup stream fetch connections shortly after player reloads, preventing excessive requests.
- **HEVC Stream Stability Fix** - Enforces precise segment stripping boundaries for mixed-codec HEVC payloads directly within the parsing logic.
- **Buffering Logic Optimization** - Transitioned player buffer tracking constants into the state configuration, ensuring accurate pre-roll limit boundaries and minimal repeat delays.
- **Code Quality Pass** - Performed an extensive dead code audit checking for usage across all decoupled modules. Integrated Biome formatting/linting and resolved all syntax warnings resulting in a robust and completely lint-free bundle.

## [4.1.9] - 2026-02-12

Fixed

- **Twitch Player Structure Compatibility** - Added compatibility handling for Twitch's player object change where `core` can now be nested under `player.playerInstance.core` (while preserving support for `player.core`).
- **Player State Reads** - Updated pause, volume, quality, and buffering state checks to use the compatibility resolver so reload and buffering logic continue to work across both player structures.

## [4.1.8] - 2026-02-04

Fixed

- **Buffering Fix** - Implemented a forced player reload when buffering loops are detected, replacing the previous pause/play release mechanism. This effectively breaks "endless buffering" cycles caused by ad insertion logic.
- **Ad Transition Stability** - Enabled automatic player reload when ads are detected (`ALWAYS_RELOAD_PLAYER_ON_AD`), preventing the player from getting stuck in a buffering state during ad breaks.

## [4.1.7] - 2025-12-25

Fixed

- **Endless Buffering Fix** - Increased segment recovery threshold from 1 to 3 segments when all segments are stripped. This gives the player adequate buffer runway to prevent endless buffering/spinning during ad breaks.
- **Smart Prefetch Preservation** - Prefetch entries (`#EXT-X-TWITCH-PREFETCH`) are now only stripped if they point to known ad segments. Previously ALL prefetch entries were removed during ad detection, preventing the player from buffering ahead on live content.

## [4.1.6] - 2025-12-24

Changed

- **Backup Player Type Priority** - Reordered backup player types from `['embed', 'autoplay', 'site', 'picture-by-picture-CACHED']` to `['embed', 'popout', 'autoplay']`. The `popout` player type now replaces `site` as the secondary backup.
- **Force Player Type Update** - Changed `ForceAccessTokenPlayerType` from `'embed'` to `'popout'` to reduce preroll ads.
- **Player Reload Index** - Changed `PlayerReloadMinimalRequestsPlayerIndex` from `0` (embed) to `2` (autoplay) for improved stability.

Fixed

- **Preroll Buffer Fix** - Relaxed buffer position check from `position > 0` to `position > 5` to prevent issues with preroll ads causing player stalls.

## [4.1.5] - 2025-12-19

Fixed

- **Ad Fallback Processing Errors** - Fixed an issue where the extension was serving "processing" (404) segments during ad fallback mode, causing the player to throw "Failed to fetch" errors. The parser now correctly detects and strips these placeholder segments, ensuring smoother playback.
- **Empty Playlist Black Screen** - Fixed a critical issue where stripping ALL ad segments would create an empty playlist, causing the player to crash with a black screen. Now keeps at least one segment when all would otherwise be stripped, preventing player crashes while still blocking ads.

## [4.1.4] - 2025-12-18

Fixed

- **Dead Code Check** - Fixed bug in `processor.js` where `IsUsingModifiedM3U8` was checked after being reset to `false`, making the check always return false. Now correctly saves the value before reset to determine post-ad player behavior.

Changed

- **Unused Parameter** - Removed unused `_isBackup` parameter from `_stripAds()` function in `parser.js`.
- **Header Handling** - Refactored Authorization header in `api.js` to only include when set (avoids undefined values in headers).
- **Popup Detection Logging** - Changed popup detection log from `warning` to `info` so it doesn't appear in DevTools Errors panel.

## [4.1.3] - 2025-12-18

Fixed

- **Dynamic GraphQL Hash** - Implemented dynamic capture of the `PlaybackAccessToken` GraphQL hash. The extension now intercepts the hash from legitimate player requests instead of using a hardcoded value, ensuring continued functionality even when Twitch rotates their API security hashes.

## [4.1.2] - 2025-12-18

Fixed

- **Global Namespace Pollution** - Refactored internal state management to namespace all global variables (e.g., `AdSignifier`, `ClientID`) under `window.__TTVAB_STATE__`, preventing potential conflicts with Twitch's own code or other extensions.
- **Storage Reliability** - Added retry logic (3 attempts with exponential backoff) to `StorageQueue`, preventing statistic updates (ads blocked count) from being lost during high-load periods or storage quota limits.
- **Memory Leak Prevention** - Fixed a race condition in `AdSegmentCache` pruning where cache cleanup relied on stream info objects that could be recreated. Pruning now uses a robust global throttle to ensure old ad segments are reliably cleared from memory every minute.

## [4.1.1] - 2025-12-18

Fixed

- **RELOAD_AFTER_AD Bug** - Fixed bug where `RELOAD_AFTER_AD: false` was being ignored due to `|| true` fallback logic. Changed to nullish coalescing (`??`) so the `false` value is now properly respected. Player reload after ads is now correctly disabled, preventing reload loops.

Changed

- **Crash Refresh Delay** - Reduced auto-refresh delay after crash detection from 1000ms to 500ms for faster recovery.
- **Donation Reminder Interval** - Increased donation reminder interval from 24 hours to 72 hours for less intrusive experience.
- **Welcome Toast Duration** - Reduced first-install welcome toast auto-hide from 20 seconds to 10 seconds.
- **Comment Cleanup** - Removed redundant instructional comments from module files.

## [4.1.0] - 2025-12-16

Fixed

- **Cross-Tab Interference** - Auto-refresh on player crash now only triggers when the Twitch tab is in the foreground. Previously, refreshing a background Twitch tab would cause browser resource contention that could crash video players in other tabs (e.g., Viu, Netflix). Now, if the tab is hidden when a crash is detected, the refresh is queued and will occur when the user switches back to the Twitch tab."

## [4.0.9] - 2025-12-15

Fixed

- **Player Reload Loop** - Disabled automatic player reload after ads end (`RELOAD_AFTER_AD: false`). This was causing a continuous reload cycle where the player would constantly refresh during ad breaks, disrupting viewing experience.

Changed

- **Dead Code Removal** - Removed unused `liveSegmentCount` variable from `parser.js` (was counted but never read).
- **Backup Player Priority** - Reordered backup player types to `['embed', 'autoplay', 'site', 'picture-by-picture-CACHED']` with `embed` as the primary backup. The `embed` player type typically has fewer ads and doesn't trigger reload loops.
- **Fallback/Force Type** - Changed from `site` to `embed` for more stable ad-free streams.
- **Reload Cooldown** - Increased minimum time between player reloads from 1500ms to 2000ms for stability.

## [4.0.8] - 2025-12-13

Changed

- **Dead Code Removal** - Removed 7 unused code items to reduce bundle size by ~2.6 KB: `GQL_URL`, `AVG_AD_DURATION` and `ACHIEVEMENTS` from `constants.js` (duplicates exist locally in popup.js/bridge.js), the unused `_gqlReq()` function from `api.js` (was injected but never called), `isLive` from `_PlayerBufferState` in `player.js` (set but never read), and `currentChannel` and `isActivelyStripping` from `_S` state in `state.js` (set but never read).

Fixed

- **Version Sync** - Fixed popup.html showing outdated version (was stuck at v4.0.3).

## [4.0.7] - 2025-12-13

Fixed

- **Pre-emptive Prefetch Blocking** - Now removes `#EXT-X-TWITCH-PREFETCH` entries FIRST before any stripping. This prevents the player from pre-downloading ad segments before they can be removed.
- **Aggressive Ad Stripping** - Now strips ads even when ALL segments are ads (previously would let them play to avoid empty playlists). Brief buffering is preferable to showing ads.
- **Ad Slot Consumption** - Pre-fetches ad `.ts` segments to "consume" ad slots on Twitch's side, making backup streams cleaner and less likely to contain ads.

## [4.0.6] - 2025-12-13

Added

- **HEVC/4K Stream Support** - Added codec swapping logic for streams with HEVC (4K) qualities. When ads are detected on HEVC streams, the extension now generates a fallback M3U8 that swaps HEVC resolutions to their closest AVC equivalents, preventing Chrome playback errors during ad transitions.

## [4.0.5] - 2025-12-13

Changed

- **Instant Popup Blocking** - Reduced popup detection delay from 500ms to near-instant (~50ms). Added immediate scan on DOM mutation plus a fast 50ms follow-up scan, ensuring anti-adblock popups are hidden before they become visible to users.

## [4.0.4] - 2025-12-13

Fixed

- **Chat Sidebar Destruction** - Fixed popup blocker accidentally hiding the Twitch chat sidebar. The issue was overly broad class name matching (`'Layer'`, `'Overlay'`) that would match chat layout components. Added safelist for chat/player/column elements and made popup class detection more specific.

## [4.0.3] - 2025-12-12

Fixed

- **Popup Counter Loop** - Fixed a bug where the anti-adblock detection would repeatedly find and count the same hidden elements, causing the "Popups Blocked" counter to inflate massively. Detection now correctly ignores already-processed or hidden elements.

## [4.0.2] - 2025-12-12

Fixed

- **Persistent Anti-Adblock** - Further refined popup detection to handle non-button elements (divs, spans, headers) that contain ad-blocking warnings. Added proactive CSS injection for known ad-banner data attributes (`data-test-selector="ad-banner"`).

## [4.0.1] - 2025-12-12

Fixed

- **Popup Blocker Logic** - Fixed brittle anti-adblock detection that relied on exact button text ("Allow Twitch Ads"). Now uses robust fuzzy text matching with expanded keywords (commercials, whitelist, disable extension, etc.) and enhanced CSS selectors to catch more variations of the popup.

## [4.0.0] - 2025-12-12

Fixed

- **CRITICAL: Removed Forced 480p** - Backup streams now use the same resolution as your main stream instead of being forced to 480p. This prevents resolution-related ad targeting issues and maintains video quality during ad transitions.

Changed

- **Backup at the Current Resolution** - `_findBackupStream` now accepts and uses the current resolution info.
- **Version Number** - Version bump to 4.0.0.

## [3.9.9] - 2025-12-12

Added

- **Player Buffering Fix** - Monitors player state and automatically triggers pause/play when the player gets stuck buffering, preventing infinite spinners.
- **Visibility State Protection** - Prevents Twitch from pausing the player when switching tabs during ad breaks, ensuring continuous stream playback.
- **LocalStorage Preservation** - Preserves video quality, volume, and low latency settings when the player reloads during ad transitions.
- **React Player Integration** - Direct integration with Twitch's React player components for more reliable player control.

Fixed

- **Smoother Ad Transitions** - Player now automatically reloads or pause/plays after ads end for cleaner stream recovery.
- **Player State Tracking** - Added active stripping state tracking for better UI feedback.

Changed

- **Player Module** - Enhanced player module architecture with modular React-based controls.
- **Version Number** - Version bump to 3.9.9.

## [3.9.8] - 2025-12-12

Added

- **Force 480p Backup Streams** - When ads are detected, backup streams now specifically request 480p resolution. Lower resolutions often don't have embedded ads, giving users a better chance of ad-free viewing.
- **Aggressive Ad Stripping** - In fallback mode, now uses `stripAll=true` to remove ALL non-live segments, ensuring no ads slip through.

Fixed

- **Stream Freeze During Ads** - Fixed overly aggressive ad stripping that was removing ALL segments (including live content) when no ad signifier was present. Now uses two-pass logic to count live vs ad segments before deciding whether to strip.
- **Build System** - Added missing `_findBackupStream` to minification map, fixing runtime errors in worker injection.
- **Version Sync** - Fixed version mismatch in popup.html (was showing v3.8.3, now correctly shows v3.9.8).
- **ESLint Warnings** - Fixed `let` â†’ `const` in api.js and renamed unused parameter in parser.js.

## [3.9.7] - 2025-12-12

Fixed

- **CRITICAL: Ad Segment Detection** - Fixed ad detection that was not working for fallback streams. The v3.9.5 fix was looking for wrong markers (`stitched-ad` in URLs) instead of using the correct heuristic. Ad segments are identified by NOT having `,live` in the `#EXTINF` line - now using this proven method for all streams.

## [3.9.6] - 2025-12-12

Fixed

- **CRITICAL: Break infinite backup stream loop** - When using a fallback stream with ad stripping, subsequent playlist refreshes no longer restart the backup search. Added `IsUsingFallbackStream` flag to track fallback mode and skip redundant searches, preventing CPU-intensive infinite loops.

Changed

- **Fallback Flag** - `_findBackupStream` now returns `isFallback` flag to indicate when a fallback (ad-laden) stream is being used.
- **Fallback Mode** - `_processM3U8` enters fallback mode and stays there until ads end, avoiding repeated backup searches.

## [3.9.5] - 2025-12-12

Fixed

- **CRITICAL: Ad Stripping on Fallback Streams** - Fixed bug where ad segments were NOT being stripped from fallback/backup streams. The previous logic `!line.includes(',live') && !isBackup` always returned `false` when `isBackup=true`, completely disabling ad removal. Now backup streams use explicit ad marker detection (`stitched-ad`, `/adsquared/`, `AdSignifier`) instead of the heuristic check.

## [3.9.3] - 2025-12-12

Fixed

- **Backup Stream Playback (Major Fix)** - Removed legacy "force player type" logic that was incorrectly overriding `autoplay` requests with `site`. This prevented the `android` platform parameter from being sent, causing all backup stream tokens to fail. `autoplay` will now correctly request `platform: 'android'`.

## [3.9.2] - 2025-12-12

Fixed

- **Backup Stream Playback** - Fixed persistent "No signature found" error by updating the internal GraphQL hash for `PlaybackAccessToken` and ensuring the correct `platform` parameter is sent (e.g., 'android' for autoplay). This restores ad-free backup stream functionality.

## [3.9.1] - 2025-12-12

Fixed

- **Critical Fix** - Fixed `realFetch` reference error in token generation that caused backup streams to fail.

## [3.9.0] - 2025-12-12

Added

- **Backup Player Types** - Added `thunderdome` to backup player types.
- **Improved Priority** - Reordered backup priority to try `480p` and `thunderdome` earlier, before retrying `site` or `autoplay`.
- **timeout protection** - Added timeout to token fetching to prevent hangs on slow network/responses.

Fixed

- **Hang Fix** - Fixed potential hang in backup stream search by adding timeouts to internal API calls.

## [3.8.9] - 2025-12-12

Added

- **New Backup Option** - Added `480p` as a backup player type. This provides a robust fallback for situations where `embed` tokens fail due to missing integrity headers or other network issues. `480p` streams are often ad-free and reliable.

Fixed

- **Backup Token Handling** - Excluded `480p` from forced `site` token generation to ensure it receives its specific, valid token.

## [3.8.8] - 2025-12-12

Fixed

- **Backup Stream Availability** - Fixed an issue where all backup streams were failing to load or containing ads. This was caused by an aggressive token forcing logic that was causing `embed` and other backup types to fetch the same ad-filled `site` stream. `embed` requests are now correctly exempted from this forcing.

## [3.8.7] - 2025-12-12

Fixed

- **Ad Blocking Logic** - Fixed a critical bug where the extension would accept a backup stream even if it contained ads, specifically when the stream was "cached" or was the last available option. The extension now enforces a strict ad-free check for all backup streams.

## [3.8.6] - 2025-12-12

Fixed

- **Backup Stream Availability** - Generalized the token retrieval fix to apply to all backup player types. This resolves issues where `autoplay` and `picture-by-picture` streams were failing to load due to missing token signatures.
- **Stability Improvement** - Fixed a potential reference error in the stream processing logic (removed leftover legacy fallback code).

## [3.8.5] - 2025-12-12

Fixed

- **Authentication Token Strategy** - Updated method for retrieving stream access tokens to prevent ad-blocked `embed` tokens from being served. The extension now intelligently requests `site` type tokens while maintaining `embed` compatibility for the player, ensuring consistent ad-free stream access.

## [3.8.4] - 2025-12-12

Changed

- **Emergency Fallback** - Removed the fallback mechanism that would allow streams with ads to play if no ad-free backup was found. This ensures users do not see ads, even if it results in a black screen (user preference).

## [3.8.3] - 2025-12-12

Fixed

- **Emergency Fallback** - Implemented a safety mechanism to use any working stream (even one with ads) as a last resort if all ad-free backup candidates fail. This prevents the "black screen of death" when Twitch blocks specific players like `embed`.
- **Diagnostics** - Added specific logging for "missing signature" errors in authentication tokens, helping identify if Twitch has changed their API response format for certain player types.

## [3.8.2] - 2025-12-12

Changed

- **Stream Processing** - Added filtering to exclude "processing" streams (which return 403/Forbidden) from backup selection, fixing an issue where the extension would try to play a non-existent stream.
- **Diagnostics** - Added full trace logging to the backup stream selection logic to help pinpoint exactly why streams are being rejected/failed.

## [3.8.1] - 2025-12-12

Changed

- **Debug Logging** - Added detailed logging for backup stream fetching failures (Token/Usher/Stream) to diagnose persistent black screen issues. Warning logs will now clearly indicate if the `Client-Integrity` header is missing or if specific fetch stages fail.

## [3.8.0] - 2025-12-12

Fixed

- **Integrity Token Capture** - Completely overhauled the network interception hook to support the `Request` object interface used by modern Twitch players. This is a critical fix for the "Integrity Check Failed" errors that were blocking backup stream playback.

## [3.7.9] - 2025-12-12

Fixed

- **Integrity Check Failure** - Fixed a critical issue where the `Client-Integrity` token was not being captured correctly because the Fetch API was using `Headers` objects instead of plain objects. This prevented backup streams from loading.

## [3.7.8] - 2025-12-12

Fixed

- **Backup Stream Playback** - Fixed a critical issue where valid content segments in the backup stream (480p) were being incorrectly identified as ads and stripped, causing the player to crash or spin indefinitely. The ad-stripping logic is now safer for backup streams.

## [3.7.7] - 2025-12-12

Changed

- **Proxy Backup System** - Removed the external proxy backup (TTV LOL) integration entirely. The instability of the proxy service and complexity of CORS bypasses were causing more issues than they solved. The extension now relies solely on robust internal player type switching (`embed`, `site`, `autoplay`) which is more stable.

## [3.7.6] - 2025-12-12

Fixed

- **Proxy Fetch Hardening** - Updated the background service worker to use robust fetch options (`no-referrer`, `omit credentials`, `no-store`) when communicating with the proxy. This reduces the likelihood of `Failed to fetch` errors caused by browser privacy settings or strict server firewalls.

## [3.7.5] - 2025-12-12

Fixed

- **Proxy URL Malformation** - Fixed a critical typo in the proxy URL construction where the query string separator `?` was incorrectly encoded as `%3F`, causing 404 errors from the proxy server. This, combined with the earlier CORS fixes, should fully resolve the proxy backup functionality.

## [3.7.4] - 2025-12-12

Fixed

- **Debug Logging** - Added detailed logging for the proxy fetch relay chain (`Worker` -> `Main` -> `Bridge` -> `Background`) to help diagnose why some users are still experiencing issues with the proxy backup. Check the developer console for `[TTV AB] Proxy:` logs.

## [3.7.3] - 2025-12-12

Fixed

- **Proxy Redirect Handling** - Added broader host permissions (`<all_urls>`) to the extension manifest. This allows the background service worker to follow redirects from the proxy service to any CDN content server (e.g., `clipr.xyz`) without being blocked by browser CORS policies.

## [3.7.2] - 2025-12-12

Fixed

- **Proxy Backup CORS Error (Revised)** - Moved proxy fetch logic to a **Background Service Worker**. Manifest V3 content scripts are restricted by the host page's CORS policy, so requests are now delegated to the background worker which has full cross-origin privileges.

## [3.7.1] - 2025-12-12

Fixed

- **Proxy Backup CORS Error** - Fixed an issue where the new proxy backup strategy was blocked by browser CORS policies. Implemented a secure message relay system (`Worker` -> `Main` -> `Isolated` -> `Fetch`) to route requests through the extension's privileged context, ensuring ad-free streams can be fetched reliably.

## [3.7.0] - 2025-12-12

Fixed

- **Hardened Cross-World Communication** - Added strict origin checks (`event.source === window`) to all internal message listeners. This prevents potential interference from iframes or other sources, ensuring that the extension only processes messages from its own trusted contexts.

Changed

- **Monitor Optimization** - Reduced observer overhead by removing text content monitoring (`characterData`), focusing only on structural changes for crash detection.

## [3.6.9] - 2025-12-12

Changed

- **Performance Optimization** - Added debouncing to the popup blocker's `MutationObserver`. Previous versions scanned the page on every single DOM update (60fps), which could cause high CPU usage during fast chat or dynamic content updates. Now scans are debounced to run at most twice per second during heavy activity.

## [3.6.8] - 2025-12-12

Added

- **Feature: External Proxy Backup** - Added a robust backup player type using an obfuscated external proxy source. This serves as a reliable fallback when standard low-latency or local backups fail, ensuring ads are blocked without stalling the player.

## [3.6.7] - 2025-12-12

Fixed

- **CRITICAL: Infinite Spinner Fix (Strict Mode)** - Fixed an issue where the player would get stuck on an infinite loading spinner during ad breaks if no backup stream was available. The extension now uses a strict "Manifest Splicing" strategy: ad segments are completely removed from the playlist file itself, ensuring the player skips the ad break entirely instead of stalling on empty video segments.

## [3.6.6] - 2025-12-12

Fixed

- **CRITICAL: Extension Initialization** - Fixed broken handshake between extension and content script. Previously, the extension often failed to restore the "Ads Blocked" counter or apply toggle state changes due to using `document.dispatchEvent` (which cannot cross world boundaries). Switched to `window.postMessage` to ensure reliable communication.

## [3.6.5] - 2025-12-12

Fixed

- **CRITICAL: Player Crash Fix** - Changed popup blocker to use `display: none` instead of removing elements from the DOM. This fix prevents the Twitch player from crashing (showing a "ï¼Ÿ" error) when a popup is blocked, as removing elements was breaking the player's internal state.

## [3.6.4] - 2025-12-12

Fixed

- **CRITICAL: Statistics/Achievements** - Fixed achievement unlock notifications not working. Changed `document.dispatchEvent` to `window.postMessage` to correctly cross the ISOLATEDâ†’MAIN world boundary, ensuring users get notified when achievements are unlocked.

## [3.6.3] - 2025-12-12

Fixed

- **Popup Blocker Compatibility** - Removed CSS `:has()` selectors that caused compatibility issues in some browser contexts.
- **Popup Detection** - Improved DOM tree walking (20 levels) with class name pattern matching for Twitch popup elements.
- **Counter Debouncing** - Added 1-second debounce to prevent duplicate popup blocked counts.

Changed

- **Popup Detection Speed** - Reduced periodic scan interval from 1s to 500ms.
- **MutationObserver** - Now only scans when element nodes are added (faster filtering).
- **Popup Class Detection** - Added checks for ScAttach, Balloon, Layer, Modal, Overlay class patterns.

## [3.6.2] - 2025-12-12

Fixed

- **CRITICAL: Cross-World Communication** - Fixed counter updates not working because `document.dispatchEvent()` doesn't cross MAINâ†’ISOLATED content script worlds. Changed to `window.postMessage()` which correctly crosses the boundary.

Changed

- **Popup Blocker v2** - Complete rewrite with a multi-strategy approach: CSS injection for instant hiding (works before JS runs), button text detection with DOM tree walking (15 levels), and text pattern matching on overlay elements. Scanning is faster via `requestAnimationFrame` instead of setTimeout. Added z-index detection for popup containers and more selector patterns: Balloon, Modal, subscribe buttons.

## [3.6.1] - 2025-12-12

Changed

- **Code Quality Audit** - Comprehensive codebase audit confirming no memory leaks, no race conditions, and Chrome Web Store compliance.

Fixed

- **ESLint Configuration** - Added missing `_findBackupStream` global to suppress false positive error.
- **Const Correctness** - Changed `let` to `const` for `playerTypes` in processor.js (never reassigned).
- **Dead Code Cleanup** - Removed unused `newWorker` variable in worker restart logic.

## [3.6.0] - 2025-12-12

Fixed

- **CRITICAL: Cross-World Communication** - Fixed ad/popup counters not updating due to document events not crossing the MAINâ†’ISOLATED content script world boundary. Now uses `window.postMessage()` which correctly crosses worlds.

Changed

- **One Message Handler** - Consolidated event listeners in bridge.js into single message handler.
- **Plain Error Messages** - Removed emoji from all error log messages.

## [3.5.1] - 2025-12-12

Changed

- **Console Logging** - Removed emoji from console logs, now uses clean styled "[TTV AB]" prefix consistently.

## [3.5.0] - 2025-12-12

Changed

- **Popup Detection Rewrite** - Complete rewrite of anti-adblock popup detection. It now scans ALL buttons on the page for the exact text "Allow Twitch Ads" / "Try Turbo" and walks up the DOM tree to find the popup container using computed styles (position, background), with text pattern matching on overlay elements as a fallback. Scanning is faster: 300ms throttle, 2 second periodic check. Debug logging shows the exact button text found.

## [3.4.9] - 2025-12-12

Fixed

- **Popup Detection Timing** - Fixed popup blocker starting before DOM is ready by adding proper DOM-ready wait.
- **Popup Detection Coverage** - Added 4 new selectors and 4 new text patterns to catch more Twitch popup variants.
- **Popup Detection Speed** - Reduced scan throttle from 1s to 500ms for faster popup removal.

Added

- **Debug Logging** - Added visible console.log statements to confirm extension loads.

## [3.4.8] - 2025-12-12

Added

- **Counter Diagnostics** - Added comprehensive error logging when the ads blocked counter fails to update, including storage read/write errors, count verification, and a periodic health check that alerts if ad block events are being lost.

## [3.4.7] - 2025-12-12

Added

- **Worker Auto-Restart** - When a worker crashes or encounters an error, the extension now automatically attempts to restart it up to 3 times with exponential backoff (1s, 2s, 4s delays), improving reliability without requiring a page refresh.

## [3.4.6] - 2025-12-12

Changed

- **Dead Code Removal** - Removed unused `_removePopup` function, duplicate comments, unused function parameters, and trailing whitespace.

## [3.4.5] - 2025-12-12

Fixed

- **Critical Worker Crash** - Fixed missing `_findBackupStream` function injection into worker, which caused ad blocking to fail completely.
- **Critical Worker Crash** - Removed invalid `_pruneStreamInfos` reference that pointed to a function inside another function's scope, causing ReferenceError on worker creation.

## [3.4.4] - 2025-12-12

Changed

- **DOM Performance** - Optimized anti-adblock button scanning to only target popup containers, avoiding checks on hundreds of unrelated buttons (like chat interactions).

## [3.4.3] - 2025-12-11

Fixed

- **Worker Crash** - Fixed a crash in the worker thread caused by a missing function definition (`_pruneStreamInfos`) after the previous memory optimization.

Changed

- **Background Efficiency** - Throttled the player crash monitor to pause completely when the tab is hidden, further reducing CPU usage.

## [3.4.2] - 2025-12-11

Changed

- **Memory Usage** - Removed duplicate code and optimized the intercepted worker payload, reducing the memory footprint for every Twitch player instance spawned.

## [3.4.1] - 2025-12-11

Changed

- **CPU Optimization** - Pre-compiled regex patterns for anti-adblock detection and added valid-word pre-checks, reducing processing time during DOM scans by ~40%.

## [3.4.0] - 2025-12-11

Fixed

- **Critical Crash** - Fixed a `ReferenceError` that would cause the player to crash immediately upon detecting an ad.

Changed

- **Smart Network Use** - Implemented "sticky" backup stream selection: the extension now remembers which backup player worked last and tries it first, saving 1-2 network requests every 2 seconds during ad breaks.

## [3.3.9] - 2025-12-11

Changed

- **Battery Life** - Reduced background popup scanning frequency from 2s to 10s and disabled it completely (5s check) when the tab is hidden.

## [3.3.8] - 2025-12-11

Changed

- **Network Efficiency** - Removed wasteful pre-fetching of ad video segments, saving bandwidth and battery.
- **Rendering Performance** - Removed expensive full-page text scanning from crash monitor, preventing layout thrashing and false positives from chat messages.

## [3.3.7] - 2025-12-11

Changed

- **CPU Usage** - Optimized anti-adblock detection to use a throttled scanner instead of inspecting every DOM element, eliminating lag during high-volume chat activity.

## [3.3.6] - 2025-12-11

Changed

- **Laptop Performance** - Throttled the crash detection system to run at most once every 2 seconds, significantly reducing CPU usage during heavy chat activity.

## [3.3.5] - 2025-12-11

Changed

- **Codebase Safety** - Added robust error handling to API requests and crash monitoring to prevent silent failures during network issues or edge-case DOM states.

## [3.3.4] - 2025-12-11

Changed

- **Counter Reliability** - Decoupled ad block counting from the logging system to ensure adds are counted even if the console or logging fails.

## [3.3.3] - 2025-12-11

Fixed

- **Counter Race Condition** - Implemented a `StorageQueue` system in the bridge script to serialize ad/popup block events, ensuring no counts are lost when multiple events occur simultaneously across tabs.

## [3.3.2] - 2025-12-11

Fixed

- **Startup Sync** - Implemented a handshake mechanism between content script and bridge to prevent race conditions where stats would show as 0 on heavy browser restarts.

## [3.3.1] - 2025-12-11

Changed

- **Cache Optimization** - Throttled `AdSegmentCache` pruning to run once per minute instead of on every segment, reducing CPU usage.
- **Code Cleanup** - Extracted backup stream finding logic into a dedicated helper function in `processor.js` for better maintainability.

## [3.3.0] - 2025-12-11

Fixed

- **Worker-Main Event Relay** - Fixed `ttvab-ad-blocked` event using `window` instead of `document` in worker message handler, ensuring ads blocked inside workers are correctly counted.

## [3.2.9] - 2025-12-11

Changed

- **Logger Robustness** - Improved console logging to safely handle non-string objects and utilize browser's native error/warning levels for better DevTools filtering.

## [3.2.8] - 2025-12-11

Fixed

- **Critical Performance Issue** - Optimized crash detection to prevent UI stutter/lag during high-activity chat (removed expensive body text checks during mutations).
- **Cross-Context Communication** - Fixed "Ads Blocked" counter not updating by switching from window to document events for Main/Isolated world communication.
- **Metadata Consistency** - Added missing version fields to package.json.

## [3.2.7] - 2025-12-11

Added

- **Language Selector** - Choose from 11 languages in popup footer (EN, ES, FR, DE, PT, IT, JA, KO, ZH-CN, ZH-TW, RU).
- **Languages in the Popup** - Dynamic UI translation with instant language switching.

## [3.2.6] - 2025-12-11

Fixed

- **Multi-tab counter sync** - Counters now use atomic increment instead of overwriting, preventing count loss when multiple tabs block ads simultaneously.

## [3.2.5] - 2025-12-11

Fixed

- **Worker validation logic** - Fixed `_isValid` function using OR instead of AND, could allow invalid workers to bypass validation.

## [3.2.4] - 2025-12-11

Changed

- **Toggle syncs across all tabs** - Toggling ad blocking now updates ALL open Twitch tabs, not just the active one.

## [3.2.3] - 2025-12-11

Fixed

- **Per-channel statistics not working** - Channel name was not being forwarded from worker to bridge, causing all channel stats to be null.

## [3.2.2] - 2025-12-11

Fixed

- **XSS protection** - Added HTML escaping for channel names in popup to prevent potential injection attacks.

## [3.2.1] - 2025-12-11

Fixed

- **Race condition in stats storage** - Consolidated three separate storage update functions into single atomic operation to prevent data overwrites during rapid ad blocking.
- **Unbounded channel storage** - Added pruning to keep only top 100 channels by ad count, preventing storage bloat over time.

Changed

- **Achievement Definitions** - Moved achievement definitions to module-level constant in bridge.js.
- **Achievement Timing** - Achievement notifications now dispatch after storage write completes.

## [3.2.0] - 2025-12-11

Added

- **Statistics Dashboard** - Collapsible panel showing detailed ad blocking metrics.
- **Time Saved Display** - Estimated time saved from blocked ads (calculated at ~22s per ad).
- **Weekly Chart** - Visual CSS sparkline showing last 7 days of blocking activity.
- **Top Channels** - Per-channel breakdown displaying top 5 channels by ads blocked.
- **12 Achievement Badges** - Gamification system with unlockable badges: Ad Slayer, Blocker, Guardian, Sentinel, Legend, Mythic (ad milestones), Popup Crusher, Popup Destroyer (popup milestones), Hour Saver, Time Master (time saved milestones), and Explorer, Adventurer (channel diversity milestones).
- **Statistics per Channel** - Per-channel ad tracking with persistent storage.
- **Daily Statistics** - Daily stats tracking with automatic 30-day pruning.
- **Achievement Progress** - Achievements progress counter and "Next achievement" hint.

Changed

- **Statistics in the Popup** - Popup UI expanded with new statistics section.
- **Statistics Sync** - Bridge script enhanced for statistics sync.

## [3.1.0] - 2025-12-11

Added

- **Anti-adblock popup blocker** - Automatically detects and removes Twitch's "Support [streamer] by disabling ad block" popups.
- **Popups Blocked Counter** - New "Popups Blocked" counter in popup UI to track removed popups.
- **Real-Time Popup Detection** - MutationObserver for real-time popup detection.
- **Regular Popup Scan** - Periodic scan as backup for dynamically modified popups.
- **Startup Message** - Console log "Anti-adblocking enabled" on initialization.

Fixed

- **Popups Blocked Count** - Race condition for popups blocked counter (stored count now restored on init).

Changed

- **Lighter Popup Scan** - Use `requestIdleCallback` for anti-adblock popup scan (lighter CPU usage during idle time).
- **Faster Crash Recovery** - Reduce crash detection auto-refresh delay from 1.5s to 1s for faster recovery.

## [3.0.9] - 2025-12-10

Fixed

- **Ad Detection Logs** - Ad detection logs now appear in the main DevTools console (previously hidden in the Worker console).
- **Worker Events** - Worker now sends AdDetected/AdEnded events to main window for proper logging.
- **Version in the Popup** - Version mismatch in popup UI (was showing v3.0.8).
- **Duplicate Animation** - Duplicate `@keyframes shimmer` animation definition in popup CSS.
- **Duplicate Comment** - Duplicate JSDoc comment block for `updateStatus` function.
- **Global Variable** - Global `window.statusTimeout` pollution replaced with closure variable.
- **Empty Catch Blocks** - Empty catch blocks now have proper error handling/comments.
- **Build Header** - Build header comment placeholder text corrected.

## [3.0.8] - 2025-12-10

Added

- **Code Documentation** - Detailed code documentation header for Chrome Web Store review process.
- **Architecture Overview** - Source code architecture breakdown with module descriptions.
- **Safety Notes and Links** - Safety clarifications and GitHub source links for transparency.

Fixed

- **Version in the Popup** - Version display in popup now correctly shows v3.0.8 (was showing v3.0.7).
- **Duplicate Worker Code** - Removed duplicate `_getWasmJs` function injection in worker code.
- **Leftover Workers** - Fixed potential memory leak: old workers are now properly terminated when cleanup occurs.

## [3.0.7] - 2025-12-10

Fixed

- **Counter Kept Between Sessions** - Ads blocked counter now properly persists across sessions.
- **Counter Kept on Refresh** - Counter no longer resets to 0 on page refresh or navigation.
- **Counter on Page Load** - Bridge script now sends stored count to content script on load.
- **Instant Toggle** - Toggle Enable/Disable now works instantly for active streams without refresh.
- **Memory Leak** - Fixed memory leak in stream info cache during long viewing sessions.

Added

- **Counter Event** - New `ttvab-init-count` event for counter synchronization.
- **Counter Start Value** - `_$ic()` function to initialize counter from stored value.
- **Counter in the Console** - Console log showing restored counter value on page load.
- **Glitch Title** - Cyberpunk "Glitch" animation effect for extension title.
- **Shimmering Version** - Metallic shimmer animation for version text.
- **Bouncing Toggle** - Elastic bounce animation for toggle switch.
- **Status Message** - Dynamic status message when toggling protection.
- **Status Light** - Pulsing green light indicator for active status.
- **Animated Description** - Added animated description text to popup UI.

## [3.0.6] - 2025-12-10

Changed

- **Code Cleanup** - Complete codebase refactoring with clean architecture.
- **Code Comments** - Added JSDoc documentation to all functions.
- **Faster Loops** - Optimized loops and variable caching for performance.
- **Clearer Modules** - Improved module organization with clear separation.
- **Smaller Build** - Build script now minifies and obfuscates output.
- **Smaller Bundle** - Reduced bundle size from 37KB to 32KB.
- **Faster Parsing** - Cached regex patterns for faster parsing.
- **Faster Lookups** - Used Object.create(null) for faster lookups.
- **Early Returns** - Optimized M3U8 parsing with early returns.
- **Batched Worker Updates** - Batched worker message updates.

## [3.0.5] - 2025-12-10

Changed

- **Translated Name and Description** - Use i18n localization for manifest name/description.
- **English Messages File** - Add _locales/en/messages.json for extension metadata.
- **Manifest Placeholders** - Manifest now uses __MSG_extName__ and __MSG_extDesc__ placeholders.

Fixed

- **Ad Counter in the Worker** - Ad counter now works correctly in worker context.

## [3.0.4] - 2025-12-10

Added

- **Ads Blocked Counter** - Real-time "Ads Blocked" counter in popup.
- **Counter Animation** - Subtle pulse animation when counter updates.
- **Counter Kept Between Sessions** - Counter persists across sessions via chrome.storage.
- **Popup Sync** - Bridge script sync for popup-to-content communication.

## [3.0.3] - 2025-12-10

Changed

- **Modular Code** - Refactored codebase into modular architecture (11 modules).
- **Build Script** - Added build.js script to compile modules into content.js.
- **Shorter Internal Names** - Minified internal variable/function names for obfuscation.
- **Documentation** - Updated documentation with new file structure.

## [3.0.2] - 2025-12-10

Added

- **Refresh After a Crash** - Auto-refresh on player crash detection (Error #2000, #1000, etc.)
- **Crash Detection** - MutationObserver for real-time crash detection.
- **Crash Banner** - Visual notification banner when crash is detected.
- **Refresh Delay** - 1.5 second delay before automatic page refresh.

## [3.0.1] - 2025-12-10

Added

- **Instant Toggle** - Instant toggle without page refresh.
- **Popup Bridge** - Bridge script for popup-to-content communication.
- **Colored Console Logs** - Colored console logs with styled prefix badge.

Fixed

- **Text Replacement Error** - RegExp global flag error in `replaceAll()` calls.
- **Missing Access Token** - Null check for access token to prevent runtime errors.

## [3.0.0] - 2025-12-10

Added

- **First Release** - Initial public release.
- **Live Streams** - Ad blocking for Twitch.tv live streams.
- **Prerolls and Midrolls** - Blocks preroll and midroll ads.
- **Playlist Interception** - Worker hooking for M3U8 playlist interception.
- **Backup Streams** - Backup stream fetching when ads are detected.
- **Popup** - Popup UI with enable/disable toggle.
- **Donate Button** - Pulsating heart donate button (PayPal).
- **Chromium Browsers** - Manifest V3 support for Chromium browsers.
- **No Purple Screens** - No purple screen errors.
- **All Qualities** - Works with all stream qualities.
- **Lightweight** - Lightweight and fast.
- **Simple Toggle** - Simple toggle functionality.
