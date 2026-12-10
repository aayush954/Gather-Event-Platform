const buckets = new Map();

function consumeRateLimit(request, key, { limit, windowMs }) {
  const now = Date.now();
  const forwardedIp = process.env.VERCEL
    ? String(request.headers?.["x-real-ip"] || "").trim()
    : "";
  const ip = forwardedIp || request.socket?.remoteAddress || "unknown";
  const bucketKey = `${key}:${ip}`;
  let bucket = buckets.get(bucketKey);
  if (!bucket || bucket.resetAt <= now)
    bucket = { count: 0, resetAt: now + windowMs };
  bucket.count += 1;
  buckets.set(bucketKey, bucket);
  if (buckets.size > 5000) {
    for (const [entry, value] of buckets)
      if (value.resetAt <= now) buckets.delete(entry);
  }
  return bucket.count <= limit
    ? 0
    : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
}

module.exports = { consumeRateLimit };
