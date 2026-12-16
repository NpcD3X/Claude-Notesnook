// Notesnook Inbox API client. One outbound host only: inbox.notesnook.com.
//
// API reference: https://notesnook.com/help/inbox-api/getting-started
// The inbox key goes in the Authorization header as a raw value (no "Bearer").
// Notesnook answers 200 {"success":true} once the note is encrypted and queued.

import { toHtml } from "./html.js";

export const INBOX_URL = "https://inbox.notesnook.com/";
export const SOURCE = "claude-notesnook";

export const MAX_TITLE_LENGTH = 200;
export const MAX_BODY_LENGTH = 100_000;
export const MAX_TAGS = 20;
export const MAX_PAYLOAD_BYTES = 10 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 20_000;

export class NotesnookError extends Error {
  constructor(message, { code = "notesnook_error", status = 0, retryAfter = 0 } = {}) {
    super(message);
    this.name = "NotesnookError";
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const clip = (value, max) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
};

const redact = (text, secret) => {
  const value = String(text);
  return secret ? value.split(secret).join("[redacted]") : value;
};

function requireText(value, name, { min = 0, max }) {
  if (typeof value !== "string") {
    throw new NotesnookError(`${name} must be a string.`, { code: "invalid_input" });
  }
  if (value.length < min) {
    throw new NotesnookError(`${name} must not be empty.`, { code: "invalid_input" });
  }
  if (value.length > max) {
    throw new NotesnookError(`${name} must be at most ${max} characters.`, { code: "invalid_input" });
  }
}

function resolveTags(tags, tagMap) {
  if (tags === undefined || tags === null) return [];
  if (!Array.isArray(tags)) {
    throw new NotesnookError("tags must be an array of strings.", { code: "invalid_input" });
  }
  if (tags.length > MAX_TAGS) {
    throw new NotesnookError(`At most ${MAX_TAGS} tags are allowed.`, { code: "invalid_input" });
  }

  const ids = [];
  for (const tag of tags) {
    if (typeof tag !== "string") {
      throw new NotesnookError("Each tag must be a string.", { code: "invalid_input" });
    }
    const name = tag.trim();
    if (!name) throw new NotesnookError("A tag must not be empty.", { code: "invalid_input" });
    if (name.length > 64) {
      throw new NotesnookError("A tag must be at most 64 characters.", { code: "invalid_input" });
    }

    let id;
    if (/^[0-9a-f]{24}$/i.test(name)) {
      id = name.toLowerCase();
    } else if (tagMap && Object.prototype.hasOwnProperty.call(tagMap, name.toLowerCase())) {
      id = tagMap[name.toLowerCase()];
    } else {
      const known = tagMap ? Object.keys(tagMap).sort() : [];
      throw new NotesnookError(
        known.length
          ? `Unknown tag "${clip(name, 40)}". Configured tags: ${known.join(", ")}.`
          : `Unknown tag "${clip(name, 40)}". No tag names are configured; use a 24-character Notesnook tag id or set NOTESNOOK_TAGS.`,
        { code: "invalid_input" },
      );
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Builds the exact JSON payload the Inbox API expects. Throws NotesnookError
 * with code "invalid_input" for bad input; the error never contains the inbox
 * key because the key is not part of this function.
 */
export function buildPayload(note, tagMap = {}) {
  const { title, body, tags } = note ?? {};
  requireText(title, "title", { min: 1, max: MAX_TITLE_LENGTH });
  if (typeof body !== "string") {
    throw new NotesnookError("body must be a string.", { code: "invalid_input" });
  }
  if (body.length > MAX_BODY_LENGTH) {
    throw new NotesnookError(`body must be at most ${MAX_BODY_LENGTH} characters.`, { code: "invalid_input" });
  }

  const payload = {
    title: title.replace(/\s+/g, " ").trim(),
    type: "note",
    source: SOURCE,
    version: 1,
    content: { type: "html", data: toHtml(body) },
  };
  if (!payload.title) {
    throw new NotesnookError("title must not be empty.", { code: "invalid_input" });
  }

  const tagIds = resolveTags(tags, tagMap);
  if (tagIds.length) payload.tagIds = tagIds;
  return payload;
}

export function assertPayloadSize(serialized, limit = MAX_PAYLOAD_BYTES) {
  const bytes = new TextEncoder().encode(serialized).length;
  if (bytes > limit) {
    throw new NotesnookError(
      `The note is larger than Notesnook's ${Math.round(MAX_PAYLOAD_BYTES / 1024 / 1024)} MB limit.`,
      { code: "invalid_input" },
    );
  }
}

/**
 * Saves one note. Returns { ok: true, status, confirmed }. `confirmed` is true
 * only when Notesnook answered {"success":true}; a 200 with an unexpected body
 * is reported as not confirmed rather than silently claimed as saved.
 *
 * @param {{title: string, body: string, tags?: string[]}} note
 * @param {{inboxKey: string, tagMap?: Record<string, string>, fetchImpl?: typeof fetch, timeoutMs?: number}} options
 */
export async function saveNote(note, options = {}) {
  const {
    inboxKey,
    tagMap = {},
    fetchImpl = fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;

  if (!inboxKey) {
    throw new NotesnookError("The Notesnook inbox key is not configured.", { code: "config" });
  }

  const payload = buildPayload(note, tagMap);
  const serialized = JSON.stringify(payload);
  assertPayloadSize(serialized);

  let response;
  try {
    response = await fetchImpl(INBOX_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: inboxKey,
      },
      body: serialized,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new NotesnookError("Notesnook did not answer in time. Try again.", { code: "timeout" });
    }
    throw new NotesnookError("Could not reach Notesnook. Check this server's network and try again.", {
      code: "network",
    });
  }

  let raw = "";
  try {
    raw = await response.text();
  } catch {
    raw = "";
  }
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    json = null;
  }

  if (response.ok) {
    return { ok: true, status: response.status, confirmed: json?.success === true };
  }

  if (response.status === 400) {
    const details = json?.details ?? json?.error ?? "";
    throw new NotesnookError(
      redact(`Notesnook rejected the note as invalid: ${clip(details, 200)}`, inboxKey),
      { code: "rejected", status: 400 },
    );
  }
  if (response.status === 401) {
    throw new NotesnookError(
      "Notesnook rejected the inbox key (missing, expired or revoked). Create a new key in Notesnook under Settings > Account > Inbox and update NOTESNOOK_INBOX_KEY.",
      { code: "unauthorized", status: 401 },
    );
  }
  if (response.status === 403) {
    throw new NotesnookError(
      "Notesnook says the Inbox API is not set up for this account. Enable it under Settings > Account > Inbox and try again.",
      { code: "inbox_disabled", status: 403 },
    );
  }
  if (response.status === 429) {
    throw new NotesnookError(
      "Notesnook's rate limit was reached (60 requests per minute). Wait a minute and try again.",
      { code: "rate_limited", status: 429, retryAfter: 60 },
    );
  }
  if (response.status >= 500) {
    throw new NotesnookError(
      `Notesnook had a server error (HTTP ${response.status}). Try again later.`,
      { code: "upstream", status: response.status },
    );
  }

  const detail = json?.error ? ` ${clip(json.error, 100)}` : "";
  throw new NotesnookError(redact(`Notesnook returned HTTP ${response.status}.${detail}`, inboxKey), {
    code: "unexpected_status",
    status: response.status,
  });
}
