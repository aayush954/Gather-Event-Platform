const send = (
  response,
  status,
  body,
  type = "application/json; charset=utf-8",
  headers = {},
) => {
  response.writeHead(status, {
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(
    type.startsWith("application/json") ? JSON.stringify(body) : body,
  );
};

const json = (response, status, body, type, headers) =>
  send(response, status, body, type, headers);

const parseBody = (request, maxBytes = 1_000_000) =>
  new Promise((resolve, reject) => {
    let data = "";
    let tooLarge = false;
    request.on("data", (chunk) => {
      if (tooLarge) return;
      if (data.length + chunk.length > maxBytes) {
        tooLarge = true;
        reject(
          Object.assign(new Error("Request is too large."), { status: 413 }),
        );
        request.resume();
        return;
      }
      data += chunk;
    });
    request.on("end", () => {
      if (tooLarge) return;
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(
          Object.assign(new Error("Invalid JSON request."), { status: 400 }),
        );
      }
    });
    request.on("error", reject);
  });

module.exports = { send, json, parseBody };
