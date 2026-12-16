# Claude Notesnook

An open-source, self-hostable [MCP](https://modelcontextprotocol.io) server that lets Claude save a note into **your own** Notesnook account through the Notesnook Inbox API.

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by Notesnook or Anthropic. It uses their public APIs and names only to describe what it connects to. **Use at your own risk.**

## What it is

One Cloudflare Worker, one tool:

| Tool | What it does |
| --- | --- |
| `save_note(title, body, tags?)` | Saves one note to your Notesnook inbox. |

- **Write-only.** The Inbox API can add notes but cannot read them, so there is no search or read tool and the server never sees your notes.
- **You approve every note.** Claude shows the note and asks before it calls the tool. This server adds no second approval screen.
- **Single user.** v1 is designed for one owner, signed in through OAuth. There are no anonymous writes.
- **Free tier only.** It is designed to run on Cloudflare Workers' free plan: no card, no paid services, no database add-ons.
- **No telemetry.** The only outbound request is to `inbox.notesnook.com`.

## Status

v1 is being built in small, reviewed steps. This repository currently contains only the scaffold: there is no working tool yet, so do not deploy it. Setup instructions will be added once v1 is complete.

## Design

These are the v1 requirements the code is being built against. They are not all implemented yet.

- **One tool, validated input.** `save_note` takes a title, a body and optional tags. Title and body have size caps, the tag count is capped, and every input error gets a clear message.
- **No open server.** Every MCP request needs a bearer token issued by this server. The token endpoint uses OAuth 2.0 with PKCE (S256) and rotating refresh tokens. Tokens are never accepted in a URL or query string.
- **Secrets stay in Cloudflare.** The Notesnook inbox key and the owner login secret are Cloudflare secrets, set with `wrangler secret put`. They are never in the repository, logs or error messages.
- **Safe HTML.** The body is converted to balanced, escaped HTML before it is sent, because Notesnook turns unbalanced HTML into a code block.
- **Gentle on the API.** Requests are rate-limited well under Notesnook's limit of 60 per minute.

## Requirements

- A Notesnook account with the Inbox API enabled.
- A Cloudflare account on the Workers free plan (no card required).
- Claude with custom connectors (claude.ai, desktop or mobile).

## Licence

MIT. See [LICENSE](LICENSE).
