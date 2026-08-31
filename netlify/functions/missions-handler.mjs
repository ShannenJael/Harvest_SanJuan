import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
import { escapeHtml, jsonResponse, optionsResponse, parseJson } from "./lib/http.mjs";

const MISSIONS_STORE_NAME = process.env.MISSIONS_STORE_NAME || "hbc-missions";
const MISSIONS_SESSION_TTL_MS = Number(process.env.MISSIONS_SESSION_TTL_MS || 30 * 60 * 1000);
const CURRENT_KEY = "missionary-letter.json";
const ARCHIVE_KEY = "missionary-letters.json";
const LETTER_FILE_PREFIX = "letters";
const ALLOWED_LETTER_EXTENSIONS = new Set(["pdf", "doc", "docx"]);

export default async function missionsHandler(req) {
  if (req.method === "OPTIONS") {
    return optionsResponse();
  }

  try {
    if (req.method === "GET") {
      return handleGet(req);
    }

    if (req.method !== "POST") {
      return jsonResponse({ success: false, message: "Invalid request method" }, { status: 405 });
    }

    const form = await req.formData();
    const action = String(form.get("action") || "");

    if (action === "login") {
      return handleLogin(form);
    }

    const session = verifySessionToken(sessionTokenFrom(req, form), {
      secret: getSessionSecret("MISSIONS"),
    });
    if (!session) {
      return jsonResponse({ success: false, message: "Session expired. Please log in again." }, { status: 401 });
    }

    switch (action) {
      case "save":
        return handleSave(form);
      case "archive_add":
        return handleArchiveAdd(form);
      case "archive_delete":
        return handleArchiveDelete(form);
      default:
        return jsonResponse({ success: false, message: "Invalid action" }, { status: 400 });
    }
  } catch (error) {
    if (error.response) {
      return error.response;
    }

    console.error("Missions handler error:", error);
    return jsonResponse({ success: false, message: "Server error. Please try again." }, { status: 500 });
  }
}

async function handleGet(req) {
  const url = new URL(req.url);
  const fileKey = normalizeBlobKey(url.searchParams.get("file"));
  const store = getMissionsStore();

  if (fileKey) {
    if (!fileKey.startsWith(`${LETTER_FILE_PREFIX}/`)) {
      return jsonResponse({ success: false, message: "File not found" }, { status: 404 });
    }

    const entry = await store.getWithMetadata(fileKey, {
      consistency: "strong",
      type: "arrayBuffer",
    });

    if (!entry) {
      return jsonResponse({ success: false, message: "File not found" }, { status: 404 });
    }

    const filename = basename(fileKey);
    return new Response(entry.data, {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=300",
        "Content-Disposition": `inline; filename="${filename.replaceAll('"', "")}"`,
        "Content-Type": entry.metadata?.type || mimeTypeFor(filename),
      },
    });
  }

  const action = url.searchParams.get("action") || url.searchParams.get("resource") || "current";
  if (action === "archive") {
    return jsonResponse(await readArchive(store));
  }

  return jsonResponse(await readCurrentLetter(store));
}

function handleLogin(form) {
  const users = getUsersFromEnv("MISSIONS_USERS_JSON", "MEDIA_USERS_JSON");
  if (!hasConfiguredUsers(users)) {
    return jsonResponse(
      { success: false, message: "Missions credentials are not configured." },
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
      secret: getSessionSecret("MISSIONS"),
      ttlMs: MISSIONS_SESSION_TTL_MS,
    }),
    expiresIn: MISSIONS_SESSION_TTL_MS,
  });
}

async function handleSave(form) {
  const store = getMissionsStore();
  const letterData = parseJson(String(form.get("data") || ""), null);

  if (!letterData) {
    return jsonResponse({ success: false, message: "Invalid data format" }, { status: 400 });
  }

  const sanitized = sanitizeLetter(letterData);
  if (!sanitized.missionaryName || !sanitized.location || !sanitized.date) {
    return jsonResponse(
      { success: false, message: "Missionary name, location, and date are required." },
      { status: 400 },
    );
  }

  const upload = await saveLetterUpload(store, form.get("letterPdf"), "missionary-letter");
  if (upload) {
    Object.assign(sanitized, upload);
  }

  if (!sanitized.content && !sanitized.pdfFile) {
    return jsonResponse(
      { success: false, message: "Please provide letter content or upload a PDF." },
      { status: 400 },
    );
  }

  sanitized.lastUpdated = new Date().toISOString();
  await store.setJSON(CURRENT_KEY, sanitized);
  await prependArchiveEntry(store, sanitized, 50);

  return jsonResponse({
    success: true,
    message: "Letter saved successfully",
    data: withLetterUrl(sanitized),
  });
}

async function handleArchiveAdd(form) {
  const store = getMissionsStore();
  const letterData = parseJson(String(form.get("data") || ""), null);

  if (!letterData) {
    return jsonResponse({ success: false, message: "Invalid data format" }, { status: 400 });
  }

  const sanitized = sanitizeLetter(letterData);
  if (!sanitized.missionaryName || !sanitized.date) {
    return jsonResponse(
      { success: false, message: "Missionary name and date are required." },
      { status: 400 },
    );
  }

  const upload = await saveLetterUpload(store, form.get("letterPdf"), "archive-letter");
  if (upload) {
    Object.assign(sanitized, upload);
  }

  if (!sanitized.content && !sanitized.pdfFile) {
    return jsonResponse(
      { success: false, message: "Please provide letter content or upload a PDF." },
      { status: 400 },
    );
  }

  sanitized.lastUpdated = new Date().toISOString();
  await prependArchiveEntry(store, sanitized, 100);
  return jsonResponse({ success: true, message: "Letter added to archive." });
}

async function handleArchiveDelete(form) {
  const store = getMissionsStore();
  const index = Number(form.get("index"));

  if (!Number.isInteger(index) || index < 0) {
    return jsonResponse({ success: false, message: "Invalid index" }, { status: 400 });
  }

  const archive = await readArchive(store);
  if (index >= archive.letters.length) {
    return jsonResponse({ success: false, message: "Letter not found" }, { status: 404 });
  }

  archive.letters.splice(index, 1);
  await store.setJSON(ARCHIVE_KEY, archive);
  return jsonResponse({ success: true, message: "Letter removed from archive." });
}

async function prependArchiveEntry(store, letterData, maxEntries) {
  const archive = await readArchive(store);
  archive.letters.unshift({
    missionaryName: letterData.missionaryName || "",
    location: letterData.location || "",
    date: letterData.date || "",
    lastUpdated: letterData.lastUpdated || new Date().toISOString(),
    pdfFile: letterData.pdfFile || "",
    pdfKey: letterData.pdfKey || "",
    content: letterData.content || "",
  });
  archive.letters = archive.letters.slice(0, maxEntries);
  await store.setJSON(ARCHIVE_KEY, archive);
}

async function saveLetterUpload(store, file, prefix) {
  if (!isUploadFile(file)) {
    return null;
  }

  const extension = extensionFor(file.name);
  if (!ALLOWED_LETTER_EXTENSIONS.has(extension)) {
    throwJson("Only PDF or Word files are allowed.", 400);
  }

  const filename = `${prefix}-${timestampForFilename()}.${extension}`;
  const key = `${LETTER_FILE_PREFIX}/${filename}`;

  await store.set(key, file, {
    metadata: {
      name: filename,
      originalName: file.name,
      size: file.size,
      type: file.type || mimeTypeFor(filename),
      uploadedAt: new Date().toISOString(),
    },
  });

  return {
    pdfFile: filename,
    pdfKey: key,
    pdfUrl: fileUrl(key),
  };
}

async function readCurrentLetter(store) {
  const blobData = await store.get(CURRENT_KEY, {
    consistency: "strong",
    type: "json",
  });

  return withLetterUrl(blobData || (await readStaticJson(CURRENT_KEY, {})));
}

async function readArchive(store) {
  const blobData = await store.get(ARCHIVE_KEY, {
    consistency: "strong",
    type: "json",
  });
  const archive = blobData || (await readStaticJson(ARCHIVE_KEY, { letters: [] }));

  return {
    letters: Array.isArray(archive.letters) ? archive.letters.map(withLetterUrl) : [],
  };
}

async function readStaticJson(filename, fallback) {
  const localDirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(process.cwd(), "data", filename),
    path.join(localDirname, "..", "..", "data", filename),
  ];

  for (const candidate of candidates) {
    try {
      return JSON.parse(await readFile(candidate, "utf8"));
    } catch {
      // Try the next likely function-bundle location.
    }
  }

  return fallback;
}

function getMissionsStore() {
  return getStore({
    name: MISSIONS_STORE_NAME,
    consistency: "strong",
  });
}

function sanitizeLetter(letterData) {
  return {
    missionaryName: escapeHtml(letterData.missionaryName || ""),
    location: escapeHtml(letterData.location || ""),
    date: escapeHtml(letterData.date || ""),
    content: escapeHtml(letterData.content || ""),
    pdfFile: letterData.pdfFile ? sanitizeFilename(letterData.pdfFile) : "",
    pdfKey: normalizeBlobKey(letterData.pdfKey || ""),
  };
}

function withLetterUrl(letter) {
  if (!letter || typeof letter !== "object") {
    return letter;
  }

  const pdfKey = normalizeBlobKey(letter.pdfKey || "");
  if (pdfKey) {
    return {
      ...letter,
      pdfUrl: fileUrl(pdfKey),
    };
  }

  if (letter.pdfFile) {
    return {
      ...letter,
      pdfUrl: `/data/${encodeURIComponent(letter.pdfFile)}`,
    };
  }

  return letter;
}

function throwJson(message, status) {
  const error = new Error(message);
  error.response = jsonResponse({ success: false, message }, { status });
  throw error;
}

function isUploadFile(file) {
  return file && typeof file.name === "string" && typeof file.size === "number" && typeof file.arrayBuffer === "function";
}

function sanitizeFilename(value) {
  const rawName = basename(String(value ?? ""));
  const extension = extensionFor(rawName);
  const baseName = rawName
    .slice(0, extension ? -(extension.length + 1) : undefined)
    .replace(/[^a-zA-Z0-9\-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 100);

  return extension ? `${baseName || `file-${randomUUID()}`}.${extension}` : baseName;
}

function normalizeBlobKey(value) {
  const key = String(value ?? "").replaceAll("\\", "/").replace(/^\/+/, "");
  if (!key || key.includes("\0") || key.split("/").some((part) => part === "..")) {
    return "";
  }

  return key;
}

function basename(value) {
  return String(value ?? "").replaceAll("\\", "/").split("/").filter(Boolean).at(-1) || "";
}

function extensionFor(filename) {
  return basename(filename).split(".").pop().toLowerCase();
}

function timestampForFilename() {
  return new Date().toISOString().replace(/\D/g, "").slice(0, 14);
}

function fileUrl(key) {
  return `/.netlify/functions/missions-handler?file=${encodeURIComponent(key)}`;
}

function mimeTypeFor(filename) {
  const extension = extensionFor(filename);
  const types = {
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };

  return types[extension] || "application/octet-stream";
}
