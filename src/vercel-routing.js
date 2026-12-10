const VERCEL_PATH_QUERY = "__vercel_path";

function restoreVercelRoute(requestUrl) {
  const url = new URL(requestUrl, "http://localhost");
  const originalPath = url.searchParams.get(VERCEL_PATH_QUERY);
  if (
    !originalPath ||
    !originalPath.startsWith("/") ||
    originalPath.startsWith("//")
  )
    return requestUrl;

  url.searchParams.delete(VERCEL_PATH_QUERY);
  const query = url.searchParams.toString();
  return `${originalPath}${query ? `?${query}` : ""}`;
}

module.exports = { restoreVercelRoute };
