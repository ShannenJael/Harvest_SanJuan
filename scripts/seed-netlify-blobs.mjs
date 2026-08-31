import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getStore } from "@netlify/blobs";

const root = process.cwd();
const siteID = process.env.NETLIFY_SITE_ID;
const token = process.env.NETLIFY_AUTH_TOKEN;

if (!siteID || !token) {
  console.error("NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN are required to seed production blobs.");
  process.exit(1);
}

const mediaStore = getStore({
  name: process.env.MEDIA_STORE_NAME || "hbc-media-library",
  siteID,
  token,
  consistency: "strong",
});
const visitationStore = getStore({
  name: process.env.VISITATION_STORE_NAME || "hbc-visitation",
  siteID,
  token,
  consistency: "strong",
});
const missionsStore = getStore({
  name: process.env.MISSIONS_STORE_NAME || "hbc-missions",
  siteID,
  token,
  consistency: "strong",
});
const volunteersStore = getStore({
  name: process.env.VOLUNTEERS_STORE_NAME || "hbc-visitation-volunteers",
  siteID,
  token,
  consistency: "strong",
});

const defaultFolders = [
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

let mediaCount = 0;
await seedDefaultMediaFolders();
mediaCount += await seedMediaDirectory(path.join(root, "data", "media-library"));
await seedJson(visitationStore, "cards.json", path.join(root, "data", "visitation-cards.json"));
await seedJson(missionsStore, "missionary-letter.json", path.join(root, "data", "missionary-letter.json"));
await seedJson(missionsStore, "missionary-letters.json", path.join(root, "data", "missionary-letters.json"));
await seedJson(volunteersStore, "visitation-volunteers.json", path.join(root, "data", "visitation-volunteers.json"));

console.log(`Seeded ${mediaCount} media files into Netlify Blobs.`);

async function seedDefaultMediaFolders() {
  await Promise.all(
    defaultFolders.map((folder) =>
      mediaStore.set(`${folder}/.folder`, "", {
        metadata: {
          kind: "folder",
          path: folder,
        },
        onlyIfNew: true,
      }),
    ),
  );
}

async function seedMediaDirectory(directory, prefix = "") {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") {
      return 0;
    }
    throw error;
  }

  let count = 0;
  for (const entry of entries) {
    const sourcePath = path.join(directory, entry.name);
    const key = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      await mediaStore.set(`${key}/.folder`, "", {
        metadata: {
          kind: "folder",
          path: key,
        },
        onlyIfNew: true,
      });
      count += await seedMediaDirectory(sourcePath, key);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const fileStat = await stat(sourcePath);
    const fileBuffer = await readFile(sourcePath);
    await mediaStore.set(key, fileBuffer.buffer.slice(fileBuffer.byteOffset, fileBuffer.byteOffset + fileBuffer.byteLength), {
      metadata: {
        name: entry.name,
        size: fileStat.size,
        type: mimeTypeFor(entry.name),
        uploadedAt: fileStat.mtime.toISOString(),
        modified: Math.floor(fileStat.mtime.getTime() / 1000),
        migratedFrom: "bluehost",
      },
    });
    count += 1;
  }

  return count;
}

async function seedJson(store, key, sourcePath) {
  try {
    const data = JSON.parse(await readFile(sourcePath, "utf8"));
    await store.setJSON(key, data, {
      metadata: {
        migratedFrom: "bluehost",
        source: path.relative(root, sourcePath).replaceAll("\\", "/"),
      },
    });
    console.log(`Seeded ${key}`);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}

function mimeTypeFor(filename) {
  const extension = filename.split(".").pop().toLowerCase();
  const types = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    heic: "image/heic",
    mp4: "video/mp4",
    mov: "video/quicktime",
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };

  return types[extension] || "application/octet-stream";
}
