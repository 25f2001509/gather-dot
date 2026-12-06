// Netlify Function at /.netlify/functions/ice: returns { iceServers, relay }
// for calls. Set CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_API_TOKEN (or
// METERED_APP_NAME and METERED_API_KEY) in Netlify's environment variables to
// add a TURN relay; without them it returns STUN only, as before.
import { fallbackServers, iceServers } from "../ice-servers.mjs";

export default async (request) => {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  // Only the site's own pages may ask for relay credentials.
  if (request.headers.get("sec-fetch-site") === "cross-site")
    return new Response("Forbidden", { status: 403 });
  let body;
  try {
    body = await iceServers(process.env);
  } catch (error) {
    // A provider outage shouldn't stop calls that can connect directly.
    console.error("Relay credentials unavailable:", error.message);
    body = fallbackServers();
  }
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
};
