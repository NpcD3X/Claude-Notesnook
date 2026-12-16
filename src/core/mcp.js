// MCP over Streamable HTTP, JSON-RPC 2.0. Stateless: no session id is issued,
// and GET/DELETE are not offered, which the transport allows.

import {
  MAX_BODY_LENGTH,
  MAX_TAGS,
  MAX_TITLE_LENGTH,
  NotesnookError,
  saveNote,
} from "./notesnook.js";
import { checkRateLimit } from "./ratelimit.js";

export const SERVER_INFO = Object.freeze({ name: "claude-notesnook", version: "0.1.0" });
export const TOOL_NAME = "save_note";
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(["2025-06-18", "2025-03-26", "2024-11-05"]);
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const clip = (value, max) => {
  const text = String(value);
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
};

const rpcError = (id, code, message) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

const rpcResult = (id, value) => ({ jsonrpc: "2.0", id, result: value });

export const SAVE_NOTE_TOOL = Object.freeze({
  name: TOOL_NAME,
  title: "Save a note to Notesnook",
  description:
    "Save one note to the owner's Notesnook inbox. Use it only when the user asks to save something. " +
    "The note appears in Notesnook after the next sync. This server is write-only: it cannot read, search, edit or delete notes. " +
    "Tags are optional; use a tag name configured on this server or a 24-character Notesnook tag id.",
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        minLength: 1,
        maxLength: MAX_TITLE_LENGTH,
        description: "Short note title.",
      },
      body: {
        type: "string",
        maxLength: MAX_BODY_LENGTH,
        description:
          "Note body as plain text. Light Markdown is supported: ## headings, - bullets, 1. steps, **bold**, [text](https://url).",
      },
      tags: {
        type: "array",
        items: { type: "string", maxLength: 64 },
        maxItems: MAX_TAGS,
        description: "Optional tag names or 24-character Notesnook tag ids.",
      },
    },
    required: ["title", "body"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
});

function initializeResult(params) {
  const requested = params && typeof params === "object" ? params.protocolVersion : undefined;
  const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
    ? requested
    : LATEST_PROTOCOL_VERSION;
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
    instructions:
      "This server saves notes to Notesnook. It is write-only: it cannot read, search, edit or delete notes. " +
      "Call save_note only when the user asks to save something.",
  };
}

async function callTool(id, params, config, storage) {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return rpcError(id, -32602, "Invalid params: expected an object.");
  }
  if (params.name !== TOOL_NAME) {
    return rpcError(id, -32602, `Unknown tool: ${clip(params.name, 64)}`);
  }
  const args = params.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return rpcError(id, -32602, "Invalid params: arguments must be an object.");
  }

  const limit = await checkRateLimit(storage, {
    name: "save_note",
    limit: config.rateLimitPerMinute,
    windowSeconds: 60,
  });
  if (!limit.allowed) {
    return rpcResult(id, {
      content: [
        { type: "text", text: `Rate limit reached. Try again in ${limit.retryAfter} seconds.` },
      ],
      isError: true,
    });
  }

  try {
    const saved = await saveNote(
      { title: args.title, body: args.body, tags: args.tags },
      { inboxKey: config.notesnookKey, tagMap: config.tagMap },
    );
    const title = String(args.title).replace(/\s+/g, " ").trim();
    const text = saved.confirmed
      ? `Saved "${title}" to Notesnook. It will appear in the app after the next sync.`
      : `Notesnook accepted "${title}" (HTTP ${saved.status}) but did not confirm it. Check Settings > Account > Inbox > Failed inbox items.`;
    return rpcResult(id, { content: [{ type: "text", text }], isError: false });
  } catch (error) {
    if (error instanceof NotesnookError) {
      return rpcResult(id, { content: [{ type: "text", text: error.message }], isError: true });
    }
    return rpcResult(id, {
      content: [{ type: "text", text: "The note could not be saved because of an unexpected server error." }],
      isError: true,
    });
  }
}

/**
 * Handles one decoded JSON-RPC message.
 * Returns { notification: true } or { body }.
 */
export async function handleRpc(message, config, storage) {
  if (Array.isArray(message)) {
    return { body: rpcError(null, -32600, "Batch requests are not supported.") };
  }
  if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    const id = message && typeof message === "object" ? message.id : null;
    return { body: rpcError(id, -32600, "Invalid Request") };
  }

  if (!("id" in message)) {
    // notifications/initialized, notifications/cancelled and progress reports
    // need no reply. Unknown notifications are ignored, as the spec allows.
    return { notification: true };
  }

  const { id } = message;
  if (typeof id !== "string" && typeof id !== "number" && id !== null) {
    return { body: rpcError(null, -32600, "Invalid Request") };
  }

  switch (message.method) {
    case "initialize":
      return { body: rpcResult(id, initializeResult(message.params)) };
    case "ping":
      return { body: rpcResult(id, {}) };
    case "tools/list":
      return { body: rpcResult(id, { tools: [SAVE_NOTE_TOOL] }) };
    case "tools/call":
      return { body: await callTool(id, message.params, config, storage) };
    default:
      return { body: rpcError(id, -32601, `Method not found: ${clip(message.method, 64)}`) };
  }
}
