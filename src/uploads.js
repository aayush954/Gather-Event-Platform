const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { UPLOAD_DIR } = require("./config");
const { clean } = require("./security");
const storageUrl = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const storageKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const publicBucket = process.env.SUPABASE_PUBLIC_BUCKET || "event-public";
const privateBucket = process.env.SUPABASE_PRIVATE_BUCKET || "event-private";
const remoteStorage = Boolean(storageUrl && storageKey);

const extensions = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
};

const uploadPath = (name, visibility = "public") =>
  path.join(UPLOAD_DIR, visibility, name);

async function initializeStorage() {
  if (Boolean(storageUrl) !== Boolean(storageKey))
    throw new Error(
      "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured together.",
    );
  if (!remoteStorage) return;
  for (const [bucket, isPublic] of [
    [publicBucket, true],
    [privateBucket, false],
  ]) {
    const existing = await fetch(
      `${storageUrl}/storage/v1/bucket/${encodeURIComponent(bucket)}`,
      {
        headers: {
          Authorization: `Bearer ${storageKey}`,
          apikey: storageKey,
        },
      },
    );
    if (existing.ok) continue;
    const response = await fetch(`${storageUrl}/storage/v1/bucket`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${storageKey}`,
        apikey: storageKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: bucket, name: bucket, public: isPublic }),
    });
    if (!response.ok && response.status !== 409) {
      throw new Error(
        `Could not initialize Supabase storage bucket "${bucket}" (${response.status}).`,
      );
    }
  }
}

async function writeRemoteUpload(bucket, storageName, buffer, mimeType) {
  const response = await fetch(
    `${storageUrl}/storage/v1/object/${bucket}/${encodeURIComponent(storageName)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${storageKey}`,
        apikey: storageKey,
        "Content-Type": mimeType,
        "x-upsert": "false",
      },
      body: buffer,
    },
  );
  if (!response.ok)
    throw Object.assign(
      new Error(`File storage rejected the upload (${response.status}).`),
      { status: 502 },
    );
}

async function removeRemoteUpload(bucket, storageName) {
  const response = await fetch(`${storageUrl}/storage/v1/object/${bucket}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${storageKey}`,
      apikey: storageKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ prefixes: [storageName] }),
  });
  if (!response.ok)
    throw new Error(`Could not remove stored upload (${response.status}).`);
}

async function readUpload(storageName, visibility = "public") {
  if (!remoteStorage) {
    try {
      return fs.readFileSync(uploadPath(storageName, visibility));
    } catch (error) {
      if (error.code === "ENOENT")
        throw Object.assign(new Error("Upload not found."), { status: 404 });
      throw error;
    }
  }
  const bucket = visibility === "private" ? privateBucket : publicBucket;
  const response = await fetch(
    `${storageUrl}/storage/v1/object/${bucket}/${encodeURIComponent(storageName)}`,
    {
      headers: {
        Authorization: `Bearer ${storageKey}`,
        apikey: storageKey,
      },
    },
  );
  if (response.status === 404)
    throw Object.assign(new Error("Upload not found."), { status: 404 });
  if (!response.ok)
    throw Object.assign(
      new Error(`Could not read stored upload (${response.status}).`),
      { status: 502 },
    );
  return Buffer.from(await response.arrayBuffer());
}

function parseDataUrl(value, { imageOnly = false } = {}) {
  const match = String(value || "").match(
    /^data:(image\/(?:png|jpeg|webp|gif)|application\/pdf);base64,([a-z\d+/=]+)$/i,
  );
  if (!match || (imageOnly && !match[1].toLowerCase().startsWith("image/"))) {
    throw Object.assign(new Error("Choose a supported image or PDF file."), {
      status: 400,
    });
  }

  const mimeType = match[1].toLowerCase();
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > 2 * 1024 * 1024) {
    throw Object.assign(new Error("Files must be smaller than 2 MB."), {
      status: 413,
    });
  }

  const signatures = {
    "image/png": buffer
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "image/jpeg": buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255,
    "image/gif": buffer.subarray(0, 3).toString() === "GIF",
    "image/webp":
      buffer.subarray(0, 4).toString() === "RIFF" &&
      buffer.subarray(8, 12).toString() === "WEBP",
    "application/pdf": buffer.subarray(0, 5).toString() === "%PDF-",
  };
  if (!signatures[mimeType]) {
    throw Object.assign(
      new Error("The file content does not match its file type."),
      { status: 400 },
    );
  }

  return { mimeType, buffer };
}

async function saveUpload(
  db,
  {
    data,
    name,
    visibility,
    eventId = null,
    organizationId = null,
    imageOnly = false,
  },
) {
  const { mimeType, buffer } = parseDataUrl(data, { imageOnly });
  const fileId = crypto.randomUUID();
  const storageName = `${fileId}.${extensions[mimeType]}`;
  const bucket = visibility === "private" ? privateBucket : publicBucket;
  if (remoteStorage) {
    await writeRemoteUpload(bucket, storageName, buffer, mimeType);
  } else {
    const directory = path.join(UPLOAD_DIR, visibility);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(uploadPath(storageName, visibility), buffer, {
      flag: "wx",
    });
  }

  try {
    await db
      .prepare(
        `
      INSERT INTO uploads(id,event_id,organization_id,visibility,storage_name,original_name,mime_type)
      VALUES(?,?,?,?,?,?,?)
    `,
      )
      .run(
        fileId,
        eventId,
        organizationId,
        visibility,
        storageName,
        clean(name, 150) || "upload",
        mimeType,
      );
  } catch (error) {
    if (remoteStorage) await removeRemoteUpload(bucket, storageName);
    else fs.rmSync(uploadPath(storageName, visibility), { force: true });
    throw error;
  }

  return {
    fileId,
    storageName,
    mimeType,
    name: clean(name, 150) || "upload",
    url: remoteStorage
      ? `${storageUrl}/storage/v1/object/public/${publicBucket}/${encodeURIComponent(storageName)}`
      : `/uploads/${storageName}`,
  };
}

async function safeMediaUrl(db, value, organizationId = null) {
  const cleaned = clean(value, 1000);
  if (!cleaned) return "";

  const uploaded = cleaned.match(
    /^\/uploads\/([\da-f-]{36}\.(?:png|jpg|webp|gif))$/i,
  );
  if (uploaded) {
    const file = await db
      .prepare(
        `
      SELECT id FROM uploads
      WHERE storage_name=? AND visibility='public'
        AND (organization_id=? OR ?='')
    `,
      )
      .get(uploaded[1], organizationId || "", organizationId || "");
    if (file) return cleaned;
    throw Object.assign(
      new Error("Choose an image uploaded to this workspace."),
      { status: 400 },
    );
  }

  try {
    const parsed = new URL(cleaned);
    if (
      ["http:", "https:"].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password
    ) {
      return parsed.toString();
    }
  } catch {}
  throw Object.assign(
    new Error(
      "Image URLs must use HTTP or HTTPS, or an image uploaded to this workspace.",
    ),
    { status: 400 },
  );
}

module.exports = {
  uploadPath,
  parseDataUrl,
  saveUpload,
  safeMediaUrl,
  initializeStorage,
  readUpload,
};
