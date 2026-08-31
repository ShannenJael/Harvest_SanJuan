import { createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_TTL_MS = 60 * 60 * 1000;

export function getUsersFromEnv(...envNames) {
  const users = {};

  for (const envName of envNames) {
    mergeUsers(users, process.env[envName]);
  }

  return users;
}

export function hasConfiguredUsers(users) {
  return Object.keys(users).length > 0;
}

export function credentialsMatch(users, username, password) {
  const expected = users[String(username ?? "").trim()];
  if (!expected || typeof password !== "string") {
    return false;
  }

  return safeEqual(expected, password);
}

export function getSessionSecret(scope = "MEDIA") {
  return (
    process.env[`${scope}_SESSION_SECRET`] ||
    process.env.MEDIA_SESSION_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.NETLIFY_SITE_ID ||
    "local-development-session-secret"
  );
}

export function createSessionToken(username, { secret, ttlMs = DEFAULT_TTL_MS } = {}) {
  const payload = {
    username,
    exp: Date.now() + ttlMs,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = sign(encodedPayload, secret);

  return `${encodedPayload}.${signature}`;
}

export function verifySessionToken(token, { secret } = {}) {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    return null;
  }

  const [encodedPayload, signature] = token.split(".");
  const expectedSignature = sign(encodedPayload, secret);
  if (!safeEqual(signature, expectedSignature)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    if (!payload.exp || Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function sessionTokenFrom(req, form) {
  const authorization = req.headers.get("authorization") || "";
  if (authorization.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim();
  }

  return form?.get("token") || "";
}

function mergeUsers(target, rawValue) {
  if (!rawValue) {
    return;
  }

  try {
    const parsed = JSON.parse(rawValue);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        const username = entry?.username || entry?.email;
        if (username && entry?.password) {
          target[String(username).trim()] = String(entry.password);
        }
      }
      return;
    }

    if (parsed && typeof parsed === "object") {
      for (const [username, password] of Object.entries(parsed)) {
        if (username && password) {
          target[String(username).trim()] = String(password);
        }
      }
      return;
    }
  } catch {
    // Fall through to the lightweight KEY=VALUE parser below.
  }

  for (const pair of rawValue.split(/[\n,]/)) {
    const separator = pair.indexOf("=");
    if (separator === -1) {
      continue;
    }

    const username = pair.slice(0, separator).trim();
    const password = pair.slice(separator + 1).trim();
    if (username && password) {
      target[username] = password;
    }
  }
}

function sign(payload, secret = "local-development-session-secret") {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}
