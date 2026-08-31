import { randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";
import {
  createSessionToken,
  credentialsMatch,
  getSessionSecret,
  getUsersFromEnv,
  hasConfiguredUsers,
  sessionTokenFrom,
  verifySessionToken,
} from "./lib/auth.mjs";
import { escapeHtml, getClientIp, jsonResponse, optionsResponse } from "./lib/http.mjs";

const VOLUNTEERS_STORE_NAME = process.env.VOLUNTEERS_STORE_NAME || "hbc-visitation-volunteers";
const VOLUNTEERS_KEY = "visitation-volunteers.json";
const VISITATION_SESSION_TTL_MS = Number(process.env.VISITATION_SESSION_TTL_MS || 60 * 60 * 1000);

export default async function volunteersHandler(req, context) {
  if (req.method === "OPTIONS") {
    return optionsResponse();
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, message: "Invalid request method" }, { status: 405 });
  }

  try {
    const form = await req.formData();
    const action = String(form.get("action") || "");

    if (action === "signup") {
      return handleSignup(form, req, context);
    }

    if (action === "login") {
      return handleLogin(form);
    }

    const session = verifySessionToken(sessionTokenFrom(req, form), {
      secret: getSessionSecret("VISITATION"),
    });
    if (!session) {
      return jsonResponse({ success: false, message: "Session expired. Please log in again." }, { status: 401 });
    }

    if (action === "list") {
      return handleList();
    }

    return jsonResponse({ success: false, message: "Invalid action" }, { status: 400 });
  } catch (error) {
    console.error("Volunteers handler error:", error);
    return jsonResponse({ success: false, message: "Server error. Please try again." }, { status: 500 });
  }
}

function handleLogin(form) {
  const users = getUsersFromEnv("VISITATION_USERS_JSON", "MEDIA_USERS_JSON", "MISSIONS_USERS_JSON");
  if (!hasConfiguredUsers(users)) {
    return jsonResponse(
      { success: false, message: "Visitation credentials are not configured." },
      { status: 500 },
    );
  }

  const username = String(form.get("username") || "").trim();
  const password = String(form.get("password") || "");

  if (!credentialsMatch(users, username, password)) {
    return jsonResponse({ success: false, message: "Invalid credentials" }, { status: 401 });
  }

  return jsonResponse({
    success: true,
    message: "Login successful",
    username,
    token: createSessionToken(username, {
      secret: getSessionSecret("VISITATION"),
      ttlMs: VISITATION_SESSION_TTL_MS,
    }),
    expiresIn: VISITATION_SESSION_TTL_MS,
  });
}

async function handleSignup(form, req, context) {
  const firstName = String(form.get("firstName") || "").trim();
  const lastName = String(form.get("lastName") || "").trim();
  const address = String(form.get("address") || "").trim();
  const email = String(form.get("email") || "").trim();
  const phone = String(form.get("phone") || "").trim();

  if (!firstName || !lastName || !email || !phone) {
    return jsonResponse({ success: false, message: "Please fill in all required fields." }, { status: 400 });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ success: false, message: "Please enter a valid email address." }, { status: 400 });
  }

  const store = getVolunteersStore();
  const data = await readVolunteers(store);
  const volunteer = {
    id: `vol_${randomUUID()}`,
    firstName: escapeHtml(firstName),
    lastName: escapeHtml(lastName),
    address: escapeHtml(address),
    email: escapeHtml(email),
    phone: escapeHtml(phone),
    submittedDate: new Date().toISOString(),
    ip: getClientIp(req, context),
  };

  data.volunteers.push(volunteer);
  data.lastUpdated = new Date().toISOString();
  await store.setJSON(VOLUNTEERS_KEY, data);
  await forwardWebhook(volunteer);

  return jsonResponse({
    success: true,
    message: "Thank you! Your volunteer information has been received.",
  });
}

async function handleList() {
  const data = await readVolunteers(getVolunteersStore());
  data.volunteers.sort((a, b) => new Date(b.submittedDate).getTime() - new Date(a.submittedDate).getTime());

  return jsonResponse({
    success: true,
    ...data,
  });
}

async function readVolunteers(store) {
  const data = await store.get(VOLUNTEERS_KEY, {
    consistency: "strong",
    type: "json",
  });

  return {
    lastUpdated: data?.lastUpdated || "",
    volunteers: Array.isArray(data?.volunteers) ? data.volunteers : [],
  };
}

function getVolunteersStore() {
  return getStore({
    name: VOLUNTEERS_STORE_NAME,
    consistency: "strong",
  });
}

async function forwardWebhook(volunteer) {
  const webhookUrl = process.env.VOLUNTEER_WEBHOOK_URL || process.env.CONTACT_WEBHOOK_URL;
  if (!webhookUrl) {
    return;
  }

  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "new-movers-volunteer",
      volunteer,
    }),
  });

  if (!response.ok) {
    throw new Error(`Volunteer webhook failed with ${response.status}`);
  }
}
