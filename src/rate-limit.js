const crypto = require("node:crypto");

function getClientAddress(request) {
  const forwardedIp = process.env.VERCEL
    ? String(request.headers?.["x-real-ip"] || "").trim()
    : "";
  return forwardedIp || request.socket?.remoteAddress || "unknown";
}

function hashBucketKey(request, key) {
  return crypto
    .createHash("sha256")
    .update(`${key}\0${getClientAddress(request)}`)
    .digest("hex");
}

async function consumeRateLimit(database, request, key, { limit, windowMs }) {
  const now = Date.now();
  const bucketKey = hashBucketKey(request, key);
  const bucket = await database.consumeRateLimit(bucketKey, now, windowMs);
  return Number(bucket.count) <= limit
    ? 0
    : Math.max(1, Math.ceil((Number(bucket.reset_at) - now) / 1000));
}

module.exports = { consumeRateLimit, hashBucketKey };
