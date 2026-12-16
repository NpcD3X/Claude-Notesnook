import assert from "node:assert/strict";
import { test } from "./harness.mjs";
import cloudflare from "../src/adapters/cloudflare.js";
import { start } from "../src/adapters/node.js";
import { INBOX_URL } from "../src/core/notesnook.js";
import { memoryStorage } from "../src/core/storage.js";
import { sha256Base64Url } from "../src/core/tokens.js";
import { testEnv } from "./helpers.mjs";

const VERIFIER = "e".repeat(64);
const CHALLENGE = await sha256Base64Url(VERIFIER);
const PASSWORD = testEnv().OWNER_PASSWORD;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const TAG_ID = "0123456789abcdef01234567";

function fakeKv() {
  const map = new Map();
  return {
    get: async (key) => map.get(key) ?? null,
    put: async (key, value) => void map.set(key, value),
    delete: async (key) => void map.delete(key),
  };
}

function withInboxMock() {
  const realFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = (url, init) => {
    if (String(url) === INBOX_URL) {
      captured = JSON.parse(init.body);
      return Promise.resolve(
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return realFetch(url, init);
  };
  return {
    captured: () => captured,
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };
}

/**
 * The same flow for every adapter: discovery, registration, password login,
 * PKCE exchange, initialize, tools/list, tools/call, refresh rotation.
 * `send(request)` returns a Response without needing a network.
 */
async function runFlow({ base, send, env }) {
  const health = await send(new Request(`${base}/healthz`));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: "claude-notesnook" });

  const unauthenticated = await send(
    new Request(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    }),
  );
  assert.equal(unauthenticated.status, 401);
  const challenge = unauthenticated.headers.get("www-authenticate");
  assert.ok(challenge.includes(`${env.PUBLIC_URL}/.well-known/oauth-protected-resource`));

  const meta = await (await send(new Request(`${base}/.well-known/oauth-authorization-server`))).json();
  assert.equal(meta.issuer, env.PUBLIC_URL);
  assert.deepEqual(meta.code_challenge_methods_supported, ["S256"]);

  const registered = await (
    await send(
      new Request(`${base}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: [REDIRECT],
          client_name: "Claude",
          token_endpoint_auth_method: "none",
        }),
      }),
    )
  ).json();
  assert.match(registered.client_id, /^cnc1\./);

  const params = {
    client_id: registered.client_id,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    scope: "notes:write",
    state: "e2e-state",
  };
  const authorizeUrl = new URL(`${base}/oauth/authorize`);
  for (const [name, value] of Object.entries(params)) authorizeUrl.searchParams.set(name, value);
  const page = await send(new Request(authorizeUrl));
  assert.equal(page.status, 200);
  const html = await page.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(csrf);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);

  const login = await send(
    new Request(`${base}/oauth/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...params, csrf, password: PASSWORD }).toString(),
    }),
  );
  assert.equal(login.status, 303);
  const location = new URL(login.headers.get("location"));
  assert.equal(location.searchParams.get("state"), "e2e-state");
  const code = location.searchParams.get("code");
  assert.ok(code);

  const tokens = await (
    await send(
      new Request(`${base}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: registered.client_id,
          code_verifier: VERIFIER,
        }).toString(),
      }),
    )
  ).json();
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.scope, "notes:write");

  const initialized = await send(
    new Request(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    }),
  );
  assert.equal(initialized.status, 200);
  const initializedBody = await initialized.json();
  assert.equal(initializedBody.result.protocolVersion, "2025-06-18");
  assert.equal(initializedBody.result.serverInfo.name, "claude-notesnook");

  const tools = await send(
    new Request(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    }),
  );
  assert.equal((await tools.json()).result.tools[0].name, "save_note");

  const call = await send(
    new Request(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "save_note",
          arguments: { title: "E2E note", body: "## Hello\n- one", tags: ["work"] },
        },
      }),
    }),
  );
  const callBody = await call.json();
  assert.equal(callBody.result.isError, false, JSON.stringify(callBody));
  assert.match(callBody.result.content[0].text, /Saved "E2E note" to Notesnook/);
  assert.equal(JSON.stringify(callBody).includes(env.NOTESNOOK_INBOX_KEY), false);

  const rotated = await (
    await send(
      new Request(`${base}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: registered.client_id,
        }).toString(),
      }),
    )
  ).json();
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);

  const replay = await (
    await send(
      new Request(`${base}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: registered.client_id,
        }).toString(),
      }),
    )
  ).json();
  assert.equal(replay.error, "invalid_grant");

  return { challenge, callBody, tokens };
}

test("e2e: the full flow through the Node adapter", async () => {
  const env = {
    ...testEnv(),
    PUBLIC_URL: "http://localhost:8787",
    NOTESNOOK_TAGS: `work:${TAG_ID}`,
  };
  const server = await start({ env, storage: memoryStorage(), port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  const inbox = withInboxMock();

  try {
    const result = await runFlow({ base, send: (request) => realFetch(request), env });
    assert.ok(result.challenge.includes("resource_metadata="));

    const captured = inbox.captured();
    assert.ok(captured, "the inbox received the note");
    assert.equal(captured.title, "E2E note");
    assert.equal(captured.type, "note");
    assert.equal(captured.source, "claude-notesnook");
    assert.equal(captured.version, 1);
    assert.equal(captured.content.data, "<h2>Hello</h2><ul><li>one</li></ul>");
    assert.deepEqual(captured.tagIds, [TAG_ID]);
    assert.equal(JSON.stringify(captured).includes(env.NOTESNOOK_INBOX_KEY), false);
  } finally {
    inbox.restore();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("e2e: the same flow through the Cloudflare adapter with fake KV", async () => {
  const env = {
    ...testEnv(),
    NOTESNOOK_TAGS: `work:${TAG_ID}`,
    OAUTH_KV: fakeKv(),
  };
  const inbox = withInboxMock();
  try {
    const result = await runFlow({
      base: "https://notes.test",
      send: (request) => cloudflare.fetch(request, env),
      env,
    });
    assert.ok(result.callBody.result.content[0].text.includes("Saved"));
    assert.equal(inbox.captured().title, "E2E note");
    assert.deepEqual(inbox.captured().tagIds, [TAG_ID]);
  } finally {
    inbox.restore();
  }
});

test("e2e: the Node adapter refuses to start without a required secret", async () => {
  const env = testEnv();
  delete env.SIGNING_SECRET;
  await assert.rejects(start({ env, storage: memoryStorage(), port: 0, host: "127.0.0.1" }), (error) => {
    assert.match(error.message, /SIGNING_SECRET is required/);
    assert.equal(error.message.includes(env.NOTESNOOK_INBOX_KEY), false);
    return true;
  });
});
