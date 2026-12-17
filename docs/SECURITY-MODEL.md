# Security model

This document describes what the server protects, what it does not, and what an attacker can do in each case. It matches the code in this repository. Where something was not tested, it says so.

## Who can reach what

| Endpoint | Authentication | What it exposes |
| --- | --- | --- |
| `GET /healthz` | None | `{"ok":true,"service":"claude-notesnook"}`, or a 500 naming a missing variable. No secret. |
| `GET /.well-known/oauth-protected-resource` | None | The MCP resource URL and the authorization server URL. Public by design. |
| `GET /.well-known/oauth-authorization-server` | None | OAuth endpoint URLs and capabilities. Public by design. |
| `POST /oauth/register` | None | Dynamic client registration. Stateless; returns a signed client id. |
| `GET/POST /oauth/authorize` | Owner password on POST | The login page and the authorization code redirect. |
| `POST /oauth/token` | Client id + code/refresh token | Access and refresh tokens. |
| `POST /mcp` | Bearer access token | MCP `initialize`, `tools/list`, `tools/call`. |

There is no anonymous write path. A request to `/mcp` without a valid access token gets `401` with a `WWW-Authenticate: Bearer resource_metadata="…"` pointer, which is how Claude starts OAuth. Tokens in a query string (`?access_token=`, `?token=`) are refused with `400`, even when a valid header is also present.

## What an attacker with the URL can do

- Read the public discovery documents and the login page. Neither contains a secret.
- Register a client. Registration is signed and stateless, so it costs CPU but cannot fill storage. Only two redirect targets are accepted: `https://claude.ai/api/mcp/auth_callback` and loopback `/callback` URLs on `localhost` or `127.0.0.1`.
- Try passwords. Five wrong attempts lock the login for 15 minutes, globally. The password is compared in constant time after hashing both sides.
- Cause a denial of service: the global lockout can keep the owner out for 15 minutes, and repeated registration or login requests consume CPU. The server has no per-IP limiter in the platform-neutral core, because the core does not trust client-supplied IP headers. A host or reverse proxy can add one.
- **Not** save a note, read a note, or obtain a token, without the password or a stolen token.

## What a stolen token can do

**Access token (1 hour by default).** The holder can call `save_note` until it expires, subject to the rate limit (6 per minute by default). They can also call `tools/list`. They cannot read notes, change the password, or obtain a refresh token. The token is a signed value, so the server cannot revoke it before expiry; rotate `SIGNING_SECRET` to invalidate every access token immediately.

**Refresh token (30 days by default).** The holder can exchange it for a new access token and a new refresh token. The old refresh token is deleted on use, so the owner's next refresh fails with `invalid_grant`. That failure is the signal that a refresh token was stolen. To recover: rotate `OWNER_PASSWORD` and `SIGNING_SECRET`, and delete stored `oauth:refresh:` keys (or the storage directory/volume).

**Notesnook inbox key.** The key can post notes directly to `inbox.notesnook.com`, outside this server. It cannot read notes. Revoke it in Notesnook under **Settings > Account > Inbox** and create a new one.

**Owner password.** The holder can sign in and use the tool as the owner. Change the password, rotate `SIGNING_SECRET`, and remove the connector from Claude.

## Secrets

- The Notesnook inbox key, owner password and signing secret come only from the host's environment or secret store. They are never in the repository, a log line, a response body or a test.
- The server does not log requests or note bodies. The Node adapter logs only startup failure messages, which name a variable and never a value.
- Error text that could echo a value (for example, Notesnook's 400 `details`) is clipped and redacted against the inbox key before it reaches the client. Tests plant the key in upstream responses and assert it never appears.
- The login page and the token endpoint set `Cache-Control: no-store`. The login page has a strict Content Security Policy, no scripts, and escapes every interpolated value.
- The server never prints the owner password. The password is not stored anywhere; only its comparison result matters.

## Storage contents

Storage holds no note content. It holds:

- OAuth authorization codes, keyed by a SHA-256 hash of the code, with a 5-minute TTL.
- Refresh tokens, keyed by a SHA-256 hash of the token, with the configured TTL.
- Rate-limit counters and the login failure counter.

The file adapter hashes keys into 64-hex filenames, writes atomically (temporary file + rename), and creates files with mode `0600`. When it creates the storage directory it uses mode `0700`; the Docker image creates `/data` with the same mode. The Cloudflare KV adapter uses KV's TTL (minimum 60 seconds). KV is eventually consistent; a code or refresh token could be seen as present for a short time after deletion in another location. The server is single-owner and normally single-instance, so this is acceptable, and the code record is also single-use in the normal path.

## Network and transport

- The only outbound request is `POST https://inbox.notesnook.com/`. There is no telemetry, analytics, update check, or CIMD fetch.
- The server does not fetch the client metadata document from claude.ai, which is why it advertises DCR only and does not claim CIMD support.
- `PUBLIC_URL` must be HTTPS (HTTP is allowed only for localhost). The Node adapter binds `127.0.0.1` by default, and the Docker compose example publishes the port on `127.0.0.1:8787` only. The server listens on plain HTTP behind a TLS-terminating reverse proxy or tunnel. Do not expose port 8787 directly to the internet.
- The server sends the note to Notesnook over TLS. Notesnook's Inbox service encrypts the note with the account's PGP public key before storing it; the server never holds that key and cannot decrypt your notes.
- `Origin`, when present, must equal `PUBLIC_URL`. Claude's server-side calls send no Origin; a browser page on another origin cannot use the endpoint.

## Input and abuse limits

| Control | Value |
| --- | --- |
| Title | 1 to 200 characters |
| Body | 0 to 100,000 characters |
| Tags | 0 to 20, each up to 64 characters |
| Payload guard | 10 MB (Notesnook's documented limit) |
| MCP request body | 512 KB |
| Save rate | 6 per minute by default (1 to 30) |
| Notesnook timeout | 20 seconds |
| Login failures | 5 per 15 minutes, then locked |
| PKCE | S256 required, 43 to 128 characters |
| Authorization code | 5 minutes, single use |
| Access token | 1 hour by default |
| Refresh token | 30 days by default, rotated on use |

The HTML builder escapes all text, only links `http(s)` URLs, and opens/closes every tag itself. Raw HTML in a note stays text. This prevents both script injection and the unbalanced-tag code-block behaviour in Notesnook.

## Known limitations

- **Duplicate notes on retry.** If Notesnook accepts a note but the response is lost, Claude may retry and create a duplicate. The Inbox API has no idempotency key.
- **Rate limiting is not atomic.** The fixed-window counter reads and then writes, so concurrent requests can exceed the limit by a small amount.
- **OAuth state is read then deleted.** Authorization codes and refresh tokens are read and then deleted. Two simultaneous requests can both pass the check on KV or file storage before either delete lands, so both can succeed. The window is small, the records are short-lived, and the server is meant for one owner and one instance, but it is not a strict single-use guarantee under a deliberate race.
- **Login failures can be undercounted.** The failure counter is read, incremented and written. Parallel guesses can land between reads, so the five-attempt lockout can allow a few extra attempts.
- **No per-IP rate limit in the core.** The core does not trust `CF-Connecting-IP` or `X-Forwarded-For` because a host may not set them. Add a limit at the reverse proxy if you need one.
- **Global login lockout.** A remote attacker can keep the owner out for 15 minutes at a time. This is a deliberate trade-off for a single-user server; it never reveals whether a password was close.
- **Stateless access tokens.** They cannot be revoked individually before expiry; rotate `SIGNING_SECRET` to revoke all.
- **Single instance.** File storage is not safe for multiple processes writing the same key. KV is eventually consistent. Run one instance per owner.
- **DCR is open.** Anyone can register a client, but only the owner can authorize it with the password. Registrations are signed, so they cannot be used to fill storage.
- **Claude Code is not verified.** It uses CIMD; this server does not support CIMD by design.
- **No notebook, favorite, pinned or attachment fields.** v1 exposes one tool with title, body and tags.

## What was not tested

Checked once by hand on 17 December 2026 (not by CI, and not repeated on every change):

- A real Claude account on the Free plan connected to a deployed server, signed in, and saved one note.
- A live Cloudflare deployment on the Workers free plan with a real KV namespace, built from GitHub through the dashboard.
- A real request to `inbox.notesnook.com`: one note arrived in the Notesnook app with its heading and bullets intact.

Not tested at all:

- Claude Desktop and Claude Code as clients. The OAuth and MCP flows are covered by scripted HTTP tests, including an end-to-end run through the Node adapter.
- A Docker build or run. Docker was not available in the maintainers' environment.
- The Wrangler command-line deploy path, a Node install under systemd, and Cloudflare Tunnel or Tailscale Funnel.
- The sign-in page in browsers other than the one used for the live check (Brave, a Chromium-based browser). A header that blocked the redirect to Claude was found and fixed during that check; scripted tests cannot see browser-enforced policy, so a similar problem in another browser would not be caught by CI.

## If something goes wrong

1. Remove the connector in Claude.
2. Revoke the inbox key in Notesnook and create a new one.
3. Change `OWNER_PASSWORD` and `SIGNING_SECRET`.
4. Clear stored OAuth state (`oauth:*` keys in KV, or the storage directory/volume).
5. Check the server's health endpoint and the host's logs for unexpected requests. The server itself does not log notes or tokens.
6. If the host was compromised, rebuild it from a clean checkout and set new secrets. Do not reuse the old `SIGNING_SECRET`.
