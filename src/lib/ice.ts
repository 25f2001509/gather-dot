// ICE servers tell browsers how to reach each other. STUN only helps them find
// a direct path; when networks block that (mobile data, many office, campus
// and home routers), only a TURN relay can carry the call.

/** Used when no ICE config endpoint is set, or it can't be loaded. */
export const defaultIceServers: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const isUrl = (u: unknown) => typeof u === "string" && u.length > 0;

/** Reads `{ iceServers: [...] }` or a bare `[...]`; null when unusable. */
export function parseIceServers(data: unknown): RTCIceServer[] | null {
  const list = Array.isArray(data)
    ? data
    : (data as { iceServers?: unknown } | null)?.iceServers;
  if (!Array.isArray(list)) return null;
  const servers = list.filter(
    (s): s is RTCIceServer =>
      !!s &&
      typeof s === "object" &&
      (isUrl(s.urls) || (Array.isArray(s.urls) && s.urls.length > 0 && s.urls.every(isUrl))),
  );
  return servers.length ? servers : null;
}

export const hasRelayServer = (servers: RTCIceServer[]) =>
  servers.some((s) => [s.urls].flat().some((u) => /^turns?:/i.test(u)));

/** Shown when the meeting service was reached but the host's device wasn't. */
export const hostUnreachableMessage = (relay: boolean) =>
  relay
    ? "Couldn't reach the host. Check your network and try again."
    : "Couldn't reach the host. Your network and the host's can't connect directly, and no relay server is available. Try the same Wi-Fi as the host, or ask the site owner to set up a TURN relay.";
