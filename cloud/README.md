# Cloud recording with provider failover

The app now includes a deployable coordinator and a compatible Chromium recorder service. Deploy a recorder on each chosen container/VM platform, add their endpoints in **Settings → Cloud recording & failover**, verify them, and order them. These are additional services: publishing the static frontend does **not** deploy them or connect a Google account.

This implementation records the existing Gather PeerJS meeting. It does not claim native integration with Cloudflare RealtimeKit, LiveKit Egress, Zoom, or other proprietary recording APIs. Those services cannot automatically record an unrelated meeting room; an adapter and a compatible media source would be required. Do not add their ordinary API URLs as Gather recorder endpoints.

## What the three destinations mean

- **Local only:** existing browser recorder; no cloud recording or automatic file upload.
- **Google Drive only + Cloud:** visible server recorder joins the meeting, records on its server, then uploads each segment directly from that server to Drive. No video file or recording upload on the user's device.
- **Both + Cloud:** same cloud recording plus a separate local browser copy. The browser does not upload that copy automatically.

The video call always uses internet. This app still uses a mesh: a recorder adds another live media connection per participant; during handoff two recorder connections may overlap. Avoiding that extra live uplink needs migration to a shared SFU, which is not included. Six human participants plus two authorized recorder slots are supported. Only the meeting host can authorize cloud recording. Screen/system audio remains excluded.

## Deploy

Use an always-running Node 24 service with a persistent volume for the coordinator, and a Linux container/VM with Chromium, sufficient CPU/RAM, outbound HTTPS and WebRTC connectivity for each recorder. The coordinator is a single-instance process: run exactly one replica against its state file. Do not use a service that sleeps while recording. Free plans, bandwidth quotas, and runtime constraints vary; no hosting account or free compute is provisioned here.

Cloudflare Workers can serve an app or implement a different control plane, but cannot execute this Node/Chromium recorder. The included coordinator uses Node filesystem storage and also needs a Node/container host. Cloudflare Containers are a separate product; this repository does not configure one. See [Workers runtime limits](https://developers.cloudflare.com/workers/platform/limits/).

Build from the repository root:

```sh
docker build -f cloud/Dockerfile.coordinator -t gather-coordinator .
docker build -f cloud/Dockerfile.recorder -t gather-recorder .
```

Attach a persistent volume at `/data` to every service, expose the configured port through your platform's HTTPS ingress, and set these **server secrets** in the platform dashboard:

| Coordinator | Value |
|---|---|
| `CLOUD_API_KEY` | A unique random access key, at least 24 characters |
| `CLOUD_STATE_KEY` | Exactly 32 random bytes encoded as base64, retained across restarts |
| `CLOUD_ALLOWED_ORIGINS` | Comma-separated exact frontend origins, including your published site |
| `CLOUD_STATE_PATH` | `/data/coordinator.enc` in the container |

| Each recorder | Value |
|---|---|
| `RECORDER_API_KEY` | A different random access key, at least 24 characters |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your web OAuth client credentials |
| `GOOGLE_REFRESH_TOKEN` | Offline refresh token obtained below |
| `GOOGLE_DRIVE_FOLDER_ID` | App-created recording folder obtained below |
| `RECORDER_DATA_PATH` | `/data` in the container |
| `PORT` | Platform-provided HTTP port, default 8790 |

Use a secrets manager to create random keys. For local setup, `node -e 'console.log(require("crypto").randomBytes(32).toString("base64"))'` generates a suitable value; generate independent keys. Never put server secrets into `VITE_` variables. Provider keys are encrypted with AES-256-GCM in coordinator state; the frontend's coordinator key lives only in memory. Keep an encrypted backup of coordinator state and its separate encryption key.

The recorder image uses the exact Playwright version pinned by `package-lock.json` and installs its matching Chromium. Browser sandbox/container permissions may need platform-specific configuration. Run only the included capture assets; the API does not accept arbitrary page URLs. Allocate enough resources for two capture jobs during handoff, and test real audio/video on your target platform before relying on it.

## Google Drive authorization

Browser Google sign-in does not supply the offline credentials needed by a server. Configure a Google web OAuth client, enable Drive API, and add `http://localhost:8765/callback` as an authorized redirect URI. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in an ignored local env file, then run:

```sh
node --env-file=cloud/.env cloud/google-setup.mjs
```

Open the printed Google consent link. The helper requests `drive.file` with offline access and PKCE, creates **Gather Cloud Recordings**, and writes `.cloud-data/google.env` with mode 0600. Copy those values to each recorder platform's server secret settings. This folder is accessible with the helper's app-specific scope; an arbitrary existing folder may not be. No refresh token is printed by the helper or stored in the public frontend.

The helper uses Google's [web server OAuth flow](https://developers.google.com/identity/protocols/oauth2/web-server). Refresh tokens can expire or be revoked; testing-mode consent may impose shorter validity. A provider's **Check connection** actually refreshes its access token and verifies it can add files to the configured folder. Never label an unconfigured provider as ready.

## Connect the app

1. Open **Settings → Cloud recording & failover**. Enter the coordinator HTTPS URL and `CLOUD_API_KEY`.
2. Add at least two recorder providers using their names, HTTPS endpoints and unique keys. The endpoint is the service origin, without `/health` or `/jobs`.
3. Enter each platform's **remaining recording minutes**, based on its current dashboard allowance. Gather measures its own usage conservatively, including overlap. It does not query external billing APIs or automatically renew budgets. Other workloads on the same platform consume allowance that Gather cannot observe; adjust the budgets accordingly.
4. Check every connection. Order the providers and optionally prefer cloud recording.
5. Host a meeting and choose **Record → Google Drive only (or Both) → Cloud with automatic failover**. Every recorder appears in the participant list and recording notice.
6. View segments and the downloadable timeline under **Recordings → Cloud recordings**, or in Settings. Reconnect the coordinator after a page reload; active failover continues on the server even without the settings page open. If the meeting host leaves, the room itself ends.

## Handoffs, durability and limits

- The coordinator polls every two seconds. It starts a replacement around 30 seconds before a recording segment or available allowance ends. It only stops the previous recorder after the replacement reports its first captured media. Files rotate at most every five minutes even while a provider has ample allowance.
- Providers with rejected starts, exhausted configured budgets, or repeated connection failures are skipped. Startup retries reuse the same persisted job ID. A server restart resumes the durable coordinator ledger; it does not silently create duplicate jobs.
- Each recorder has a 45-second renewable lease and a maximum 300-second capture duration. Losing the coordinator therefore stops capture; this is not a highly available control plane. Uploads may continue after capture stops.
- Recorders temporarily spool media on their **server volume**, then use Drive resumable uploads with acknowledged offsets and pre-generated IDs. The server recovery file is deleted only after Drive confirms the final file. This is direct server-to-Drive delivery after each segment, not byte-for-byte live streaming into an already playable Drive file.
- Upload errors retain the server file and retry six times. After fixing credentials/storage, an operator can retry `POST /jobs/{id}/retry` on that recorder with its API key. The coordinator refreshes failed/interrupted job metadata so recovered files can reappear in the timeline.
- A graceful handoff can overlap. Abrupt loss of a provider or its disk can lose the current unsaved segment, up to roughly five minutes. A late backup can leave a gap. The timeline preserves start/end times, incomplete segments and gaps between confirmed saved files; it does not invent a seamless combined video. Keep provider clocks synchronized. Downloaded timeline JSON includes the meeting's recording events.
- Allowance estimates are application budgets, not a billing guarantee. A platform may charge startup, upload, CPU and network time differently. Overlap consumes both providers. Leave a reserve for uploading and shutting down.
- Cloud settings assume a single trusted owner and one active cloud meeting at a time. This is not a multi-tenant authorization system. Google uploads from a real account and platform shutdown behavior require testing in your deployment.

## YouTube live stream relay

YouTube accepts live video over RTMP(S), HLS or DASH. Browsers can send none of these, so going live from Gather needs this small relay: the streaming person's browser composes the meeting exactly as a recording and sends it to the relay in one-second WebM pieces; the relay's ffmpeg converts it to H.264/AAC and pushes it to YouTube over RTMPS (`rtmps://a.rtmps.youtube.com:443/live2/<stream key>`). The relay only ever sends to YouTube's ingest address.

Build and run it on any Linux host or container service with ffmpeg (included in the image), outbound internet, and HTTPS in front:

```sh
docker build -f cloud/Dockerfile.relay -t gather-relay .
```

| Relay | Value |
|---|---|
| `RELAY_API_KEY` | A unique random access key, at least 24 characters |
| `RELAY_ALLOWED_ORIGINS` | Comma-separated exact origins of your Gather site |
| `PORT` | Platform-provided HTTP port, default 8792 |
| `FFMPEG_PATH` | Optional, if ffmpeg is not on the `PATH` |

Then, in a meeting, the host or a co-host opens **Host controls → Go live on YouTube** and enters:

1. The **stream key** from YouTube Studio (**Create → Go live → Stream**). Live streaming must be enabled on the channel; new channels can take up to 24 hours.
2. The relay's HTTPS address and `RELAY_API_KEY`. The address is remembered on that device; both keys stay only in that tab's memory. The relay keeps the stream key in memory and never returns or logs it.

How it behaves:

- **One stream per meeting.** The meeting refuses a second one, and so does the relay for the same meeting.
- **The stream matches a recording**: the same layout (grid, or a shared screen with tiles beside it) and the chosen quality, without chat or reactions. Everyone in the call sees a **LIVE** notice.
- **The streaming person's browser does the composing** and uploads roughly the chosen bitrate (about 2.5 Mbps at 720p 30 fps). Keep that tab open and in the foreground. Leaving the meeting stops the stream; if the browser stops sending for 30 seconds, the relay ends the stream.
- **The relay re-encodes video** with x264 (`veryfast`), keyframes every two seconds, as YouTube recommends. Allow about one CPU core for 720p 30 fps, more for 1080p or 60 fps. YouTube adds its own delay of several seconds.
- If YouTube refuses the stream (wrong key, live streaming not enabled), the relay stops and the browser shows the reason.

For local testing, `RELAY_TARGET_BASE` sends to another RTMP server instead of YouTube (see `tests/youtube.browser.mjs`). Do not set it in production.

## Run and verify locally

```sh
npm run build
node --env-file=cloud/.env cloud/server.mjs
# In a separate terminal, with recorder and Google settings in an ignored file:
node --env-file=cloud/.env --env-file=.cloud-data/google.env cloud/recorder-service.mjs
```

On macOS, set `CHROME_PATH` to an installed Chrome executable, or install Playwright Chromium. HTTP endpoints are accepted only on localhost. The production frontend uses HTTPS; configure HTTPS for remote servers and exact CORS origins. For custom signaling/TURN, build the capture assets with the same `VITE_PEER_*` values as the app. Use an absolute, service-accessible `VITE_ICE_CONFIG_URL` when the capture page is served internally on a different origin.

```sh
npm test
# Dev server on port 5173; installed Chrome required:
node tests/cloud/integration.mjs
```

Unit tests cover quota handoff, readiness gating, rejected starts, repeated outages, idempotent retries/restarts, explicit stopping, exhaustion, file rotation, meeting end, and Drive upload recovery. Integration tests use real local recorder processes, Chromium, PeerJS and media capture, with a **mocked Google API**. They do not prove that a live Google account or a remote hosting provider is configured.
