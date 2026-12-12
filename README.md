# critterDownloader

a simple media downloader for youtube, tiktok, instagram, soundcloud, and 1800+ other sites.

<div align="center">

<video src="docs/media/cd1.webm" autoplay loop muted playsinline width="720"></video>

</div>

## features

- paste a link from pretty much anywhere: youtube, soundcloud, tiktok, instagram, x/twitter, reddit, twitch, bandcamp, and more
- pick the quality and the file type: mp4 / mkv / webm for video, mp3 / m4a / opus / flac / wav for audio, or video only
- download queue with multiple downloads at once, plus a download history
- themes and animated backgrounds you can mix and match
- updates itself (and yt-dlp) automatically
- no subscriptions, no dumb ads, fully open source

### pick your quality and file type

<video src="docs/media/cd2.webm" autoplay loop muted playsinline width="720"></video>

### download from almost any site

<video src="docs/media/cd3.webm" autoplay loop muted playsinline width="720"></video>

### themes and backgrounds

<video src="docs/media/cd4.webm" autoplay loop muted playsinline width="720"></video>

## installation

download the latest release and run the installer.

https://github.com/gaknippel/critterDownloader/releases

after that the app updates itself: when a new version is out it tells you on launch, and one click installs it and restarts.

## usage

1. paste a link
2. choose video + audio, video only, or audio only, then the quality and file type
3. click download! easy! queue up as many as you want

## built with

- tauri
- react
- yt-dlp
- ffmpeg
- shadcnui
- reactbits

## shipping an update (for me)

`.\ship.ps1 1.3.0 "what changed"` bumps the version, builds the signed installer, and creates release `v1.3.0` with the installer and `latest.json`. installed copies offer it on their next start. commit and push the version bump + `latest.json` afterwards.

needs the signing key and its password file at `%USERPROFILE%\.tauri\critterdownloader.key` + `critterdownloader.key.password` (back both up, without them you can't ship updates to existing installs), `gh` logged in, and `src-tauri\binaries\yt-dlp.exe` + `ffmpeg.exe`.

---
# patch notes!
## v1.3.0 - december 2026
- **`HUGE UPDATE!!!`** brand new look: redesigned home, download, about and settings pages, new fonts, animated background, and new themes (rose + berry!)
- **download queue** with multiple downloads at once (pick how many in settings), each with its own progress bar and a cancel button
- **download history** page with "show in folder" and "open link"
- **paste a link from almost anywhere:** youtube, soundcloud, tiktok, instagram, x/twitter, reddit, twitch, bandcamp and 1800+ more sites
- pick the file type: mp4 / mkv / webm for video, mp3 / m4a / opus / flac / wav for audio, plus a new **video only** mode
- **the app now updates itself:** it tells you on launch when a new version is out, and one click installs it
- yt-dlp now auto-updates every launch (nightly channel by default), and the app sets up deno so youtube downloads keep working
- cookies are now optional, you only get asked if a site wants you signed in
- remembers your window size and position, and the cat honks now. click it.

---

## v1.2.3 - july 26, 2026
- small UI overhaul, + you can now set a download complete notification chime!
it can be a custom one or the default one.

---


## v1.2.2 - july 3, 2026
- soundcloud links are supported now! also refined the link filtering feature.

---


## v1.2.1 - june 28, 2026
- added an option to use cookies from your browser if signed in on youtube to bypass youtube's bot-checking encryptions. still in beta so it might be broken. 

---


## v1.2.0 - june 28, 2026
- quick fix to patch 1.1.9. added a file destination history for quick access, + ui fixes

---


## v1.1.9 - june 27, 2026
- **`MAJOR UPDATE!!!`** app now checks for updates via latest.json in relases, user can now select quality of chosen video and/or audio, user can now also change the download path in the download path instead of going to settings, and the update ytp-dl actually works now, + various QOL & UI improvements.

---


## v1.1.8 - april 17, 2026
- upgraded the toast feature from sonner, and changed the font for the entire app.

---


## v1.1.7 - april 6, 2026
- added a feature where download path is automatically set to C:/Downloads if the user launches the app for the first time, fixing the null download path issue.

---


## v1.1.6 - february 28, 2026
- added ffmpeg feature which combines audio and video together seamlessly

---

## v1.1.5 - february 5, 2026
- added additional custom themes in appearances tab

---

## v1.1.4 - february 4, 2026
- added github footer on sidebar
- made the links in patch notes direct you to a web browser, instead of inside the app (lmao)

---

## v1.1.3 - february 2, 2026
- added a version icon on the top right
- made most of the text on the app non selectable to make it look nicer

---

## v1.1.2 - february 1, 2026
- changed the about page text
- tested some stability stuff for yt-dlp (wasn't working sometimes)

---

## v1.1.1 - january 30, 2026
- fixed some formatting on the download page that blocked the welcome text

---

## v1.1.0 - january 29, 2026

- added feature to notify user if their version of the app is out of date
- added "updates" panel in settings to update yt-dlp

---

## v1.0.0 - january 28, 2026
### initial release
- chill video downloader made with tauri and shadcnui!
- no pesky ads or sketchy downloaders
- fully open source

---

## upcoming features
- [ ] playlist support
- [ ] mac & linux support

---

**need help?** [open an issue on github.](https://github.com/gaknippel/critterDownloader/issues)

## follow my main on YouTube!
[My channel:](https://www.youtube.com/@crittercasting) i make souls-like videos and shorts, and just clips of me and my friends messing around 😃


<img src="https://github.com/gaknippel/AEAIHelper/blob/main/src/js/assets/steamhappy-steam.gif"
alt="steam happy :D" title="happy :D" width="200" height="150"/>
