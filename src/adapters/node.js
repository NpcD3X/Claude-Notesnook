// Node 22+ adapter. No dependencies: node:http is enough.
//
//   node src/adapters/node.js
//
// Environment: PORT (default 8787), HOST (default 127.0.0.1). The Docker image
// sets HOST=0.0.0.0 itself so the published port can reach the container.

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { handle } from "../core/app.js";
import { ConfigError, describeConfigError, loadConfig } from "../core/config.js";
import { fileStorage } from "./file-storage.js";

export const MAX_REQUEST_BYTES = 1024 * 1024;

export class RequestTooLarge extends Error {
  constructor() {
    super("request body too large");
    this.statusCode = 413;
  }
}

export async function readBody(stream, max = MAX_REQUEST_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > max) throw new RequestTooLarge();
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

export async function toRequest(req) {
  const host = req.headers.host || "localhost";
  const url = new URL(req.url || "/", `http://${host}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }

  const method = req.method || "GET";
  const init = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) throw new RequestTooLarge();
    init.body = await readBody(req);
    if (init.body === undefined) init.body = new Uint8Array(0);
  }
  return new Request(url, init);
}

function errorResponse(status, code) {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export async function writeResponse(res, response) {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  if (response.status === 204 || response.status === 304) {
    res.end();
    return;
  }
  res.end(Buffer.from(await response.arrayBuffer()));
}

export function createAppServer({ env = process.env, storage } = {}) {
  return createServer(async (req, res) => {
    try {
      const request = await toRequest(req);
      const response = await handle(request, env, storage);
      await writeResponse(res, response);
    } catch (error) {
      if (error instanceof RequestTooLarge) {
        await writeResponse(res, errorResponse(413, "request_too_large"));
        return;
      }
      await writeResponse(res, errorResponse(500, "internal_error"));
    }
  });
}

export async function start({ env = process.env, storage, port, host } = {}) {
  loadConfig(env);
  const store = storage ?? fileStorage(env.STORAGE_DIR || "./data");
  const listenPort = port ?? (Number(env.PORT) || 8787);
  const listenHost = host ?? (env.HOST || "127.0.0.1");
  const server = createAppServer({ env, storage: store });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, listenHost, () => resolve(server));
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  start()
    .then((server) => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : "unknown";
      console.log(`claude-notesnook listening on port ${port}`);
    })
    .catch((error) => {
      const message = error instanceof ConfigError ? describeConfigError(error) : error.message;
      console.error(`claude-notesnook failed to start: ${message}`);
      process.exitCode = 1;
    });
}
