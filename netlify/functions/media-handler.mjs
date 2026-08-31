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
import { escapeHtml, getClientIp, jsonResponse, optionsResponse, parseJson } from "./lib/http.mjs";

const MEDIA_STORE_NAME = process.env.MEDIA_STORE_NAME || "hbc-media-library";
const VISITATION_STORE_NAME = process.env.VISITATION_STORE_NAME || "hbc-visitation";
const MEDIA_SESSION_TTL_MS = Number(process.env.MEDIA_SESSION_TTL_MS || 60 * 60 * 1000);
const MAX_FILE_SIZE = Number(process.env.MEDIA_MAX_FILE_SIZE || 50 * 1024 * 1024);
const FOLDER_MARKER = ".folder";

const MEDIA_ACTIONS_REQUIRING_AUTH = new Set([
  "list",
  "upload",
  "createFolder",
  "deleteFolder",
  "listAllFolders",
  "delete",
  "move",
  "visitation_list",
  "visitation_pdf_save",
]);

const ALLOWED_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "svg",
  "bmp",
  "tiff",
  "heic",
  "mp4",
  "mov",
  "avi",
  "wmv",
  "webm",
  "mkv",
  "mp3",
  "wav",
  "ogg",
  "aac",
  "m4a",
  "pdf",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "xls",
  "xlsx",
  "psd",
  "ai",
  "prproj",
  "aep",
]);

const DEFAULT_FOLDERS = [
  "Worship Services",
  "Worship Services/Sunday Traditional",
  "Worship Services/Sunday Contemporary",
  "Worship Services/Wednesday Services",
  "Worship Services/Special Services",
  "Ministries",
  "Ministries/Children (Kids)",
  "Ministries/Youth (Students)",
  "Ministries/Adults",
  "Ministries/Missions",
  "Ministries/Seniors",
  "Special Events",
  "Special Events/Easter",
  "Special Events/Christmas",
  "Special Events/VBS",
  "Special Events/Baptisms",
  "Special Events/Community Outreach",
  "Staff & Leadership",
  "Staff & Leadership/Headshots",
  "Staff & Leadership/Team Photos",
  "Staff & Leadership/Pastor Media",
  "Facilities",
  "Facilities/Church Grounds",
  "Facilities/Sanctuary",
  "Facilities/Fellowship Hall",
  "Facilities/Classrooms",
  "Facilities/Parking & Exterior",
  "Technical",
  "Technical/High-Resolution (Print)",
  "Technical/Web-Optimized",
  "Technical/Public-Ready",
  "Technical/Working Files",
];

export default async function mediaHandler(req, context) {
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

    if (MEDIA_ACTIONS_REQUIRING_AUTH.has(action)) {
      const session = verifySessionToken(sessionTokenFrom(req, form), {
        secret: getSessionSecret("MEDIA"),
      });

      if (!session) {
        return jsonResponse({ success: false, message: "Session expired. Please log in again." }, { status: 401 });
      }
    }

    switch (action) {
      case "list":
        return handleList(form);
      case "upload":
        return handleUpload(form);
      case "createFolder":
        return handleCreateFolder(form);
      case "deleteFolder":
        return handleDeleteFolder(form);
      case "listAllFolders":
        return handleListAllFolders();
      case "delete":
        return handleDelete(form);
      case "move":
        return handleMove(form);
      case "visitation_save":
        return handleVisitationSave(form, req, context);
      case "visitation_list":
        return handleVisitationList(form);
      case "visitation_pdf_save":
        return handleVisitationPdfSave(form);
      default:
        return jsonResponse({ success: false, message: "Invalid action" }, { status: 400 });
    }
  } catch (error) {
    console.error("Media handler error:", error);
    return jsonResponse({ success: false, message: "Server error. Please try again." }, { status: 500 });
  }
}

async function handleGet(req) {
  const url = new URL(req.url);
  const key = normalizeExistingKey(url.searchParams.get("file"));

  if (!key) {
    return jsonResponse({ success: false, message: "Missing file" }, { status: 400 });
  }

  const store = getMediaStore();
  const entry = await store.getWithMetadata(key, {
    consistency: "strong",
    type: "arrayBuffer",
  });

  if (!entry || isFolderMarker(key)) {
    return jsonResponse({ success: false, message: "File not found" }, { status: 404 });
  }

  const filename = basename(key);
  const contentType = entry.metadata?.type || mimeTypeFor(filename);

  return new Response(entry.data, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300",
      "Content-Disposition": `inline; filename="${filename.replaceAll('"', "")}"`,
      "Content-Type": contentType,
    },
  });
}

function handleLogin(form) {
  const users = getUsersFromEnv("MEDIA_USERS_JSON");
  if (!hasConfiguredUsers(users)) {
    return jsonResponse(
      { success: false, message: "Media credentials are not configured." },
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
      secret: getSessionSecret("MEDIA"),
      ttlMs: MEDIA_SESSION_TTL_MS,
    }),
    expiresIn: MEDIA_SESSION_TTL_MS,
  });
}

async function handleList(form) {
  const store = getMediaStore();
  await ensureDefaultFolders(store);

  const currentPath = sanitizePath(form.get("path"));
  const prefix = currentPath ? `${currentPath}/` : undefined;
  const { blobs = [], directories = [] } = await store.list({
    directories: true,
    prefix,
  });

  const folders = [...new Set(directories.map((directory) => visibleDirectoryName(directory, prefix)).filter(Boolean))]
    .sort(alphaSort);

  const files = (
    await Promise.all(
      blobs
        .filter(({ key }) => !isFolderMarker(key))
        .map(({ key }) => mediaFileDescriptor(store, key)),
    )
  ).sort((a, b) => alphaSort(a.name, b.name));

  return jsonResponse({
    success: true,
    folders,
    files,
    currentPath,
  });
}

async function handleUpload(form) {
  const store = getMediaStore();
  const currentPath = sanitizePath(form.get("path"));
  const file = form.get("file");

  if (!isUploadFile(file)) {
    return jsonResponse({ success: false, message: "No file uploaded" }, { status: 400 });
  }

  if (file.size > MAX_FILE_SIZE) {
    return jsonResponse({ success: false, message: "File exceeds maximum size of 50MB" }, { status: 413 });
  }

  const extension = extensionFor(file.name);
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    return jsonResponse({ success: false, message: `File type not allowed: ${extension}` }, { status: 400 });
  }

  const safeName = sanitizeFilename(file.name);
  const key = await uniqueKey(store, currentPath, safeName);
  const now = new Date();

  await store.set(key, file, {
    metadata: {
      name: basename(key),
      originalName: file.name,
      size: file.size,
      type: file.type || mimeTypeFor(file.name),
      uploadedAt: now.toISOString(),
      modified: Math.floor(now.getTime() / 1000),
    },
  });

  return jsonResponse({
    success: true,
    message: "File uploaded successfully",
    filename: basename(key),
  });
}

async function handleCreateFolder(form) {
  const store = getMediaStore();
  const currentPath = sanitizePath(form.get("path"));
  const name = sanitizeFolderName(form.get("name"));

  if (!name) {
    return jsonResponse({ success: false, message: "Folder name is required" }, { status: 400 });
  }

  const folderPath = joinPath(currentPath, name);
  const markerKey = folderMarkerKey(folderPath);
  if (await blobExists(store, markerKey)) {
    return jsonResponse({ success: false, message: "Folder already exists" }, { status: 409 });
  }

  await store.set(markerKey, "", {
    metadata: {
      kind: "folder",
      path: folderPath,
      createdAt: new Date().toISOString(),
    },
  });

  return jsonResponse({ success: true, message: "Folder created successfully" });
}

async function handleDeleteFolder(form) {
  const store = getMediaStore();
  const folderPath = sanitizePath(form.get("path"));

  if (!folderPath) {
    return jsonResponse({ success: false, message: "Folder path is required" }, { status: 400 });
  }

  const prefix = `${folderPath}/`;
  const { blobs = [] } = await store.list({ prefix });

  if (!blobs.length) {
    return jsonResponse({ success: false, message: "Folder not found" }, { status: 404 });
  }

  await Promise.all(blobs.map(({ key }) => store.delete(key)));
  return jsonResponse({ success: true, message: "Folder deleted successfully" });
}

async function handleListAllFolders() {
  const store = getMediaStore();
  await ensureDefaultFolders(store);

  const folders = new Set(DEFAULT_FOLDERS);
  const { blobs = [] } = await store.list();

  for (const { key } of blobs) {
    const parentPaths = isFolderMarker(key)
      ? [key.slice(0, -`/${FOLDER_MARKER}`.length)]
      : parentDirectories(key);

    for (const path of parentPaths) {
      if (path) {
        folders.add(path);
      }
    }
  }

  return jsonResponse({
    success: true,
    folders: [...folders].sort(alphaSort),
  });
}

async function handleDelete(form) {
  const store = getMediaStore();
  const currentPath = sanitizePath(form.get("path"));
  const file = sanitizeFilename(form.get("file"));

  if (!file) {
    return jsonResponse({ success: false, message: "File name is required" }, { status: 400 });
  }

  const key = joinPath(currentPath, file);
  if (!(await blobExists(store, key))) {
    return jsonResponse({ success: false, message: "File not found" }, { status: 404 });
  }

  await store.delete(key);
  return jsonResponse({ success: true, message: "File deleted successfully" });
}

async function handleMove(form) {
  const store = getMediaStore();
  const fromPath = sanitizePath(form.get("fromPath"));
  const toPath = sanitizePath(form.get("toPath"));
  const file = sanitizeFilename(form.get("file"));

  if (!file) {
    return jsonResponse({ success: false, message: "File name is required" }, { status: 400 });
  }

  const fromKey = joinPath(fromPath, file);
  const source = await store.getWithMetadata(fromKey, {
    consistency: "strong",
    type: "arrayBuffer",
  });

  if (!source || isFolderMarker(fromKey)) {
    return jsonResponse({ success: false, message: "File not found" }, { status: 404 });
  }

  const toKey = await uniqueKey(store, toPath, file);
  await store.set(toKey, source.data, {
    metadata: {
      ...(source.metadata || {}),
      name: basename(toKey),
      movedAt: new Date().toISOString(),
    },
  });
  await store.delete(fromKey);

  return jsonResponse({ success: true, message: "File moved successfully" });
}

async function handleVisitationSave(form, req, context) {
  const store = getVisitationStore();
  const data = await readJsonBlob(store, "cards.json", { cards: [] });
  const card = {
    id: `vc_${randomUUID()}`,
    personName: sanitizeVisitationInput(form.get("personName")),
    address: sanitizeVisitationInput(form.get("address")),
    distance: sanitizeVisitationInput(form.get("distance")),
    q1Where: sanitizeVisitationInput(form.get("q1Where")),
    q2SavedBaptized: sanitizeVisitationInput(form.get("q2SavedBaptized")),
    q3NeedRide: sanitizeVisitationInput(form.get("q3NeedRide")),
    q4FollowUp: sanitizeVisitationInput(form.get("q4FollowUp")),
    status: parseJson(String(form.get("status") || "[]"), []).map(sanitizeVisitationInput),
    age: sanitizeVisitationInput(form.get("age")),
    children: sanitizeVisitationInput(form.get("children")),
    comments: sanitizeVisitationInput(form.get("comments")),
    visitorName: sanitizeVisitationInput(form.get("visitorName")),
    timestamp: new Date().toISOString(),
    ip: getClientIp(req, context),
  };

  if (!card.personName || !card.address || !card.visitorName) {
    return jsonResponse(
      { success: false, message: "Name, address, and your name are required." },
      { status: 400 },
    );
  }

  data.cards = Array.isArray(data.cards) ? data.cards : [];
  data.cards.push(card);
  await store.setJSON("cards.json", data);

  return jsonResponse({
    success: true,
    message: "Visitation card saved successfully.",
    id: card.id,
  });
}

async function handleVisitationList(form) {
  const store = getVisitationStore();
  const data = await readJsonBlob(store, "cards.json", { cards: [] });
  const period = String(form.get("period") || "all");
  const startDate = String(form.get("startDate") || "");
  const endDate = String(form.get("endDate") || "");
  const cards = Array.isArray(data.cards) ? data.cards : [];

  const filteredCards = cards
    .filter((card) => cardWithinPeriod(card, period, startDate, endDate))
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  return jsonResponse({
    success: true,
    cards: filteredCards,
    total: filteredCards.length,
  });
}

async function handleVisitationPdfSave(form) {
  const store = getVisitationStore();
  const file = form.get("file");

  if (!isUploadFile(file)) {
    return jsonResponse({ success: false, message: "No PDF uploaded." }, { status: 400 });
  }

  if (extensionFor(file.name) !== "pdf") {
    return jsonResponse({ success: false, message: "Only PDF files are allowed." }, { status: 400 });
  }

  const safeName = sanitizeFilename(file.name);
  const key = await uniqueKey(store, "pdfs", safeName);
  await store.set(key, file, {
    metadata: {
      name: basename(key),
      originalName: file.name,
      size: file.size,
      type: "application/pdf",
      uploadedAt: new Date().toISOString(),
    },
  });

  return jsonResponse({
    success: true,
    message: "PDF saved.",
    path: basename(key),
  });
}

function getMediaStore() {
  return getStore({
    name: MEDIA_STORE_NAME,
    consistency: "strong",
  });
}

function getVisitationStore() {
  return getStore({
    name: VISITATION_STORE_NAME,
    consistency: "strong",
  });
}

async function ensureDefaultFolders(store) {
  await Promise.all(
    DEFAULT_FOLDERS.map((folder) =>
      store.set(folderMarkerKey(folder), "", {
        metadata: {
          kind: "folder",
          path: folder,
        },
        onlyIfNew: true,
      }),
    ),
  );
}

async function mediaFileDescriptor(store, key) {
  const entry = await store.getMetadata(key, { consistency: "strong" });
  const metadata = entry?.metadata || {};
  const modified = Number(metadata.modified) || Math.floor(Date.parse(metadata.uploadedAt || 0) / 1000) || 0;

  return {
    name: basename(key),
    size: Number(metadata.size) || 0,
    url: `/.netlify/functions/media-handler?file=${encodeURIComponent(key)}`,
    modified,
  };
}

async function uniqueKey(store, currentPath, filename) {
  const extension = extensionFor(filename);
  const baseName = filename.slice(0, filename.length - extension.length - 1) || "file";
  let candidate = joinPath(currentPath, filename);
  let counter = 1;

  while (await blobExists(store, candidate)) {
    candidate = joinPath(currentPath, `${baseName}_${counter}.${extension}`);
    counter += 1;
  }

  return candidate;
}

async function blobExists(store, key) {
  const entry = await store.getMetadata(key, { consistency: "strong" });
  return entry !== null;
}

async function readJsonBlob(store, key, fallback) {
  const data = await store.get(key, {
    consistency: "strong",
    type: "json",
  });

  return data || fallback;
}

function cardWithinPeriod(card, period, startDate, endDate) {
  const cardDate = new Date(card.timestamp);
  if (Number.isNaN(cardDate.getTime())) {
    return false;
  }

  const now = new Date();
  switch (period) {
    case "week": {
      const weekStart = new Date(now);
      weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
      weekStart.setHours(0, 0, 0, 0);
      return cardDate >= weekStart;
    }
    case "month":
      return cardDate >= new Date(now.getFullYear(), now.getMonth(), 1);
    case "year":
      return cardDate >= new Date(now.getFullYear(), 0, 1);
    case "custom": {
      if (!startDate || !endDate) {
        return true;
      }
      const start = new Date(`${startDate}T00:00:00`);
      const end = new Date(`${endDate}T23:59:59`);
      return cardDate >= start && cardDate <= end;
    }
    default:
      return true;
  }
}

function sanitizeVisitationInput(value) {
  return escapeHtml(String(value ?? "").trim());
}

function visibleDirectoryName(directory, prefix = "") {
  const relative = prefix && directory.startsWith(prefix) ? directory.slice(prefix.length) : directory;
  return relative.split("/").filter(Boolean).at(-1) || "";
}

function isUploadFile(file) {
  return file && typeof file.name === "string" && typeof file.size === "number" && typeof file.arrayBuffer === "function";
}

function sanitizePath(value) {
  return String(value ?? "")
    .replaceAll("\\", "/")
    .split("/")
    .map(sanitizeFolderName)
    .filter(Boolean)
    .join("/");
}

function sanitizeFolderName(value) {
  return String(value ?? "")
    .replace(/[^\w\s\-()&]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function sanitizeFilename(value) {
  const rawName = basename(String(value ?? ""));
  const extension = extensionFor(rawName);
  const baseName = rawName
    .slice(0, extension ? -(extension.length + 1) : undefined)
    .replace(/[^a-zA-Z0-9\-_\s()&]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 100);

  return extension ? `${baseName || `file-${Date.now()}`}.${extension}` : baseName;
}

function normalizeExistingKey(value) {
  const key = String(value ?? "").replaceAll("\\", "/").replace(/^\/+/, "");
  if (!key || key.includes("\0") || key.split("/").some((part) => part === "..")) {
    return "";
  }

  return key;
}

function extensionFor(filename) {
  const extension = basename(String(filename ?? "")).split(".").pop() || "";
  return extension.toLowerCase();
}

function basename(value) {
  return String(value ?? "").replaceAll("\\", "/").split("/").filter(Boolean).at(-1) || "";
}

function joinPath(...parts) {
  return parts
    .map((part) => String(part ?? "").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
}

function folderMarkerKey(folderPath) {
  return `${folderPath}/${FOLDER_MARKER}`;
}

function isFolderMarker(key) {
  return key.endsWith(`/${FOLDER_MARKER}`);
}

function parentDirectories(key) {
  const parts = key.split("/");
  const parents = [];
  for (let index = 1; index < parts.length; index += 1) {
    parents.push(parts.slice(0, index).join("/"));
  }
  return parents;
}

function alphaSort(left, right) {
  return left.localeCompare(right, undefined, { sensitivity: "base" });
}

function mimeTypeFor(filename) {
  const extension = extensionFor(filename);
  const types = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    bmp: "image/bmp",
    tiff: "image/tiff",
    heic: "image/heic",
    mp4: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };

  return types[extension] || "application/octet-stream";
}
