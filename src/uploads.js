const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { UPLOAD_DIR } = require("./config");
const { clean } = require("./security");

const extensions = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
};

const uploadPath = (name, visibility = "public") =>
  path.join(UPLOAD_DIR, visibility, name);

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

function saveUpload(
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
  const directory = path.join(UPLOAD_DIR, visibility);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(uploadPath(storageName, visibility), buffer, { flag: "wx" });

  try {
    db.prepare(
      `
      INSERT INTO uploads(id,event_id,organization_id,visibility,storage_name,original_name,mime_type)
      VALUES(?,?,?,?,?,?,?)
    `,
    ).run(
      fileId,
      eventId,
      organizationId,
      visibility,
      storageName,
      clean(name, 150) || "upload",
      mimeType,
    );
  } catch (error) {
    fs.rmSync(uploadPath(storageName, visibility), { force: true });
    throw error;
  }

  return { fileId, storageName, mimeType, name: clean(name, 150) || "upload" };
}

function safeMediaUrl(db, value, organizationId = null) {
  const cleaned = clean(value, 1000);
  if (!cleaned) return "";

  const uploaded = cleaned.match(
    /^\/uploads\/([\da-f-]{36}\.(?:png|jpg|webp|gif))$/i,
  );
  if (uploaded) {
    const file = db
      .prepare(
        `
      SELECT id FROM uploads
      WHERE storage_name=? AND visibility='public'
        AND (? IS NULL OR organization_id=?)
    `,
      )
      .get(uploaded[1], organizationId, organizationId);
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

module.exports = { uploadPath, parseDataUrl, saveUpload, safeMediaUrl };
