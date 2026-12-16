// Platform-neutral core.
//
// Everything the server does lives under src/core and uses only Web-standard
// APIs (Request, Response, fetch, URL, crypto.subtle, TextEncoder). Hosts are
// thin adapters that turn their native request into a Request, call handle(),
// and write the Response back.

import { describeConfigError, loadConfig } from "./config.js";
import { handleRpc } from "./mcp.js";
import {
  authorizationServerMetadata,
  handleAuthorizeGet,
  handleAuthorizePost,
  handleRegister,
  handleToken,
  protectedResourceMetadata,
} from "./oauth.js";
import { isStorage } from "./storage.js";
import { verifyAccessToken } from "./tokens.js";

const MAX_MCP_BYTES = 512 * 1024;
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function unauthorized(config) {
  return json({ error: "unauthorized" }, 401, {
    "www-authenticate": `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource", scope="notes:write"`,
  });
}

async function mcpEndpoint(request, url, config, storage) {
  if (url.searchParams.has("access_token") || url.searchParams.has("token")) {
    return json(
      { error: "token_in_query", message: "Tokens are accepted only in the Authorization header." },
      400,
    );
  }

  const origin = request.headers.get("origin");
  if (origin && origin !== config.publicUrl) {
    return json({ error: "forbidden_origin" }, 403);
  }

  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer[ \t]+(\S+)$/i.exec(authorization);
  const token = match ? await verifyAccessToken(config, match[1]) : null;
  if (!token) return unauthorized(config);

  if (request.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
  }
  const contentType = request.headers.get("content-type") || "";
  if (!/^application\/json\b/i.test(contentType)) {
    return json({ error: "unsupported_media_type" }, 415);
  }

  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_MCP_BYTES) {
    return json({ error: "request_too_large" }, 413);
  }

  let text;
  try {
    text = await request.text();
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  if (new TextEncoder().encode(text).length > MAX_MCP_BYTES) {
    return json({ error: "request_too_large" }, 413);
  }

  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  const outcome = await handleRpc(message, config, storage);
  if (outcome.notification) {
    return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
  }
  return json(outcome.body);
}

function storageMissing() {
  return json({ error: "server_misconfigured", message: "storage is not configured" }, 500);
}

/**
 * @param {Request} request
 * @param {Record<string, string | undefined>} env
 * @param {unknown} storage
 * @returns {Promise<Response>}
 */
export async function handle(request, env, storage) {
  let config;
  try {
    config = loadConfig(env);
  } catch (error) {
    return json({ error: "server_misconfigured", message: describeConfigError(error) }, 500);
  }

  const url = new URL(request.url);
  const { pathname } = url;

  if (pathname === "/healthz") {
    if (!isStorage(storage)) return storageMissing();
    return json({ ok: true, service: "claude-notesnook" });
  }

  if (
    pathname === "/.well-known/oauth-protected-resource" ||
    pathname === "/.well-known/oauth-protected-resource/mcp"
  ) {
    return json(protectedResourceMetadata(config));
  }
  if (pathname === "/.well-known/oauth-authorization-server") {
    return json(authorizationServerMetadata(config));
  }

  if (pathname.startsWith("/oauth/")) {
    if (!isStorage(storage)) return storageMissing();
    if (pathname === "/oauth/register") return handleRegister(request, config);
    if (pathname === "/oauth/token") return handleToken(request, config, storage);
    if (pathname === "/oauth/authorize") {
      if (request.method === "POST") return handleAuthorizePost(request, config, storage);
      if (request.method === "GET") return handleAuthorizeGet(request, config, storage);
      return json({ error: "method_not_allowed" }, 405, { allow: "GET, POST" });
    }
    return json({ error: "not_found" }, 404);
  }

  if (pathname === "/mcp") {
    if (!isStorage(storage)) return storageMissing();
    return mcpEndpoint(request, url, config, storage);
  }

  return json({ error: "not_found" }, 404);
}
