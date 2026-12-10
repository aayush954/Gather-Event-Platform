const server = require("../server");
const { restoreVercelRoute } = require("../src/vercel-routing");

module.exports = (request, response) => {
  request.url = restoreVercelRoute(request.url);
  return server.handler(request, response);
};
