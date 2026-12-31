import { createServer as createHttpServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const STUDIO_DIRECTORY = fileURLToPath(new URL(".", import.meta.url));
const STATIC_ROUTES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/model.js", ["model.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]]
]);

const SECURITY_HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff"
});

export function parsePort(value) {
  if (value === undefined || value === null || value === "") return 4173;
  if (!/^\d+$/.test(String(value))) throw new Error("Port must be an integer between 1024 and 65535.");
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    throw new Error("Port must be an integer between 1024 and 65535.");
  }
  return port;
}

export function createMeasurementStudioServer() {
  return createHttpServer(async (request, response) => {
    const method = request.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      response.writeHead(405, { ...SECURITY_HEADERS, Allow: "GET, HEAD" });
      response.end();
      return;
    }

    let pathname;
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.search || url.hash) {
        response.writeHead(404, SECURITY_HEADERS);
        response.end();
        return;
      }
      pathname = decodeURIComponent(url.pathname);
    } catch {
      response.writeHead(400, SECURITY_HEADERS);
      response.end();
      return;
    }

    const route = STATIC_ROUTES.get(pathname);
    if (!route) {
      response.writeHead(404, SECURITY_HEADERS);
      response.end();
      return;
    }

    try {
      const [fileName, contentType] = route;
      const content = await readFile(join(STUDIO_DIRECTORY, fileName));
      response.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": contentType });
      response.end(method === "HEAD" ? undefined : content);
    } catch {
      response.writeHead(500, SECURITY_HEADERS);
      response.end();
    }
  });
}

async function main() {
  const port = parsePort(process.env.SAMP_AI_STUDIO_PORT ?? process.argv[2]);
  const server = createMeasurementStudioServer();
  server.on("error", (error) => {
    console.error("[textdraw-studio] " + error.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    console.log("[textdraw-studio] Listening on http://127.0.0.1:" + port + "/");
    console.log("[textdraw-studio] Local files are read in the browser and are never uploaded.");
    console.log("[textdraw-studio] Press Ctrl+C to stop.");
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("[textdraw-studio] " + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  });
}
