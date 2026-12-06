# Gather

A responsive meeting app with real peer-to-peer video calls, screen sharing, chat, browser recording, and direct Google Drive uploads. The browser mode runs without a custom application backend. Optional server recording and ordered provider failover are included; see [cloud setup](cloud/README.md).

## Run locally

Requires Node.js 22.12+ (tested on Node 24) and a current browser. Chrome or Edge is recommended for recording and screen sharing.

```sh
git clone <your-repository-url> gather
cd gather
npm ci
npm run dev
```

Open the Local URL printed by Vite. Camera, microphone, and recording APIs require HTTPS or localhost. `npm run build` produces a static `dist/` directory suitable for HTTPS hosting.

## Connect your Google Drive

Google requires your own OAuth configuration and account authorization. The app cannot connect to your account without this step.

1. Create or select a project in [Google Cloud Console](https://console.cloud.google.com/apis/library/drive.googleapis.com) and enable the Google Drive API.
2. Configure the Google Auth Platform consent screen. If the app is in testing, add the Google accounts that will use it as test users.
3. Create an OAuth client of type **Web application**. Add the exact app origin under **Authorized JavaScript origins**. Add `http://localhost:5173` or `http://127.0.0.1:5173` if you use that local address, plus the origin of your HTTPS deployment.
4. Open **Settings → Google Drive**, paste the public client ID ending in `.apps.googleusercontent.com`, and click **Connect Google Drive**.
5. Approve file access. Gather creates **Gather Recordings** in your Drive on the first upload.

Alternatively, set `VITE_GOOGLE_CLIENT_ID` in `.env.local` before starting or building. This is a public identifier; do **not** put a client secret or access token in a `VITE_` variable.

For a site other people use, build with `VITE_GOOGLE_CLIENT_ID` set. Settings then hides the client ID field and setup guide, and the built-in ID replaces any ID a browser saved earlier, so users only click **Connect Google Drive** and choose their own Google account. Add each address the site is served from to the client's **Authorized JavaScript origins**, and publish the consent screen (**In production**) so accounts beyond your listed test users can sign in. The checked-in `.env.example` documents all optional configuration. Google documents the setup process [here](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid).

The integration uses Google's [token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model) and only requests `drive.file`, which covers files created by or explicitly opened with the app. Tokens stay in memory. Reloading the page or an expired session requires reconnecting; this browser integration does not use refresh tokens. The separate cloud recorder uses server OAuth credentials. Disconnect revokes the token's authorization.

Recordings upload **after you stop recording**, directly from the browser to Google. Keep the tab open until the upload completes. Uploads use Google's [resumable upload protocol](https://developers.google.com/workspace/drive/api/guides/manage-uploads), 8 MiB chunks, acknowledged byte offsets, bounded retries, and pre-generated file IDs to avoid duplicate files after an uncertain completion. Retry an interrupted upload from **Recordings**. You must reconnect to the same Google account to resume an upload already associated with that account.

## Meetings and recording

- Start a meeting, set your display name, optionally enable camera/microphone, and share the invite link. Guests can join with both devices off and enable them during the call.
- Up to **6 human participants** (plus two authorized cloud recorder slots during handoff) use a WebRTC mesh. The host coordinates membership and chat. Leaving the host's tab ends the room; there is no host migration or authenticated meeting-owner identity.
- Meeting links contain a random 128-bit room identifier. Anyone with the link and access to the hosted app can join while its host is present. There is no waiting room or participant account verification.
- The **Record** button first asks the recorder to confirm. Everyone in the room sees a persistent recording notice. Obtain participants' agreement before recording.
- Recordings combine participant video on one canvas (1280 × 720 by default) and mix everyone's microphone audio with the Web Audio API. Disabling your camera shows your initials. The app does not generate transcripts.
- **Screen sharing:** a shared screen travels on its own connection next to the presenter's camera, so everyone still sees the presenter. During a call, each person chooses how they see a presentation from the view switch in the header, and the choice is remembered on that device: **Sidebar** (default: the screen large, everyone's cameras in a column beside it), **Full screen** (the screen fills the stage, with the presenter and anyone speaking with their mic on floating over its corner), or **Tiles** (the usual grid, with the presenter's camera in a corner of their screen). While someone presents, recordings switch to a presentation view: the screen in the large area (about 60% of the frame, never covered) and a column of small camera tiles beside it: the presenter's, plus anyone whose mic is on while they speak (they appear while talking and leave about 2.5 seconds after stopping). Muted people are not shown. Recordings return to the grid when sharing stops. When sharing a browser tab, turn on **Share tab audio**: everyone hears it and recordings include it. Whether whole-window or whole-screen audio is offered depends on the browser and operating system.
- **Recording quality:** choose 480p, 720p, 1080p, 1440p, or 4K; 30 or 60 fps; and Low (48 kbps), Standard (128 kbps), High (192 kbps), or Best (320 kbps) audio. Set the default in **Settings → Recording quality** or change it in the **Record** dialog, which shows an estimated size per hour. The default is 720p, 30 fps, Standard. Settings above 720p mostly sharpen shared screens; camera video is only as sharp as each camera and connection. 4K at 60 fps may not reach a full 60 fps on every computer (about 37 fps on the test machine). Cloud recorders record at 720p, 30 fps.
- **Recording format:** recordings are MP4 (H.264 video, AAC audio), which plays on phones, tablets, computers, and Google Drive. Browsers that can't record MP4 save WebM instead (VP9, or VP8 at 1440p, 4K, and 60 fps, where VP9 is too slow); WebM video doesn't play on iPads or iPhones, or in QuickTime. Recordings made before this change are WebM: play them in Chrome, Edge, or Firefox on a computer.
- **Call quality:** in **Settings → Call quality** and the in-call **Call quality** panel, choose what you send to everyone (360p to 1080p; 15, 30, or 60 fps; 16 to 128 kbps audio) and what you receive from each person (best they send, up to 720p, up to 480p, data saver at 360p 15 fps, or off; audio as sent, 16 kbps, or muted on your device). Receive choices change only your device: your browser asks that person's browser to send your connection less, which saves your data and leaves what everyone else sees unchanged. Guests' requests are relayed by the host. Each person receives the lower of what the sender allows and what they asked for. The panel shows the resolution, frame rate, and bitrate actually arriving from each person; the browser may send less than the limit when bandwidth is tight.
- **Host and co-hosts:** the person who starts the meeting is its host. In **People**, the host can make anyone a co-host (and remove it). The host and co-hosts get **Host controls**. The host's browser checks every co-host action, so a changed page cannot get around these rules.
- **Reactions:** everyone can send emoji reactions that float up the call for a few seconds. In **Host controls**, the host and co-hosts choose which reactions are allowed (or turn them off). Reactions appear only in the live call: they are never recorded or streamed.
- **Chat controls:** in-call chat is visible only during the call; it is never recorded or streamed. The host and co-hosts choose **Everyone can send**, **Only the host and co-hosts**, or **Chat off**, can delete any message for everyone, and can clear the chat. Messages show a Host or Co-host badge.
- **YouTube live:** the host or a co-host can stream the meeting to YouTube from **Host controls → Go live on YouTube**, using a stream key from YouTube Studio. Only one stream per meeting. The stream looks exactly like a recording (same layout and quality options, no chat or reactions), and everyone sees a **LIVE** notice. Browsers cannot send video to YouTube themselves, so the stream goes through a **Gather stream relay** you deploy ([setup](cloud/README.md#youtube-live-stream-relay)). The streaming person's browser composes the stream, so keep that tab open; leaving ends the stream.
- **Appearance:** the app uses a frosted glass look. **Settings → Appearance → Glass effects** turns it off for solid panels on that device, in any browser. In Chrome and Edge, glass also turns off automatically when the device's **Reduce transparency** setting is on (macOS: System Settings → Accessibility → Display; Windows: Accessibility → Visual effects → Transparency effects). Safari and Firefox don't pass that device setting to websites, so use the in-app switch there.
- Browser chunks are checkpointed to IndexedDB every two seconds. On a later load, interrupted recordings are recovered where possible. The final seconds can be missing after a crash, and recovered media may be incomplete.
- Choose a default recording destination in **Settings → Google Drive**, or change it in the **Record** dialog for each recording:
  - **Local only:** keep the recording in this browser; do not upload automatically, even when Google Drive is connected. Use Download to save a normal file.
  - **Google Drive only:** upload directly from the browser to Drive after recording stops. Once Google confirms the upload, remove the temporary local video and recovery chunks atomically. Keep only a library entry with its Drive link. Playback opens Google Drive.
  - **Both:** upload to Drive and retain the local video for playback and downloading.
- In browser recording mode, Drive destinations require connecting Google Drive before recording begins. If authorization expires or uploading fails, keep a temporary recovery copy and retry from the library. The destination is saved with the recording, so later changes to your default do not change its retention behavior.
- **Browser** Drive-only mode uses temporary browser storage and your internet connection for the upload. Choose **Cloud with automatic failover** to record on configured servers and upload from those servers to Drive. Cloud Both mode also retains a local browser copy. [Configure the coordinator and two or more recorder providers](cloud/README.md); live provider accounts and server Drive credentials are not preconfigured.
- A full browser-storage failure shows a warning and keeps an in-memory download copy until you leave the page.
- Scheduling is stored in this browser. It does not create Google Calendar events or send invitations. Copy the meeting link and share it yourself.
- Recordings and meetings are local to the current browser profile. The app does not list pre-existing Drive recordings or synchronize local metadata across devices. Deleting a local recording does not delete its Google Drive copy.

## Hosting and production networking

Deploy `dist/` to any HTTPS static host your participants can reach. If your host restricts who can open the site, give participants access before inviting them; an invite link does not bypass the host's access controls. Google OAuth configuration must match whichever origin you actually use.

By default, [PeerJS Cloud](https://peerjs.com/client/getting-started) supplies signaling and Google's public STUN servers assist NAT traversal. Media flows directly between participants. Public signaling has no application-specific availability guarantee, and STUN alone cannot connect every corporate/mobile network.

For production, configure:

- `VITE_PEER_HOST`, `VITE_PEER_PORT`, and `VITE_PEER_PATH` for a TLS-enabled PeerServer you operate.
- `VITE_ICE_CONFIG_URL` for an HTTPS endpoint returning `{ "iceServers": [...] }` (a bare array also works). Include STUN and TURN entries. Generate short-lived TURN credentials at the endpoint; never bake long-lived credentials into the public bundle. Relative endpoints use the app origin and can use same-origin cookies. If the endpoint can't be loaded, calls fall back to STUN only.

### Connecting across networks

Calls connect browsers directly. That works on the same Wi-Fi and on many home networks, but mobile data and many office, campus and home routers block direct connections. Then a guest waits on "Connecting to the host…", sees only themselves, and after 20 seconds gets "Couldn't reach the host…". Those calls need a **TURN relay**, a server that passes the call's media between the two networks.

On Netlify, the included function `netlify/functions/ice.mjs` gives each person short-lived relay credentials, and `netlify.toml` points the app at it:

1. In the Cloudflare dashboard, open **Realtime → TURN Server** and create a TURN key. Copy its key ID and API token. Cloudflare's TURN service is free for the first 1,000 GB a month.
2. In Netlify, open **Site configuration → Environment variables** and add `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_KEY_API_TOKEN`, with the Functions scope.
3. Redeploy. Netlify must build the site, from a connected Git repository or with `netlify deploy --build`; a drag-and-drop upload of `dist/` doesn't include functions.
4. Open `https://<your-site>/.netlify/functions/ice`. `"relay": true` means the relay is set up.

[Metered](https://www.metered.ca/tools/openrelay/) works too: set `METERED_APP_NAME` (the `<name>` in `<name>.metered.live`) and `METERED_API_KEY` instead. Without either, or if the provider is down, the function returns STUN only, so calls still connect wherever a direct path exists.

Credentials last 24 hours. Like the meeting links, the function is public, so anyone who finds it can use your relay allowance; Cloudflare charges for use beyond the free allowance.

A larger meeting product should use an SFU rather than a mesh, authenticated room ownership/admission, monitored signaling/TURN infrastructure, and durable server-side scheduling. This app is a functional small-room implementation, not a replacement for Google's global conferencing infrastructure. Recording performance depends on the browser, hardware, available storage, and whether the browser throttles background tabs. Long meetings also consume memory while the recording is finalized.

## Verification

```sh
npm test
npm run build
npm audit
```

The unit tests cover interrupted recording recovery, local deletion, malformed invite links, Drive session expiry, acknowledged upload ranges, retry probes, and duplicate prevention. Drive tests use controlled responses; they do not assert that a live Google account has been connected.

For the browser integration check, start the dev server on port 5173, then run:

```sh
node tests/browser.mjs
node tests/destinations.browser.mjs
node tests/quality.browser.mjs
node tests/moderation.browser.mjs
node tests/youtube.browser.mjs
```

`node tests/screenshare.browser.mjs` records a three-person call while a guest and then the host share synthetic screens, and checks the saved file: the screen's share of the frame, which camera tiles appear beside it (a muted guest is left out), the return to the grid, and a shared tab's tone in the recorded audio.

`tests/quality.browser.mjs` joins three people and measures the real WebRTC streams: a receiver's data-saver and video-off choices, a guest-to-guest request relayed by the host, the sender's resolution cap, and a raised audio bitrate.

`tests/moderation.browser.mjs` joins three people and checks co-hosts, allowed reactions, hosts-only chat, deleting and clearing messages, and chat off. `tests/youtube.browser.mjs` needs ffmpeg and ffprobe: it runs the stream relay against a local RTMP server standing in for YouTube, goes live from the browser, checks the one-stream-per-meeting rule, and inspects what was received.

This test uses an installed Google Chrome through Playwright and synthetic camera/microphone devices. It creates isolated browser contexts, establishes real WebRTC connections via PeerJS signaling, verifies chat and recording notices, records/playbacks media, checks reload persistence, and exercises the disconnected Drive setup flow. The screen-sharing test uses a synthetic screen stream so it never captures the computer desktop. The destination browser test exercises all three storage options, failed-upload recovery, retry cleanup, preference persistence, and library filters with real browser recording and controlled Google OAuth/API responses. It does not contact or write to a real Google account. A live Google OAuth/Drive upload and native screen-picker interaction require the actual user's account/browser and have not been verified by these tests.

## Source map

- `src/App.tsx`: dashboard, scheduling, library, settings, Drive upload orchestration.
- `src/components/Call.tsx`: in-call controls, video tiles, recording notices, chat.
- `src/components/Lobby.tsx`: device preview and join flow.
- `src/lib/room.ts`: PeerJS signaling, participant membership, and WebRTC media.
- `src/lib/recorder.ts`: audio mixing, canvas compositing, recording checkpoints.
- `src/lib/drive.ts`: Google authorization and resumable/idempotent uploads.
- `src/lib/storage.ts`: IndexedDB media storage and recovery.

No credentials, recordings, meeting data, or test browser profiles are part of the deployment archive.
