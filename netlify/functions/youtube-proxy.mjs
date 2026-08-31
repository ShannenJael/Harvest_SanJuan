import { jsonResponse, optionsResponse } from "./lib/http.mjs";

export default async function youtubeProxy(req) {
  if (req.method === "OPTIONS") {
    return optionsResponse();
  }

  if (req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, { status: 405 });
  }

  const apiKey = process.env.YOUTUBE_API_KEY;
  if (!apiKey) {
    return jsonResponse({ error: "YouTube API key is not configured" }, { status: 500 });
  }

  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") || url.searchParams.get("m") || "";
  const maxResults = clamp(Number(url.searchParams.get("maxResults") || 3), 1, 10);
  const channelId = url.searchParams.get("channelId") || url.searchParams.get("cid") || "";
  const playlistId = url.searchParams.get("playlistId") || url.searchParams.get("pid") || "";

  let upstreamUrl;
  if (mode === "channelLatest") {
    if (!channelId) {
      return jsonResponse({ error: "Missing channelId" }, { status: 400 });
    }

    upstreamUrl = new URL("https://www.googleapis.com/youtube/v3/search");
    upstreamUrl.searchParams.set("part", "snippet");
    upstreamUrl.searchParams.set("order", "date");
    upstreamUrl.searchParams.set("type", "video");
    upstreamUrl.searchParams.set("channelId", channelId);
    upstreamUrl.searchParams.set("maxResults", String(maxResults));
    upstreamUrl.searchParams.set("key", apiKey);
  } else if (mode === "playlistItems") {
    if (!playlistId) {
      return jsonResponse({ error: "Missing playlistId" }, { status: 400 });
    }

    upstreamUrl = new URL("https://www.googleapis.com/youtube/v3/playlistItems");
    upstreamUrl.searchParams.set("part", "snippet");
    upstreamUrl.searchParams.set("playlistId", playlistId);
    upstreamUrl.searchParams.set("maxResults", String(maxResults));
    upstreamUrl.searchParams.set("key", apiKey);
  } else {
    return jsonResponse({ error: "Invalid mode" }, { status: 400 });
  }

  const response = await fetch(upstreamUrl);
  const body = await response.text();

  return new Response(body, {
    status: response.status,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
      "Content-Type": response.headers.get("content-type") || "application/json; charset=utf-8",
    },
  });
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }

  return Math.max(min, Math.min(max, Math.trunc(value)));
}
