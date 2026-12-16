import assert from "node:assert/strict";
import { test } from "./harness.mjs";
import { handle as coreHandle } from "../src/core/app.js";
import { INBOX_URL } from "../src/core/notesnook.js";
import { memoryStorage } from "../src/core/storage.js";
import { signAccessToken } from "../src/core/tokens.js";
import { accessToken, mcpRequest, rpc, testConfig, testEnv, withFetch } from "./helpers.mjs";

const storage = memoryStorage();
const handle = (request, env) => coreHandle(request, env, storage);
const ok = () => new Response(JSON.stringify({ success: true }), { status: 200 });

test("mcp: healthz answers without secrets", async () => {
  const res = await handle(new Request("https://notes.test/healthz"), testEnv(), undefined);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, service: "claude-notesnook" });
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("mcp: a missing or weak variable stops the request by name only", async () => {
  const env = testEnv();
  delete env.SIGNING_SECRET;
  const res = await handle(new Request("https://notes.test/healthz"), env, undefined);
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.error, "server_misconfigured");
  assert.match(body.message, /SIGNING_SECRET is required/);
  assert.equal(JSON.stringify(body).includes(env.NOTESNOOK_INBOX_KEY), false);
  assert.equal(JSON.stringify(body).includes(env.OWNER_PASSWORD), false);

  const weak = await handle(new Request("https://notes.test/healthz"), testEnv({ OWNER_PASSWORD: "short" }), undefined);
  assert.equal(weak.status, 500);
  assert.match((await weak.json()).message, /OWNER_PASSWORD must be at least 12 characters/);
});

test("mcp: configuration rejects unsafe URLs and malformed tag maps", async () => {
  const http = await handle(
    new Request("https://notes.test/healthz"),
    testEnv({ PUBLIC_URL: "http://notes.test" }),
    undefined,
  );
  assert.equal(http.status, 500);
  assert.match((await http.json()).message, /PUBLIC_URL must use https/);

  const tags = await handle(
    new Request("https://notes.test/healthz"),
    testEnv({ NOTESNOOK_TAGS: "work:not-hex" }),
    undefined,
  );
  assert.equal(tags.status, 500);
  assert.match((await tags.json()).message, /NOTESNOOK_TAGS/);

  const repeated = await handle(
    new Request("https://notes.test/healthz"),
    testEnv({ SIGNING_SECRET: "a".repeat(32) }),
    undefined,
  );
  assert.equal(repeated.status, 500);
  assert.match((await repeated.json()).message, /SIGNING_SECRET must not be a single repeated character/);
});

test("mcp: unauthenticated requests get the 401 discovery shape", async () => {
  const res = await handle(
    new Request("https://notes.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(rpc(1, "initialize", {})),
    }),
    testEnv(),
    undefined,
  );
  assert.equal(res.status, 401);
  assert.equal(
    res.headers.get("www-authenticate"),
    'Bearer resource_metadata="https://notes.test/.well-known/oauth-protected-resource", scope="notes:write"',
  );
  assert.deepEqual(await res.json(), { error: "unauthorized" });
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("mcp: a token in the query string is refused, even with a valid header", async () => {
  const token = await accessToken();
  const res = await handle(
    await mcpRequest(rpc(1, "initialize", {}), {
      token,
      url: `https://notes.test/mcp?access_token=${encodeURIComponent(token)}`,
    }),
    testEnv(),
    undefined,
  );
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "token_in_query");
});

test("mcp: bad, expired and foreign tokens are rejected", async () => {
  const config = testConfig();
  const expired = await signAccessToken(config, { now: Date.now() - 7_200_000, ttlSeconds: 3600 });
  const otherConfig = testConfig({ SIGNING_SECRET: "another-signing-secret-0123456789abcd" });
  const foreign = await signAccessToken(otherConfig);
  const valid = await accessToken();
  const [head, payload, signature] = valid.split(".");
  const tampered = `${head}.${payload.slice(0, -2)}AA.${signature}`;

  for (const token of [expired, foreign, tampered, "not-a-token", `Basic ${valid}`]) {
    const res = await handle(
      await mcpRequest(rpc(1, "initialize", {}), { token }),
      testEnv(),
      undefined,
    );
    assert.equal(res.status, 401, `token is rejected: ${token.slice(0, 12)}`);
  }
});

test("mcp: initialize negotiates the protocol version", async () => {
  const current = await handle(
    await mcpRequest(rpc(0, "initialize", { protocolVersion: "2025-06-18" })),
    testEnv(),
    undefined,
  );
  const body = await current.json();
  assert.equal(body.id, 0);
  assert.equal(body.result.protocolVersion, "2025-06-18");
  assert.deepEqual(body.result.capabilities, { tools: { listChanged: false } });
  assert.equal(body.result.serverInfo.name, "claude-notesnook");
  assert.match(body.result.instructions, /write-only/);

  const older = await handle(
    await mcpRequest(rpc(2, "initialize", { protocolVersion: "2024-11-05" })),
    testEnv(),
    undefined,
  );
  assert.equal((await older.json()).result.protocolVersion, "2024-11-05");

  const unknown = await handle(
    await mcpRequest(rpc(3, "initialize", { protocolVersion: "1999-01-01" })),
    testEnv(),
    undefined,
  );
  assert.equal((await unknown.json()).result.protocolVersion, "2025-06-18");
});

test("mcp: notifications get 202 with no body", async () => {
  const res = await handle(
    await mcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }),
    testEnv(),
    undefined,
  );
  assert.equal(res.status, 202);
  assert.equal(await res.text(), "");
});

test("mcp: tools/list exposes exactly save_note with caps", async () => {
  const res = await handle(await mcpRequest(rpc(1, "tools/list")), testEnv(), undefined);
  const body = await res.json();
  assert.equal(body.result.tools.length, 1);
  const tool = body.result.tools[0];
  assert.equal(tool.name, "save_note");
  assert.deepEqual(tool.inputSchema.required, ["title", "body"]);
  assert.equal(tool.inputSchema.properties.title.maxLength, 200);
  assert.equal(tool.inputSchema.properties.body.maxLength, 100000);
  assert.equal(tool.inputSchema.properties.tags.maxItems, 20);
  assert.equal(tool.inputSchema.additionalProperties, false);
});

test("mcp: tools/call saves through the Notesnook client", async () => {
  let captured;
  await withFetch(
    async (url, init) => {
      captured = { url, init };
      return ok();
    },
    async () => {
      const res = await handle(
        await mcpRequest(
          rpc(7, "tools/call", {
            name: "save_note",
            arguments: { title: "  Meeting notes ", body: "## Agenda\n- one", tags: ["work"] },
          }),
          { env: testEnv({ NOTESNOOK_TAGS: "work:0123456789abcdef01234567" }) },
        ),
        testEnv({ NOTESNOOK_TAGS: "work:0123456789abcdef01234567" }),
        undefined,
      );
      const body = await res.json();
      assert.equal(body.id, 7);
      assert.equal(body.result.isError, false);
      assert.match(body.result.content[0].text, /Saved "Meeting notes" to Notesnook/);
    },
  );

  assert.equal(captured.url, INBOX_URL);
  assert.equal(captured.init.headers.Authorization, testEnv().NOTESNOOK_INBOX_KEY);
  const payload = JSON.parse(captured.init.body);
  assert.equal(payload.title, "Meeting notes");
  assert.equal(payload.type, "note");
  assert.equal(payload.source, "claude-notesnook");
  assert.equal(payload.version, 1);
  assert.equal(payload.content.data, "<h2>Agenda</h2><ul><li>one</li></ul>");
  assert.deepEqual(payload.tagIds, ["0123456789abcdef01234567"]);
  assert.equal(captured.init.body.includes(testEnv().NOTESNOOK_INBOX_KEY), false);
});

test("mcp: invalid tool input is a tool error, not a protocol error", async () => {
  let called = false;
  await withFetch(
    async () => {
      called = true;
      return ok();
    },
    async () => {
      const res = await handle(
        await mcpRequest(rpc(1, "tools/call", { name: "save_note", arguments: { body: "no title" } })),
        testEnv(),
        undefined,
      );
      const body = await res.json();
      assert.equal(body.result.isError, true);
      assert.match(body.result.content[0].text, /title must be a string/);
    },
  );
  assert.equal(called, false);
});

test("mcp: Notesnook errors become clear tool errors without the key", async () => {
  const key = testEnv().NOTESNOOK_INBOX_KEY;
  await withFetch(
    async () => new Response(JSON.stringify({ error: `echo ${key}` }), { status: 401 }),
    async () => {
      const res = await handle(
        await mcpRequest(rpc(1, "tools/call", { name: "save_note", arguments: { title: "t", body: "" } })),
        testEnv(),
        undefined,
      );
      const body = await res.json();
      assert.equal(body.result.isError, true);
      assert.match(body.result.content[0].text, /rejected the inbox key/);
      assert.equal(JSON.stringify(body).includes(key), false);
    },
  );
});

test("mcp: unknown tools and methods are JSON-RPC errors", async () => {
  const unknownTool = await handle(
    await mcpRequest(rpc(1, "tools/call", { name: "read_note", arguments: {} })),
    testEnv(),
    undefined,
  );
  const toolBody = await unknownTool.json();
  assert.equal(toolBody.error.code, -32602);
  assert.match(toolBody.error.message, /Unknown tool: read_note/);

  const missingArgs = await handle(
    await mcpRequest(rpc(2, "tools/call", { name: "save_note" })),
    testEnv(),
    undefined,
  );
  assert.equal((await missingArgs.json()).error.code, -32602);

  const unknownMethod = await handle(await mcpRequest(rpc(3, "resources/list")), testEnv(), undefined);
  assert.equal((await unknownMethod.json()).error.code, -32601);
});

test("mcp: malformed JSON, batches and wrong content types are refused", async () => {
  const malformed = await handle(await mcpRequest("{not json"), testEnv(), undefined);
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, -32700);

  const batch = await handle(await mcpRequest([]), testEnv(), undefined);
  assert.equal(batch.status, 200);
  assert.equal((await batch.json()).error.code, -32600);

  const wrongType = await handle(
    await mcpRequest(rpc(1, "initialize", {}), { headers: { "content-type": "text/plain" } }),
    testEnv(),
    undefined,
  );
  assert.equal(wrongType.status, 415);
});

test("mcp: GET is not offered and oversized bodies are refused", async () => {
  const get = await handle(await mcpRequest(undefined, { method: "GET" }), testEnv(), undefined);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");

  const big = JSON.stringify(rpc(1, "initialize", { padding: "x".repeat(600_000) }));
  const tooBig = await handle(await mcpRequest(big), testEnv(), undefined);
  assert.equal(tooBig.status, 413);
});

test("mcp: a foreign Origin is refused", async () => {
  const res = await handle(
    await mcpRequest(rpc(1, "initialize", {}), { headers: { origin: "https://evil.test" } }),
    testEnv(),
    undefined,
  );
  assert.equal(res.status, 403);

  const same = await handle(
    await mcpRequest(rpc(1, "initialize", {}), { headers: { origin: "https://notes.test" } }),
    testEnv(),
    undefined,
  );
  assert.equal(same.status, 200);
});

test("mcp: save_note is rate limited well under Notesnook's limit", async () => {
  const bucket = Math.floor(Date.now() / 60_000);
  await storage.put(`rate:save_note:${bucket}`, "6");
  let called = false;
  await withFetch(
    async () => {
      called = true;
      return ok();
    },
    async () => {
      const res = await handle(
        await mcpRequest(rpc(1, "tools/call", { name: "save_note", arguments: { title: "t", body: "" } })),
        testEnv(),
      );
      const body = await res.json();
      assert.equal(body.result.isError, true);
      assert.match(body.result.content[0].text, /Rate limit reached/);
    },
  );
  assert.equal(called, false);
});

test("mcp: other paths are 404", async () => {
  const res = await handle(new Request("https://notes.test/"), testEnv(), undefined);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, "not_found");
});
