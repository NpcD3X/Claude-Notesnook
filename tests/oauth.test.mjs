import assert from "node:assert/strict";
import { test } from "./harness.mjs";
import { handle } from "../src/core/app.js";
import { CLAUDE_REDIRECT, SCOPE, isAllowedRedirect, redirectMatches } from "../src/core/oauth.js";
import { memoryStorage } from "../src/core/storage.js";
import { sha256Base64Url } from "../src/core/tokens.js";
import { testEnv } from "./helpers.mjs";

const VERIFIER = "v".repeat(64);
const CHALLENGE = await sha256Base64Url(VERIFIER);
const PASSWORD = testEnv().OWNER_PASSWORD;

const params = (clientId, overrides = {}) => ({
  client_id: clientId,
  redirect_uri: CLAUDE_REDIRECT,
  response_type: "code",
  code_challenge: CHALLENGE,
  code_challenge_method: "S256",
  scope: SCOPE,
  state: "state-123",
  ...overrides,
});

async function register(storage, { redirect = CLAUDE_REDIRECT, env = testEnv() } = {}) {
  const res = await handle(
    new Request("https://notes.test/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [redirect],
        client_name: "Claude",
        token_endpoint_auth_method: "none",
      }),
    }),
    env,
    storage,
  );
  return { res, body: await res.json() };
}

async function getLogin(storage, clientId, overrides = {}, env = testEnv()) {
  const url = new URL("https://notes.test/oauth/authorize");
  for (const [name, value] of Object.entries(params(clientId, overrides))) {
    url.searchParams.set(name, value);
  }
  const res = await handle(new Request(url), env, storage);
  const html = await res.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
  return { res, html, csrf };
}

async function postLogin(
  storage,
  clientId,
  csrf,
  { password = PASSWORD, overrides = {}, env = testEnv() } = {},
) {
  const form = new URLSearchParams({ ...params(clientId, overrides), csrf, password });
  return handle(
    new Request("https://notes.test/oauth/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    }),
    env,
    storage,
  );
}

async function authorize(storage, clientId, overrides = {}, env = testEnv()) {
  const { csrf } = await getLogin(storage, clientId, overrides, env);
  const res = await postLogin(storage, clientId, csrf, { overrides, env });
  assert.equal(res.status, 303);
  const location = new URL(res.headers.get("location"));
  return { res, location, code: location.searchParams.get("code") };
}

async function exchange(
  storage,
  { clientId, code, verifier = VERIFIER, redirect = CLAUDE_REDIRECT, env = testEnv() },
) {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect,
    client_id: clientId,
    code_verifier: verifier,
  });
  const res = await handle(
    new Request("https://notes.test/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    }),
    env,
    storage,
  );
  return { res, body: await res.json() };
}

async function refresh(storage, clientId, token, env = testEnv()) {
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: token,
    client_id: clientId,
  });
  const res = await handle(
    new Request("https://notes.test/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    }),
    env,
    storage,
  );
  return { res, body: await res.json() };
}

function mcpWithToken(token, body) {
  return handle(
    new Request("https://notes.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    testEnv(),
    memoryStorage(),
  );
}

test("oauth: protected-resource and authorization-server metadata", async () => {
  const storage = memoryStorage();
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const res = await handle(new Request(`https://notes.test${path}`), testEnv(), storage);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      resource: "https://notes.test/mcp",
      authorization_servers: ["https://notes.test"],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"],
    });
  }

  const res = await handle(
    new Request("https://notes.test/.well-known/oauth-authorization-server"),
    testEnv(),
    storage,
  );
  const meta = await res.json();
  assert.equal(meta.issuer, "https://notes.test");
  assert.equal(meta.authorization_endpoint, "https://notes.test/oauth/authorize");
  assert.equal(meta.token_endpoint, "https://notes.test/oauth/token");
  assert.equal(meta.registration_endpoint, "https://notes.test/oauth/register");
  assert.deepEqual(meta.response_types_supported, ["code"]);
  assert.deepEqual(meta.grant_types_supported, ["authorization_code", "refresh_token"]);
  assert.deepEqual(meta.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(meta.token_endpoint_auth_methods_supported, ["none"]);
  assert.equal(meta.client_id_metadata_document_supported, false);
});

test("oauth: dynamic client registration is signed and restricted to Claude redirects", async () => {
  const storage = memoryStorage();
  const { res, body } = await register(storage);
  assert.equal(res.status, 201);
  assert.match(body.client_id, /^cnc1\./);
  assert.deepEqual(body.redirect_uris, [CLAUDE_REDIRECT]);
  assert.deepEqual(body.grant_types, ["authorization_code", "refresh_token"]);
  assert.deepEqual(body.response_types, ["code"]);
  assert.equal(body.token_endpoint_auth_method, "none");
  assert.equal(typeof body.client_id_issued_at, "number");

  const loopback = await register(storage, { redirect: "http://localhost:3118/callback" });
  assert.equal(loopback.res.status, 201);

  for (const redirect of [
    "https://evil.test/callback",
    "http://localhost/callback?next=evil",
    "https://claude.ai/api/mcp/other",
    "http://192.168.1.2/callback",
    "http://localhost/other",
  ]) {
    const bad = await register(storage, { redirect });
    assert.equal(bad.res.status, 400, redirect);
    assert.equal(bad.body.error, "invalid_redirect_uri");
  }

  const empty = await handle(
    new Request("https://notes.test/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [] }),
    }),
    testEnv(),
    storage,
  );
  assert.equal(empty.status, 400);
});

test("oauth: a tampered client id is rejected everywhere", async () => {
  const storage = memoryStorage();
  const { body } = await register(storage);
  const tampered = `${body.client_id.slice(0, -2)}AA`;

  const page = await getLogin(storage, tampered);
  assert.equal(page.res.status, 400);
  assert.match(page.html, /Unknown client/);

  const token = await exchange(storage, { clientId: tampered, code: "anything" });
  assert.equal(token.res.status, 400);
  assert.equal(token.body.error, "invalid_client");
});

test("oauth: the login page shows the redirect host and no password", async () => {
  const storage = memoryStorage();
  const { body } = await register(storage);
  const page = await getLogin(storage, body.client_id);

  assert.equal(page.res.status, 200);
  assert.match(page.res.headers.get("content-type"), /text\/html/);
  assert.match(page.res.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(page.res.headers.get("cache-control"), "no-store");
  assert.match(page.html, /claude\.ai/);
  assert.match(page.html, /Owner password/);
  assert.ok(page.csrf);
  assert.equal(page.html.includes(PASSWORD), false);
});

test("oauth: the login page lets the form redirect to Claude, and to nothing else", async () => {
  const storage = memoryStorage();
  const { body } = await register(storage);
  const page = await getLogin(storage, body.client_id);
  const csp = page.res.headers.get("content-security-policy");
  const formAction = csp.match(/form-action ([^;]+)/)[1].split(" ");
  // Without the Claude origin here, Chromium blocks the redirect that follows a
  // correct password and the sign-in appears to do nothing.
  assert.ok(formAction.includes(new URL(CLAUDE_REDIRECT).origin));
  assert.ok(formAction.includes("'self'"));
  const allowed = new Set(["'self'", "https://claude.ai", "http://localhost:*", "http://127.0.0.1:*"]);
  for (const source of formAction) assert.ok(allowed.has(source), `unexpected form-action source ${source}`);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
});

test("oauth: authorization requests validate client, redirect, PKCE and scope", async () => {
  const storage = memoryStorage();
  const { body } = await register(storage);

  const unknown = await getLogin(storage, "unknown-client");
  assert.equal(unknown.res.status, 400);

  const redirect = await getLogin(storage, body.client_id, { redirect_uri: "https://evil.test/callback" });
  assert.equal(redirect.res.status, 400);

  const pkce = await getLogin(storage, body.client_id, { code_challenge: "short" });
  assert.equal(pkce.res.status, 303);
  const pkceLocation = new URL(pkce.res.headers.get("location"));
  assert.equal(pkceLocation.origin + pkceLocation.pathname, CLAUDE_REDIRECT);
  assert.equal(pkceLocation.searchParams.get("error"), "invalid_request");
  assert.equal(pkceLocation.searchParams.get("state"), "state-123");

  const method = await getLogin(storage, body.client_id, { code_challenge_method: "plain" });
  assert.equal(new URL(method.res.headers.get("location")).searchParams.get("error"), "invalid_request");

  const scope = await getLogin(storage, body.client_id, { scope: "notes:write admin" });
  assert.equal(new URL(scope.res.headers.get("location")).searchParams.get("error"), "invalid_scope");

  const responseType = await getLogin(storage, body.client_id, { response_type: "token" });
  assert.equal(
    new URL(responseType.res.headers.get("location")).searchParams.get("error"),
    "unsupported_response_type",
  );
});

test("oauth: the owner password is checked, wrong answers are limited", async () => {
  const storage = memoryStorage();
  const { body } = await register(storage);
  const { csrf } = await getLogin(storage, body.client_id);

  const wrong = await postLogin(storage, body.client_id, csrf, { password: "definitely-wrong" });
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /Wrong password/);

  const badCsrf = await postLogin(storage, body.client_id, "not-a-token");
  assert.equal(badCsrf.status, 400);

  const tampered = await postLogin(storage, body.client_id, csrf, { overrides: { state: "other" } });
  assert.equal(tampered.status, 400);

  const lockedStorage = memoryStorage();
  const second = await register(lockedStorage);
  const login = await getLogin(lockedStorage, second.body.client_id);
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = await postLogin(lockedStorage, second.body.client_id, login.csrf, {
      password: `wrong-${attempt}`,
    });
    assert.equal(res.status, attempt < 5 ? 401 : 429);
  }
  const locked = await postLogin(lockedStorage, second.body.client_id, login.csrf, { password: PASSWORD });
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get("retry-after")) > 0);
});

test("oauth: a correct password returns a one-time code and state", async () => {
  const storage = memoryStorage();
  const { body } = await register(storage);
  const { code, location } = await authorize(storage, body.client_id);
  assert.ok(code);
  assert.equal(location.searchParams.get("state"), "state-123");
  assert.equal(location.origin + location.pathname, CLAUDE_REDIRECT);
});

test("oauth: the token endpoint accepts form-encoded code exchange with PKCE", async () => {
  const storage = memoryStorage();
  const { body: client } = await register(storage);
  const { code } = await authorize(storage, client.client_id);

  const { res, body } = await exchange(storage, { clientId: client.client_id, code });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.scope, SCOPE);
  assert.equal(body.expires_in, 3600);
  assert.equal(body.access_token.split(".").length, 3);
  assert.ok(body.refresh_token.length >= 40);

  const mcp = await mcpWithToken(body.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(mcp.status, 200);
  assert.equal((await mcp.json()).result.tools[0].name, "save_note");
});

test("oauth: bad PKCE, redirect, reused code and malformed token requests fail", async () => {
  const storage = memoryStorage();
  const { body: client } = await register(storage);

  const first = await authorize(storage, client.client_id);
  const badVerifier = await exchange(storage, {
    clientId: client.client_id,
    code: first.code,
    verifier: "x".repeat(64),
  });
  assert.equal(badVerifier.body.error, "invalid_grant");

  const afterFailure = await exchange(storage, { clientId: client.client_id, code: first.code });
  assert.equal(afterFailure.body.error, "invalid_grant", "a failed verifier burns the code");
  assert.equal(await storage.get(`oauth:code:${await sha256Base64Url(first.code)}`), null);

  const second = await authorize(storage, client.client_id);
  const badRedirect = await exchange(storage, {
    clientId: client.client_id,
    code: second.code,
    redirect: "http://localhost:9999/callback",
  });
  assert.equal(badRedirect.body.error, "invalid_grant");
  assert.equal(await storage.get(`oauth:code:${await sha256Base64Url(second.code)}`), null);

  const jsonRequest = await handle(
    new Request("https://notes.test/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
    testEnv(),
    storage,
  );
  assert.equal(jsonRequest.status, 400);
  assert.equal((await jsonRequest.json()).error, "invalid_request");

  const missing = await handle(
    new Request("https://notes.test/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: client.client_id }).toString(),
    }),
    testEnv(),
    storage,
  );
  assert.equal((await missing.json()).error, "invalid_request");

  const unsupported = await handle(
    new Request("https://notes.test/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: client.client_id }).toString(),
    }),
    testEnv(),
    storage,
  );
  assert.equal((await unsupported.json()).error, "unsupported_grant_type");
});

test("oauth: expired code and refresh records are rejected and deleted", async () => {
  const storage = memoryStorage();
  const { body: client } = await register(storage);

  const code = "seeded-code-value";
  const codeKey = `oauth:code:${await sha256Base64Url(code)}`;
  await storage.put(
    codeKey,
    JSON.stringify({
      clientId: client.client_id,
      redirectUri: CLAUDE_REDIRECT,
      codeChallenge: CHALLENGE,
      scope: SCOPE,
      expiresAt: Date.now() - 1000,
    }),
    { ttlSeconds: 300 },
  );
  const expiredCode = await exchange(storage, { clientId: client.client_id, code });
  assert.equal(expiredCode.res.status, 400);
  assert.equal(expiredCode.body.error, "invalid_grant");
  assert.equal(await storage.get(codeKey), null, "an expired code is deleted");

  const token = "seeded-refresh-value";
  const refreshKey = `oauth:refresh:${await sha256Base64Url(token)}`;
  await storage.put(
    refreshKey,
    JSON.stringify({ clientId: client.client_id, scope: SCOPE, expiresAt: Date.now() - 1000 }),
    { ttlSeconds: 300 },
  );
  const expiredRefresh = await refresh(storage, client.client_id, token);
  assert.equal(expiredRefresh.res.status, 400);
  assert.equal(expiredRefresh.body.error, "invalid_grant");
  assert.equal(await storage.get(refreshKey), null, "an expired refresh token is deleted");

  // A failed exchange with the wrong client also consumes the code.
  const other = await register(storage, { redirect: "http://localhost:9999/callback" });
  const third = await authorize(storage, client.client_id);
  const mismatch = await exchange(storage, { clientId: other.body.client_id, code: third.code });
  assert.equal(mismatch.body.error, "invalid_grant");
  assert.equal(await storage.get(`oauth:code:${await sha256Base64Url(third.code)}`), null);
});

test("oauth: refresh tokens rotate and a replay is invalid_grant", async () => {
  const storage = memoryStorage();
  const { body: client } = await register(storage);
  const { code } = await authorize(storage, client.client_id);
  const { body: tokens } = await exchange(storage, { clientId: client.client_id, code });

  const rotated = await refresh(storage, client.client_id, tokens.refresh_token);
  assert.equal(rotated.res.status, 200);
  assert.notEqual(rotated.body.refresh_token, tokens.refresh_token);

  const mcp = await mcpWithToken(rotated.body.access_token, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(mcp.status, 200);

  const replay = await refresh(storage, client.client_id, tokens.refresh_token);
  assert.equal(replay.res.status, 400);
  assert.equal(replay.body.error, "invalid_grant");

  const unknown = await refresh(storage, client.client_id, "not-a-refresh-token");
  assert.equal(unknown.body.error, "invalid_grant");
});

test("oauth: an expired authorization code is rejected", async () => {
  let now = Date.now();
  const storage = memoryStorage({ now: () => now });
  const { body: client } = await register(storage);
  const { code } = await authorize(storage, client.client_id);

  now += 301_000;
  const expired = await exchange(storage, { clientId: client.client_id, code });
  assert.equal(expired.res.status, 400);
  assert.equal(expired.body.error, "invalid_grant");
});

test("oauth: no response contains the password, inbox key or signing secret", async () => {
  const storage = memoryStorage();
  const env = testEnv();
  const { body: client } = await register(storage);
  const page = await getLogin(storage, client.client_id);
  const { code } = await authorize(storage, client.client_id);
  const tokens = await exchange(storage, { clientId: client.client_id, code });

  const texts = [
    page.html,
    JSON.stringify(client),
    JSON.stringify(tokens.body),
    await (await postLogin(storage, client.client_id, page.csrf, { password: "wrong-password" })).text(),
  ];
  for (const text of texts) {
    for (const secret of [env.OWNER_PASSWORD, env.NOTESNOOK_INBOX_KEY, env.SIGNING_SECRET]) {
      assert.equal(text.includes(secret), false, "a response leaked a secret");
    }
  }
});

test("oauth: every stateful endpoint refuses to run without storage", async () => {
  const cases = [
    ["/mcp", "POST"],
    ["/oauth/token", "POST"],
    ["/oauth/authorize", "GET"],
    ["/oauth/register", "POST"],
  ];
  for (const [path, method] of cases) {
    const res = await handle(new Request(`https://notes.test${path}`, { method }), testEnv(), undefined);
    assert.equal(res.status, 500, path);
    assert.equal((await res.json()).error, "server_misconfigured");
  }
});

test("oauth: redirect helpers allow Claude and loopback only", () => {
  assert.equal(isAllowedRedirect(CLAUDE_REDIRECT), true);
  assert.equal(isAllowedRedirect("http://localhost:3118/callback"), true);
  assert.equal(isAllowedRedirect("http://127.0.0.1/callback"), true);
  assert.equal(isAllowedRedirect("http://localhost:3118/other"), false);
  assert.equal(isAllowedRedirect("https://localhost/callback"), false);
  assert.equal(isAllowedRedirect("http://evil.test/callback"), false);
  assert.equal(isAllowedRedirect("http://localhost/callback?x=1"), false);
  assert.equal(isAllowedRedirect("http://localhost/callback#x"), false);

  assert.equal(redirectMatches("http://localhost:3118/callback", "http://localhost:9999/callback"), true);
  assert.equal(redirectMatches("http://localhost:3118/callback", "http://127.0.0.1:3118/callback"), false);
  assert.equal(redirectMatches(CLAUDE_REDIRECT, CLAUDE_REDIRECT), true);
  assert.equal(redirectMatches(CLAUDE_REDIRECT, "https://evil.test/callback"), false);
});
