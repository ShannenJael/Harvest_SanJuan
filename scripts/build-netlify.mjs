import { cp, mkdir, opendir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const dist = path.join(root, "dist");

const rootFiles = ["index.html", "manifest.json", "sw.js"];
const publicDirectories = ["css", "js", "images", "pages"];
const dataFiles = ["calendar-events.json", "missionary-letter.json", "missionary-letters.json"];
const textExtensions = new Set([".html", ".js", ".css", ".json", ".txt", ".webmanifest", ".xml"]);

await rm(dist, { force: true, recursive: true });
await mkdir(dist, { recursive: true });

for (const file of rootFiles) {
  await copyIfExists(path.join(root, file), path.join(dist, file));
}

for (const directory of publicDirectories) {
  await copyIfExists(path.join(root, directory), path.join(dist, directory), {
    filter: publicFileFilter,
    recursive: true,
  });
}

await mkdir(path.join(dist, "data"), { recursive: true });
for (const file of dataFiles) {
  await copyIfExists(path.join(root, "data", file), path.join(dist, "data", file));
}

await rewriteTextFiles(dist);
await patchUshersRedirect();

console.log(`Netlify build prepared ${path.relative(root, dist) || dist}`);

async function copyIfExists(from, to, options = {}) {
  try {
    await cp(from, to, options);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}

function publicFileFilter(source) {
  const basename = path.basename(source);
  const extension = path.extname(source).toLowerCase();

  if (basename === ".DS_Store" || basename === "Thumbs.db") {
    return false;
  }

  return extension !== ".php";
}

async function rewriteTextFiles(directory) {
  const entries = await Array.fromAsync(await opendir(directory));

  for (const entry of entries) {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await rewriteTextFiles(filePath);
      continue;
    }

    if (!textExtensions.has(path.extname(entry.name).toLowerCase())) {
      continue;
    }

    const original = await readFile(filePath, "utf8");
    const updated = original
      .replaceAll("../php/media-handler.php", "/.netlify/functions/media-handler")
      .replaceAll("../php/missions-handler.php", "/.netlify/functions/missions-handler")
      .replaceAll("../php/youtube-proxy.php", "/.netlify/functions/youtube-proxy")
      .replaceAll("php/media-handler.php", "/.netlify/functions/media-handler")
      .replaceAll("php/missions-handler.php", "/.netlify/functions/missions-handler")
      .replaceAll("php/youtube-proxy.php", "/.netlify/functions/youtube-proxy")
      .replaceAll("send-email.php", "/.netlify/functions/send-email")
      .replaceAll("ushers-help.php", "ushers-help.html")
      .replaceAll("visit-new-movers.php", "visit-new-movers.html")
      .replaceAll("visiting-volunteers.php", "visiting-volunteers.html");

    if (updated !== original) {
      await writeFile(filePath, updated);
    }
  }
}

async function patchUshersRedirect() {
  const ushersPage = path.join(dist, "pages", "ushers-help.html");
  try {
    const html = await readFile(ushersPage, "utf8");
    const updated = html.replaceAll("ushers-help.html", "ushers-help-content.html");
    if (updated !== html) {
      await writeFile(ushersPage, updated);
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}
