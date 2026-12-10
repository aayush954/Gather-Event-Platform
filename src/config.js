const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT || 3000);
const vercelOrigin =
  process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const PUBLIC_BASE_URL = (
  process.env.PUBLIC_BASE_URL ||
  (vercelOrigin
    ? `https://${vercelOrigin.replace(/^https?:\/\//, "")}`
    : `http://localhost:${PORT}`)
).replace(/\/$/, "");
const publicBaseUrl = new URL(PUBLIC_BASE_URL);
if (!["http:", "https:"].includes(publicBaseUrl.protocol))
  throw new Error("PUBLIC_BASE_URL must use HTTP or HTTPS.");
if (
  process.env.NODE_ENV === "production" &&
  publicBaseUrl.protocol !== "https:"
)
  throw new Error("PUBLIC_BASE_URL must use HTTPS in production.");
const DB_PATH = path.resolve(ROOT, process.env.DB_PATH || "data/events.sqlite");
const UPLOAD_DIR = path.resolve(ROOT, process.env.UPLOAD_DIR || "uploads");
const SESSION_DAYS = 7;

if (!process.env.VERCEL) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

module.exports = {
  ROOT,
  PORT,
  PUBLIC_BASE_URL,
  DB_PATH,
  UPLOAD_DIR,
  SESSION_DAYS,
};
