import assert from "node:assert/strict";
import { test } from "./harness.mjs";
import {
  INBOX_URL,
  MAX_BODY_LENGTH,
  MAX_TAGS,
  MAX_TITLE_LENGTH,
  NotesnookError,
  assertPayloadSize,
  buildPayload,
  saveNote,
} from "../src/core/notesnook.js";
import { toHtml } from "../src/core/html.js";

const json = (status, body) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const capture = (response) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return response;
  };
  return { calls, fetchImpl };
};

function assertBalanced(html) {
  const stack = [];
  const tag = /<\/?([a-z0-9]+)(?:\s[^>]*)?>/gi;
  let match;
  while ((match = tag.exec(html))) {
    const name = match[1].toLowerCase();
    if (match[0][1] === "/") {
      assert.equal(stack.pop(), name, `closing tag ${name} matches`);
    } else {
      stack.push(name);
    }
  }
  assert.deepEqual(stack, [], "every tag is closed");
}

test("client: payload has the documented shape", () => {
  const payload = buildPayload({ title: "  My   note ", body: "Hello" });
  assert.deepEqual(payload, {
    title: "My note",
    type: "note",
    source: "claude-notesnook",
    version: 1,
    content: { type: "html", data: "<p>Hello</p>" },
  });
  assert.equal("tagIds" in payload, false);
});

test("client: saveNote posts the payload with the raw inbox key", async () => {
  const { calls, fetchImpl } = capture(json(200, { success: true }));
  const result = await saveNote(
    { title: "Hello", body: "World" },
    { inboxKey: "test-key", fetchImpl },
  );

  assert.deepEqual(result, { ok: true, status: 200, confirmed: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, INBOX_URL);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "test-key");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.ok(calls[0].init.signal, "the request has a timeout signal");
  assert.deepEqual(JSON.parse(calls[0].init.body), buildPayload({ title: "Hello", body: "World" }));
});

test("client: 200 without success:true is reported as unconfirmed", async () => {
  const { fetchImpl } = capture(json(200, { ok: true }));
  const result = await saveNote({ title: "Hello", body: "World" }, { inboxKey: "k", fetchImpl });
  assert.deepEqual(result, { ok: true, status: 200, confirmed: false });
});

test("client: HTML is balanced, escaped and keeps light structure", () => {
  const html = toHtml(
    "## Heading\n- one\n- two\n\n1. first\n2. second\n\n**bold** and [a link](https://example.com/x).\n\n<script>alert(1)</script>",
  );
  assert.match(html, /<h2>Heading<\/h2>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<a href="https:\/\/example\.com\/x">a link<\/a>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script/i);
  assertBalanced(html);
});

test("client: raw HTML and javascript: links stay text", () => {
  const html = toHtml('<img src=x onerror="alert(1)"> and [x](javascript:alert(1))');
  assert.doesNotMatch(html, /<img/i);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /&lt;img src=x onerror="alert\(1\)"&gt;/);
  assertBalanced(html);
});

test("client: ampersands and unicode survive escaping", () => {
  const html = toHtml("Tom & Jerry — café ✅");
  assert.equal(html, "<p>Tom &amp; Jerry — café ✅</p>");
  assertBalanced(html);
});

test("client: empty and unbalanced bodies still produce balanced HTML", () => {
  assert.equal(toHtml(""), "<p></p>");
  const html = toHtml("<div><p>broken");
  assert.equal(html, "<p>&lt;div&gt;&lt;p&gt;broken</p>");
  assertBalanced(html);
});

test("client: title and body caps are enforced before any request", () => {
  assert.throws(() => buildPayload({ title: "x".repeat(MAX_TITLE_LENGTH + 1), body: "" }), /title must be at most/);
  assert.throws(() => buildPayload({ title: "ok", body: "x".repeat(MAX_BODY_LENGTH + 1) }), /body must be at most/);
  assert.throws(() => buildPayload({ title: "   ", body: "x" }), /title must not be empty/);
  assert.throws(() => buildPayload({ title: 42, body: "x" }), /title must be a string/);
  assert.throws(() => buildPayload({ title: "ok", body: 42 }), /body must be a string/);
});

test("client: tag count, type and names are validated", () => {
  assert.throws(() => buildPayload({ title: "t", body: "" , tags: "one" }), /tags must be an array/);
  assert.throws(
    () => buildPayload({ title: "t", body: "", tags: Array.from({ length: MAX_TAGS + 1 }, (_, i) => `tag${i}`) }, { tag1: "a".repeat(24) }),
    /At most 20 tags/,
  );
  assert.throws(() => buildPayload({ title: "t", body: "", tags: [1] }), /Each tag must be a string/);
  assert.throws(() => buildPayload({ title: "t", body: "", tags: [""] }), /must not be empty/);
  assert.throws(() => buildPayload({ title: "t", body: "", tags: ["x".repeat(65)] }), /at most 64/);
  assert.throws(() => buildPayload({ title: "t", body: "", tags: ["inbox"] }), /No tag names are configured/);
  assert.throws(
    () => buildPayload({ title: "t", body: "", tags: ["inbox"] }, { work: "b".repeat(24) }),
    /Configured tags: work/,
  );
});

test("client: tag ids and configured names become tagIds", () => {
  const id = "67AECF3B9E1398484554BC90";
  const mapped = "0123456789abcdef01234567";
  assert.throws(
    () => buildPayload({ title: "t", body: "", tags: [id, "Work", "missing"] }, { work: mapped }),
    /Unknown tag/,
  );

  const ok = buildPayload({ title: "t", body: "", tags: [id, "Work", "work"] }, { work: mapped });
  assert.deepEqual(ok.tagIds, [id.toLowerCase(), mapped]);
});

test("client: the 10 MB payload guard refuses oversized data", () => {
  assert.doesNotThrow(() => assertPayloadSize("x".repeat(10), 10));
  assert.throws(() => assertPayloadSize("x".repeat(11), 10), /10 MB limit/);
});

test("client: HTTP errors map to clear codes and messages", async () => {
  const cases = [
    [400, { error: "invalid item", details: [{ field: "title" }] }, "rejected", /rejected the note as invalid/],
    [401, { error: "unauthorized" }, "unauthorized", /rejected the inbox key/],
    [403, { error: "inbox public key not found" }, "inbox_disabled", /Inbox API is not set up/],
    [429, {}, "rate_limited", /rate limit/],
    [500, { error: "internal server error" }, "upstream", /server error \(HTTP 500\)/],
    [418, { error: "teapot" }, "unexpected_status", /HTTP 418/],
  ];
  for (const [status, body, code, message] of cases) {
    const { fetchImpl } = capture(json(status, body));
    await assert.rejects(
      saveNote({ title: "t", body: "" }, { inboxKey: "k", fetchImpl }),
      (error) => {
        assert.ok(error instanceof NotesnookError);
        assert.equal(error.code, code);
        assert.equal(error.status, status);
        assert.match(error.message, message);
        return true;
      },
    );
  }

  const { fetchImpl } = capture(json(429, {}));
  await assert.rejects(saveNote({ title: "t", body: "" }, { inboxKey: "k", fetchImpl }), (error) => {
    assert.equal(error.retryAfter, 60);
    return true;
  });
});

test("client: the inbox key never appears in an error or a result", async () => {
  const key = "nn_TEST_SECRET_1234567890";
  const bodies = [
    [400, { error: `bad key ${key}`, details: [{ message: `echo ${key}` }] }],
    [418, { error: `echo ${key}` }],
    [500, { error: `echo ${key}` }],
  ];
  for (const [status, body] of bodies) {
    const { fetchImpl } = capture(json(status, body));
    await assert.rejects(saveNote({ title: "t", body: "" }, { inboxKey: key, fetchImpl }), (error) => {
      assert.equal(error.message.includes(key), false, "message is redacted");
      assert.equal(JSON.stringify(error).includes(key), false, "error object is redacted");
      return true;
    });
  }

  const { fetchImpl } = capture(json(200, { success: true, echo: key }));
  const result = await saveNote({ title: "t", body: "" }, { inboxKey: key, fetchImpl });
  assert.equal(JSON.stringify(result).includes(key), false);

  const network = async () => {
    throw new Error(`connect failed for ${key}`);
  };
  await assert.rejects(saveNote({ title: "t", body: "" }, { inboxKey: key, fetchImpl: network }), (error) => {
    assert.equal(error.message.includes(key), false);
    return true;
  });
});

test("client: timeouts and network failures have their own codes", async () => {
  const slow = (_url, init) =>
    new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the timeout did not fire")), 1000);
      init.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("timed out", "TimeoutError"));
      });
    });
  await assert.rejects(
    saveNote({ title: "t", body: "" }, { inboxKey: "k", fetchImpl: slow, timeoutMs: 10 }),
    (error) => error.code === "timeout" && /did not answer in time/.test(error.message),
  );

  await assert.rejects(
    saveNote({ title: "t", body: "" }, { inboxKey: "k", fetchImpl: async () => Promise.reject(new TypeError("fetch failed")) }),
    (error) => error.code === "network" && /Could not reach Notesnook/.test(error.message),
  );
});

test("client: a missing inbox key is a config error and sends nothing", async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return json(200, { success: true });
  };
  await assert.rejects(saveNote({ title: "t", body: "" }, { inboxKey: "", fetchImpl }), (error) => {
    assert.equal(error.code, "config");
    return true;
  });
  assert.equal(called, false);
});
