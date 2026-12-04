// Lets headless Firefox reach the local check stack (responsive audit only).
// Chrome and Edge map the portal hosts with --host-resolver-rules; Firefox has
// no such switch, so the audit points Firefox at this forward proxy instead. It
// takes Firefox's absolute-form requests (GET http://store.workeasy360.com/x),
// sends them to the local edge (scripts/store_domain_check/edge.js) with the
// Host header kept, and drops what would send the browser to https, which the
// plain-http stack cannot serve: "upgrade-insecure-requests" in the page's
// Content-Security-Policy and the Strict-Transport-Security header (Chrome is
// told the same with --unsafely-treat-insecure-origin-as-secure). Any host outside
// *.workeasy360.com is refused, so the browser reaches nothing else.
// No dependency.
//
//   node scripts/responsive_check/firefox-proxy.js <listen port> <edge port>

const http = require("node:http");

const [listen, edge] = process.argv.slice(2).map(Number);

http
  .createServer((req, res) => {
    let target;
    try {
      target = new URL(req.url, `http://${req.headers.host}`);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (target.protocol !== "http:" || !target.hostname.endsWith(".workeasy360.com")) {
      res.writeHead(403, { "content-type": "text/plain" }).end("outside the check stack");
      return;
    }
    const headers = { ...req.headers, host: target.host };
    delete headers["proxy-connection"];
    const upstream = http.request({ host: "127.0.0.1", port: edge, method: req.method, path: target.pathname + target.search, headers }, (answer) => {
      const out = { ...answer.headers };
      const csp = out["content-security-policy"];
      if (csp) out["content-security-policy"] = String(csp).replace(/upgrade-insecure-requests;?\s*/g, "");
      delete out["strict-transport-security"];
      res.writeHead(answer.statusCode ?? 502, out);
      answer.pipe(res);
    });
    upstream.on("error", (err) => {
      if (res.headersSent) return res.destroy(err);
      res.writeHead(502, { "content-type": "text/plain" }).end(String(err));
    });
    req.on("error", () => upstream.destroy());
    res.on("error", () => upstream.destroy());
    req.pipe(upstream);
  })
  // Anything over TLS (CONNECT) is outside the check: refuse it.
  .on("connect", (_req, socket) => socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"))
  .listen(listen, "127.0.0.1", () => console.log(`firefox proxy on 127.0.0.1:${listen} -> edge ${edge}`));
