const crypto = require("node:crypto");

const clean = (value, maxLength = 5000) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, maxLength);

const safeEmail = (value) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());

const hashPassword = (
  password,
  salt = crypto.randomBytes(16).toString("hex"),
) => ({
  salt,
  hash: crypto.pbkdf2Sync(password, salt, 210000, 32, "sha256").toString("hex"),
});

const verifyPassword = (password, stored) => {
  const [salt, expectedHex] = String(stored || "").split(":");
  if (!salt || !/^[\da-f]{64}$/i.test(expectedHex || "")) return false;
  const actual = hashPassword(password, salt).hash;
  return crypto.timingSafeEqual(
    Buffer.from(actual, "hex"),
    Buffer.from(expectedHex, "hex"),
  );
};

const makeSlug = (name) =>
  clean(name, 80)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 55) || "event";

const asJson = (value, fallback) => {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const sha256 = (value) =>
  crypto.createHash("sha256").update(value).digest("hex");

module.exports = {
  clean,
  safeEmail,
  hashPassword,
  verifyPassword,
  makeSlug,
  asJson,
  sha256,
};
