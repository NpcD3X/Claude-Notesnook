// Single-owner OAuth 2.0 authorization server for Claude's custom connectors.
//
// Discovery: RFC 9728 protected-resource metadata and RFC 8414 authorization
// server metadata. Client registration: RFC 7591 DCR, stateless (the client id
// is signed, so a registration flood cannot fill storage). Authorization:
// authorization code + PKCE S256, with the owner password as the only login.
// Tokens: stateless signed access tokens; opaque, rotating refresh tokens.
//
// Reference: https://claude.com/docs/connectors/building/authentication

import { escapeAttribute, escapeHtml } from "./html.js";
import {
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  randomToken,
  sha256Base64Url,
  signAccessToken,
  signText,
  verifySecret,
  verifyText,
} from "./tokens.js";

export const CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";
export const SCOPE = "notes:write";
export const MAX_LOGIN_FAILURES = 5;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CLIENT_PREFIX = "cnc1";
const CODE_TTL_SECONDS = 300;
const CSRF_TTL_SECONDS = 900;
const LOGIN_LOCK_SECONDS = 900;
const MAX_FORM_BYTES = 16 * 1024;

const loginKey = "oauth:login";
const codeKey = async (code) => `oauth:code:${await sha256Base64Url(code)}`;
const refreshKey = async (token) => `oauth:refresh:${await sha256Base64Url(token)}`;

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  pragma: "no-cache",
};

// form-action also covers the redirect that follows a form POST in Chromium
// browsers (Chrome, Brave, Edge). After a correct password the server answers
// 303 to the registered redirect URI, so that exact origin has to be listed or
// the browser silently blocks the sign-in. Only the origins that
// isAllowedRedirect() accepts are listed: Claude, and loopback for local tests.
const FORM_ACTION = "'self' https://claude.ai http://localhost:* http://127.0.0.1:*";

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy":
    `default-src 'none'; style-src 'unsafe-inline'; form-action ${FORM_ACTION}; base-uri 'none'; frame-ancestors 'none'`,
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function oauthError(error, description, status = 400) {
  return json({ error, error_description: description }, status);
}

function isForm(request) {
  return /^application\/x-www-form-urlencoded\b/i.test(request.headers.get("content-type") || "");
}

function isJson(request) {
  return /^application\/json\b/i.test(request.headers.get("content-type") || "");
}

async function readLimitedText(request, max = MAX_FORM_BYTES) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  try {
    const text = await request.text();
    return encoder.encode(text).length > max ? null : text;
  } catch {
    return null;
  }
}

export function isAllowedRedirect(uri) {
  if (typeof uri !== "string" || uri.length > 512) return false;
  if (uri === CLAUDE_REDIRECT) return true;
  let url;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) return false;
  if (url.pathname !== "/callback") return false;
  return !url.username && !url.password && !url.search && !url.hash;
}

export function redirectMatches(registered, requested) {
  if (registered === requested) return true;
  if (!isAllowedRedirect(registered) || !isAllowedRedirect(requested)) return false;
  try {
    const left = new URL(registered);
    const right = new URL(requested);
    return (
      left.protocol === right.protocol &&
      left.hostname === right.hostname &&
      left.pathname === right.pathname
    );
  } catch {
    return false;
  }
}

// ---- client registration (stateless) --------------------------------------

export async function createClientId(config, { redirectUris, clientName }) {
  const payload = {
    redirect_uris: redirectUris,
    client_name: clientName,
    iat: Math.floor(Date.now() / 1000),
  };
  const body = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signature = await signText(config.signingSecret, `client.${body}`);
  return `${CLIENT_PREFIX}.${body}.${signature}`;
}

export async function readClientId(config, clientId) {
  if (typeof clientId !== "string" || clientId.length > 4096) return null;
  const parts = clientId.split(".");
  if (parts.length !== 3 || parts[0] !== CLIENT_PREFIX) return null;
  if (!(await verifyText(config.signingSecret, `client.${parts[1]}`, parts[2]))) return null;
  let payload;
  try {
    payload = JSON.parse(decoder.decode(base64UrlDecode(parts[1])));
  } catch {
    return null;
  }
  if (!payload || !Array.isArray(payload.redirect_uris)) return null;
  if (!payload.redirect_uris.length || !payload.redirect_uris.every(isAllowedRedirect)) return null;
  return {
    redirect_uris: payload.redirect_uris,
    client_name: typeof payload.client_name === "string" ? payload.client_name : "Claude",
  };
}

export async function handleRegister(request, config) {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { ...JSON_HEADERS, allow: "POST" } });
  }
  if (!isJson(request)) return oauthError("invalid_client_metadata", "Content-Type must be application/json.", 415);

  const text = await readLimitedText(request);
  if (text === null) return oauthError("invalid_client_metadata", "The request is too large.", 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return oauthError("invalid_client_metadata", "The body is not valid JSON.");
  }

  const redirectUris = body?.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 5) {
    return oauthError("invalid_redirect_uri", "redirect_uris must contain one to five URIs.");
  }
  if (!redirectUris.every(isAllowedRedirect)) {
    return oauthError(
      "invalid_redirect_uri",
      `Only ${CLAUDE_REDIRECT} and loopback /callback URIs on localhost or 127.0.0.1 are allowed.`,
    );
  }

  const clientName =
    typeof body.client_name === "string" && body.client_name.trim()
      ? body.client_name.trim().slice(0, 100)
      : "Claude";
  const clientId = await createClientId(config, { redirectUris, clientName });
  return json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

// ---- discovery ------------------------------------------------------------

export function protectedResourceMetadata(config) {
  return {
    resource: `${config.publicUrl}/mcp`,
    authorization_servers: [config.publicUrl],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
  };
}

export function authorizationServerMetadata(config) {
  return {
    issuer: config.publicUrl,
    authorization_endpoint: `${config.publicUrl}/oauth/authorize`,
    token_endpoint: `${config.publicUrl}/oauth/token`,
    registration_endpoint: `${config.publicUrl}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: false,
  };
}

// ---- authorization endpoint ----------------------------------------------

function readAuthorize(params) {
  return {
    clientId: params.get("client_id") || "",
    redirectUri: params.get("redirect_uri") || "",
    responseType: params.get("response_type") || "",
    codeChallenge: params.get("code_challenge") || "",
    method: params.get("code_challenge_method") || "",
    scope: params.get("scope") || SCOPE,
    state: params.get("state") || "",
  };
}

async function validateAuthorize(config, params) {
  const client = await readClientId(config, params.clientId);
  if (!client) return { error: "unknown_client", description: "Unknown client.", redirect: false };
  if (!client.redirect_uris.some((uri) => redirectMatches(uri, params.redirectUri))) {
    return { error: "invalid_redirect_uri", description: "The redirect URI is not registered.", redirect: false };
  }
  if (params.responseType !== "code") {
    return { error: "unsupported_response_type", description: "Only response_type=code is supported.", redirect: true };
  }
  if (params.method !== "S256") {
    return { error: "invalid_request", description: "code_challenge_method must be S256.", redirect: true };
  }
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(params.codeChallenge)) {
    return { error: "invalid_request", description: "code_challenge is missing or invalid.", redirect: true };
  }
  if (params.scope !== SCOPE) {
    return { error: "invalid_scope", description: `The only supported scope is ${SCOPE}.`, redirect: true };
  }
  if (params.state.length > 512) {
    return { error: "invalid_request", description: "state is too long.", redirect: true };
  }
  return { client };
}

function errorRedirect(params, error, description) {
  const url = new URL(params.redirectUri);
  url.searchParams.set("error", error);
  if (description) url.searchParams.set("error_description", description);
  if (params.state) url.searchParams.set("state", params.state);
  return new Response(null, { status: 303, headers: { location: url.toString(), "cache-control": "no-store" } });
}

function canonical(params) {
  return [
    params.clientId,
    params.redirectUri,
    params.responseType,
    params.codeChallenge,
    params.method,
    params.scope,
    params.state,
  ].join("\n");
}

async function createCsrf(config, params) {
  const payload = base64UrlEncode(
    encoder.encode(JSON.stringify({ iat: Math.floor(Date.now() / 1000), p: canonical(params) })),
  );
  return `${payload}.${await signText(config.signingSecret, `csrf.${payload}`)}`;
}

async function verifyCsrf(config, token, params) {
  const [payload, signature] = String(token).split(".");
  if (!payload || !signature) return false;
  if (!(await verifyText(config.signingSecret, `csrf.${payload}`, signature))) return false;
  let data;
  try {
    data = JSON.parse(decoder.decode(base64UrlDecode(payload)));
  } catch {
    return false;
  }
  if (!Number.isInteger(data.iat)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - data.iat) > CSRF_TTL_SECONDS) return false;
  return data.p === canonical(params);
}

function errorPage(message, status) {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign-in problem - Claude Notesnook</title><style>${STYLE}</style></head>
<body><main><h1>Sign-in problem</h1><p class="error" role="alert">${escapeHtml(message)}</p>
<p>Close this tab and start again from Claude.</p></main></body></html>`;
  return new Response(html, { status, headers: HTML_HEADERS });
}

const STYLE = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f4f4f5; color: #18181b;
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { width: min(420px, calc(100% - 2rem)); background: #fff; border: 1px solid #e4e4e7; border-radius: 12px;
  padding: 1.5rem; box-shadow: 0 8px 30px rgb(0 0 0 / 6%); }
h1 { margin: 0 0 .75rem; font-size: 1.35rem; }
p { margin: .6rem 0; }
code { background: #f4f4f5; padding: .1rem .3rem; border-radius: 4px; word-break: break-all; }
label { display: block; margin: 1.1rem 0 .35rem; font-weight: 600; }
input { width: 100%; padding: .65rem .7rem; font: inherit; border: 1px solid #d4d4d8; border-radius: 8px; }
input:focus { outline: 2px solid #2563eb; outline-offset: 1px; }
button { margin-top: 1rem; width: 100%; padding: .7rem; font: inherit; font-weight: 600; color: #fff;
  background: #2563eb; border: 0; border-radius: 8px; cursor: pointer; }
.error { color: #b91c1c; }
.hint { color: #52525b; font-size: .85rem; }
@media (prefers-color-scheme: dark) {
  body { background: #09090b; color: #fafafa; }
  main { background: #18181b; border-color: #27272a; }
  code { background: #27272a; }
  input { background: #09090b; color: #fafafa; border-color: #3f3f46; }
  .hint { color: #a1a1aa; }
  .error { color: #f87171; }
}
`;

function loginPage(params, csrf, { error = "", status = 200, retryAfter = 0 } = {}) {
  const host = new URL(params.redirectUri).host;
  const hidden = [
    ["client_id", params.clientId],
    ["redirect_uri", params.redirectUri],
    ["response_type", params.responseType],
    ["code_challenge", params.codeChallenge],
    ["code_challenge_method", params.method],
    ["scope", params.scope],
    ["state", params.state],
    ["csrf", csrf],
  ]
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeAttribute(value)}">`)
    .join("\n");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in - Claude Notesnook</title><style>${STYLE}</style></head>
<body><main><h1>Sign in</h1>
<p>Claude wants to save notes to your Notesnook account.</p>
<p>After signing in you will return to <code>${escapeHtml(host)}</code>.</p>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/oauth/authorize">
${hidden}
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button type="submit">Sign in</button>
</form>
<p class="hint">This page is served by your own server. The password is checked once and is never stored.</p>
</main></body></html>`;

  const headers = { ...HTML_HEADERS };
  if (retryAfter > 0) headers["retry-after"] = String(retryAfter);
  return new Response(html, { status, headers });
}

async function readLogin(storage) {
  try {
    const raw = await storage.get(loginKey);
    const value = raw ? JSON.parse(raw) : null;
    return {
      count: Number.isInteger(value?.count) ? value.count : 0,
      lockedUntil: Number.isFinite(value?.lockedUntil) ? value.lockedUntil : 0,
    };
  } catch {
    return { count: 0, lockedUntil: 0 };
  }
}

async function loginLock(storage) {
  const state = await readLogin(storage);
  const remaining = state.lockedUntil - Date.now();
  if (remaining > 0) return { locked: true, retryAfter: Math.ceil(remaining / 1000) };
  return { locked: false, retryAfter: 0 };
}

async function recordLoginFailure(storage) {
  const state = await readLogin(storage);
  const count = state.count + 1;
  if (count >= MAX_LOGIN_FAILURES) {
    const lockedUntil = Date.now() + LOGIN_LOCK_SECONDS * 1000;
    await storage.put(loginKey, JSON.stringify({ count: 0, lockedUntil }), {
      ttlSeconds: LOGIN_LOCK_SECONDS,
    });
  } else {
    await storage.put(loginKey, JSON.stringify({ count, lockedUntil: 0 }), {
      ttlSeconds: LOGIN_LOCK_SECONDS,
    });
  }
}

export async function handleAuthorizeGet(request, config, storage) {
  const params = readAuthorize(new URL(request.url).searchParams);
  const validation = await validateAuthorize(config, params);
  if (validation.error) {
    return validation.redirect
      ? errorRedirect(params, validation.error, validation.description)
      : errorPage(validation.description, 400);
  }
  const csrf = await createCsrf(config, params);
  return loginPage(params, csrf);
}

export async function handleAuthorizePost(request, config, storage) {
  if (!isForm(request)) return errorPage("Content-Type must be application/x-www-form-urlencoded.", 400);
  const text = await readLimitedText(request);
  if (text === null) return errorPage("The sign-in request is too large.", 413);

  const form = new URLSearchParams(text);
  const params = readAuthorize(form);
  const validation = await validateAuthorize(config, params);
  if (validation.error) {
    return validation.redirect
      ? errorRedirect(params, validation.error, validation.description)
      : errorPage(validation.description, 400);
  }

  const csrf = form.get("csrf") || "";
  if (!(await verifyCsrf(config, csrf, params))) {
    return errorPage("This sign-in form is invalid or has expired. Start again from Claude.", 400);
  }

  const lock = await loginLock(storage);
  if (lock.locked) {
    return loginPage(params, await createCsrf(config, params), {
      error: `Too many attempts. Try again in ${lock.retryAfter} seconds.`,
      status: 429,
      retryAfter: lock.retryAfter,
    });
  }

  const password = form.get("password") || "";
  if (!(await verifySecret(password, config.ownerPassword))) {
    await recordLoginFailure(storage);
    const after = await loginLock(storage);
    if (after.locked) {
      return loginPage(params, await createCsrf(config, params), {
        error: `Too many attempts. Try again in ${after.retryAfter} seconds.`,
        status: 429,
        retryAfter: after.retryAfter,
      });
    }
    return loginPage(params, await createCsrf(config, params), {
      error: "Wrong password.",
      status: 401,
    });
  }

  await storage.delete(loginKey);

  const code = randomToken(32);
  await storage.put(
    await codeKey(code),
    JSON.stringify({
      clientId: params.clientId,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      scope: params.scope,
      expiresAt: Date.now() + CODE_TTL_SECONDS * 1000,
    }),
    { ttlSeconds: CODE_TTL_SECONDS },
  );

  const url = new URL(params.redirectUri);
  url.searchParams.set("code", code);
  if (params.state) url.searchParams.set("state", params.state);
  return new Response(null, {
    status: 303,
    headers: { location: url.toString(), "cache-control": "no-store" },
  });
}

// ---- token endpoint -------------------------------------------------------

async function issueTokens(config, storage, { clientId, scope }) {
  const accessToken = await signAccessToken(config);
  const refreshToken = randomToken(32);
  await storage.put(
    await refreshKey(refreshToken),
    JSON.stringify({
      clientId,
      scope,
      expiresAt: Date.now() + config.refreshTokenTtlSeconds * 1000,
    }),
    { ttlSeconds: config.refreshTokenTtlSeconds },
  );
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: config.accessTokenTtlSeconds,
    refresh_token: refreshToken,
    scope,
  };
}

async function exchangeCode(config, storage, form, clientId) {
  const code = form.get("code") || "";
  const redirectUri = form.get("redirect_uri") || "";
  const verifier = form.get("code_verifier") || "";
  if (!code) return oauthError("invalid_request", "code is required.");

  // The code is single-use. Read it and delete it before validating anything,
  // so a wrong verifier, a mismatched client or redirect, an expired record or
  // a malformed record cannot be retried.
  const key = await codeKey(code);
  const raw = await storage.get(key);
  if (!raw) return oauthError("invalid_grant", "The authorization code is invalid or expired.");
  await storage.delete(key);

  if (!redirectUri || !verifier) {
    return oauthError("invalid_request", "redirect_uri and code_verifier are required.");
  }

  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    return oauthError("invalid_grant", "The authorization code is invalid or expired.");
  }
  if (!Number.isFinite(record.expiresAt) || record.expiresAt <= Date.now()) {
    return oauthError("invalid_grant", "The authorization code is invalid or expired.");
  }
  if (record.clientId !== clientId || record.redirectUri !== redirectUri) {
    return oauthError("invalid_grant", "The authorization code is invalid or expired.");
  }
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    return oauthError("invalid_grant", "The code verifier is invalid.");
  }

  let matches = false;
  try {
    matches = constantTimeEqual(
      base64UrlDecode(await sha256Base64Url(verifier)),
      base64UrlDecode(record.codeChallenge),
    );
  } catch {
    matches = false;
  }
  if (!matches) return oauthError("invalid_grant", "The code verifier does not match.");

  return json(await issueTokens(config, storage, { clientId, scope: record.scope }));
}

async function refresh(config, storage, form, clientId) {
  const token = form.get("refresh_token") || "";
  if (!token) return oauthError("invalid_request", "refresh_token is required.");

  // Rotation is single-use too. Read and delete before validating, so an
  // expired, mismatched or malformed record cannot be replayed.
  const key = await refreshKey(token);
  const raw = await storage.get(key);
  if (!raw) return oauthError("invalid_grant", "The refresh token is invalid or expired.");
  await storage.delete(key);

  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    return oauthError("invalid_grant", "The refresh token is invalid or expired.");
  }
  if (!Number.isFinite(record.expiresAt) || record.expiresAt <= Date.now()) {
    return oauthError("invalid_grant", "The refresh token is invalid or expired.");
  }
  if (record.clientId !== clientId) {
    return oauthError("invalid_grant", "The refresh token is invalid or expired.");
  }

  return json(await issueTokens(config, storage, { clientId, scope: record.scope }));
}

export async function handleToken(request, config, storage) {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { ...JSON_HEADERS, allow: "POST" } });
  }
  if (!isForm(request)) {
    return oauthError("invalid_request", "Content-Type must be application/x-www-form-urlencoded.");
  }
  const text = await readLimitedText(request);
  if (text === null) return oauthError("invalid_request", "The request is too large.", 413);

  const form = new URLSearchParams(text);
  const grantType = form.get("grant_type") || "";
  const clientId = form.get("client_id") || "";
  if (!grantType) return oauthError("invalid_request", "grant_type is required.");
  if (!clientId) return oauthError("invalid_request", "client_id is required.");

  const client = await readClientId(config, clientId);
  if (!client) return oauthError("invalid_client", "Unknown client.");

  if (grantType === "authorization_code") return exchangeCode(config, storage, form, clientId);
  if (grantType === "refresh_token") return refresh(config, storage, form, clientId);
  return oauthError(
    "unsupported_grant_type",
    "Supported grant types are authorization_code and refresh_token.",
  );
}
