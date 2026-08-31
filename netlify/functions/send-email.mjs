import { randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { escapeHtml, getClientIp, jsonResponse, optionsResponse } from "./lib/http.mjs";

const CONTACT_STORE_NAME = process.env.CONTACT_STORE_NAME || "hbc-contact-submissions";

export default async function sendEmail(req, context) {
  if (req.method === "OPTIONS") {
    return optionsResponse();
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, message: "Method not allowed" }, { status: 405 });
  }

  try {
    const form = await req.formData();
    if (String(form.get("website") || "").trim()) {
      return jsonResponse({ success: false, message: "Spam detected" }, { status: 400 });
    }

    const name = String(form.get("name") || "").trim();
    const email = String(form.get("email") || "").trim();
    const phone = String(form.get("phone") || "").trim();
    const message = String(form.get("message") || "").trim();

    if (!name || !email || !message) {
      return jsonResponse({ success: false, message: "Please fill in all required fields" }, { status: 400 });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return jsonResponse({ success: false, message: "Please enter a valid email address" }, { status: 400 });
    }

    const submission = {
      id: `contact_${randomUUID()}`,
      name: escapeHtml(name),
      email: escapeHtml(email),
      phone: escapeHtml(phone),
      message: escapeHtml(message),
      createdAt: new Date().toISOString(),
      ip: getClientIp(req, context),
      source: "hbcsanjuan.com",
    };

    const store = getStore({
      name: CONTACT_STORE_NAME,
      consistency: "strong",
    });
    await store.setJSON(`${submission.createdAt}-${submission.id}.json`, submission);
    await forwardWebhook(submission);

    return jsonResponse({
      success: true,
      message: "Thank you! Your message has been sent successfully.",
    });
  } catch (error) {
    console.error("Contact submission error:", error);
    return jsonResponse(
      {
        success: false,
        message: "Sorry, there was an error sending your message. Please try again or call us directly.",
      },
      { status: 500 },
    );
  }
}

async function forwardWebhook(submission) {
  const webhookUrl = process.env.CONTACT_WEBHOOK_URL;
  if (!webhookUrl) {
    return;
  }

  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(submission),
  });

  if (!response.ok) {
    throw new Error(`Contact webhook failed with ${response.status}`);
  }
}
