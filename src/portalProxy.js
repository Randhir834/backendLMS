const http = require('node:http');
const { pipeline } = require('node:stream');
const { portalPorts, portalRoute } = require('../../deployment/routes.cjs');

function portalProxy(req, res) {
  const { portal, url } = portalRoute(req.originalUrl);
  const upstream = http.request({
    hostname: '127.0.0.1',
    port: portalPorts[portal],
    method: req.method,
    path: url,
    headers: req.headers,
  }, (response) => {
    res.writeHead(response.statusCode, response.headers);
    pipeline(response, res, () => {});
  });
  upstream.setTimeout(30000, () => upstream.destroy());
  upstream.on('error', () => {
    if (!res.headersSent) res.status(503).send('Portal temporarily unavailable');
    else res.destroy();
  });
  res.on('close', () => upstream.destroy());
  pipeline(req, upstream, () => {});
}

module.exports = { portalProxy };
