# Claude Notesnook

An open-source, self-hostable [MCP](https://modelcontextprotocol.io) server that lets Claude save a note into **your own** Notesnook account through the Notesnook Inbox API. It exposes one tool, `save_note(title, body, tags?)`, and it is write-only: the Inbox API cannot read notes, so the server cannot search or read them.

> **Not affiliated.** This is an independent project. It is not made by, endorsed by or associated with Notesnook (Streetwriters) or Anthropic. It only uses Notesnook's public Inbox API. **Use at your own risk; no warranty** (see [LICENSE](LICENSE)).

## How it works

```
Claude  ->  your server (this project)  ->  Notesnook Inbox API
```

Claude calls `save_note` over MCP. This server checks the request, converts the note to balanced HTML, and posts it to `inbox.notesnook.com` with your inbox key. Notesnook encrypts the note and queues it; it appears in your Notesnook apps after the next sync. The server keeps no copy of the note. Its only outbound request is to `inbox.notesnook.com`; there is no telemetry.

## Status

Under construction. The repository now has the platform-neutral core (`src/core/`), the Notesnook client, the MCP endpoint with `save_note`, a Node adapter, a Cloudflare Workers adapter, and deployment examples. The OAuth login is not built yet, so no Claude client can sign in and the server is not usable. **Do not deploy it yet.** OAuth, the hosting guide and the self-hosting walkthrough are being added in reviewed steps.

## Layout

```
src/core/                  all logic, Web-standard APIs only
src/adapters/node.js       Node 22+ (node:http), no dependencies
src/adapters/cloudflare.js Cloudflare Workers entry point
deploy/cloudflare/         wrangler.toml (placeholders only)
deploy/docker/             Dockerfile, compose example, .env.example
tests/                     dependency-free test runner
```

The core exports `handle(request, env, storage) -> Response`. A host adapter only has to turn its native request into a `Request`, call `handle`, and write the `Response` back. Cloudflare is one free option, not a requirement.

## Development

Node 22 or newer, no install step:

```
node tests/run.mjs
```

`ONLY=<text>` runs the tests whose name contains `<text>`. The CI check is named `tests`.

## Licence

MIT. See [LICENSE](LICENSE).
