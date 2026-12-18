# Claude Notesnook

Claude Notesnook is a small, self-hosted MCP server that lets Claude save a note into your own Notesnook account. It exposes one tool, `save_note(title, body, tags?)`, and sends the note to Notesnook's Inbox API. It is write-only: it cannot read, search, edit or delete your notes.

> **Not affiliated.** This is an independent project. It is not made by, endorsed by or associated with Notesnook (Streetwriters) or Anthropic. It only uses Notesnook's public Inbox API. **Use at your own risk; no warranty** (see [LICENSE](LICENSE)).

## Contents

1. [What it is, and what it is not](#1-what-it-is-and-what-it-is-not)
2. [Not affiliated](#2-not-affiliated)
3. [How it works](#3-how-it-works)
4. [Before you start](#4-before-you-start)
5. [Step 1: create the Notesnook inbox key](#5-step-1-create-the-notesnook-inbox-key)
6. [Step 2: choose a host](#6-step-2-choose-a-host)
7. [Step 3: install the server](#7-step-3-install-the-server)
8. [Step 4: add it to Claude](#8-step-4-add-it-to-claude)
9. [Step 5: test it](#9-step-5-test-it)
10. [Updating, rotating and uninstalling](#10-updating-rotating-and-uninstalling)
11. [Troubleshooting](#11-troubleshooting)
12. [Security, limits, configuration and FAQ](#12-security-limits-configuration-and-faq)

---

## 1. What it is, and what it is not

It is one MCP server, run by you, that gives Claude a single tool: save a note to Notesnook. You add it to Claude as a custom connector, sign in once with a password you choose, and after that Claude can save notes you ask it to save. It runs on a free Cloudflare Worker, in Docker, or as plain Node 22 on any computer you already own.

**What it is not:**

- **Not a reader.** The Notesnook Inbox API is write-only. There is no search, read, edit or delete tool, and the server never sees your existing notes.
- **Not a sync client.** It does not replace the Notesnook apps or sync your account.
- **Not multi-user.** One server belongs to one owner with one password.
- **Not a notes store.** It keeps no copy of any note. Notesnook encrypts the note on its side; the server only relays it.
- **Not an AI feature.** It does not call a model, summarise, or rewrite anything. Claude writes the note; this server validates and delivers it.
- **Not a second approval screen.** Claude already shows you the note and asks before it runs a tool. Keep that approval on. This server adds no other prompt.

## 2. Not affiliated

This is an independent, unofficial project. It is not made by, endorsed by or associated with Notesnook (Streetwriters) or Anthropic. It only uses Notesnook's public Inbox API.

- Notesnook is open source: <https://github.com/streetwriters/notesnook>
- The Inbox API guide: <https://notesnook.com/help/inbox-api/getting-started>
- Claude's connector documentation: <https://claude.com/docs/connectors/custom/add-unlisted>

No logos are used. The names Notesnook, Claude and Anthropic belong to their owners and are used only to describe what this project connects to. **Use at your own risk; there is no warranty** (see [LICENSE](LICENSE)).

## 3. How it works

```
Claude  ──MCP over HTTPS──▶  your server  ──POST──▶  inbox.notesnook.com
   │                              │                        │
   │ shows you the note           │ checks the token,      │ encrypts and queues
   │ and asks to approve          │ validates, builds HTML │ the note
   ▼                              ▼                        ▼
 you approve                 nothing is stored        your Notesnook apps
                             except OAuth state       after the next sync
```

What is stored where:

| Place | What it holds |
| --- | --- |
| This server's memory | The note, briefly, while it is converted and sent. Nothing is written to a log. |
| This server's storage (file or KV) | OAuth codes, hashed refresh tokens and rate-limit counters. **No note content.** |
| Notesnook | The note, encrypted. Only your devices can decrypt it. |
| Claude | Whatever Claude already keeps in the conversation. This server cannot read it. |

The server can see the note in plain text for the moment it takes to send it, because it has to build the HTML and call the Inbox API. It does not log the note, store it, or send it anywhere except `inbox.notesnook.com`. There is no telemetry and no analytics.

## 4. Before you start

You need:

1. **A Notesnook account with the Inbox API enabled.** The setting is in the Notesnook app under **Settings > Account > Inbox**. The Inbox API guide above walks through it.
2. **A place to run the server.** A Cloudflare account on the Workers free plan, a computer with Docker, or a computer with Node 22. A Raspberry Pi is enough.
3. **A public HTTPS URL on port 443.** Claude connects to your server from Anthropic's infrastructure, so `localhost` will not work for the real connector. You need a domain and a reverse proxy, or a tunnel. Section 6 covers this.
4. **A Claude plan that allows custom connectors.** Free allows one custom connector; paid plans allow more.

You do **not** need a credit card, a paid Cloudflare plan or a database. The server has no runtime dependencies.

## 5. Step 1: create the Notesnook inbox key

Do this once per server (or once per device you want to revoke separately).

1. Open Notesnook on desktop, the web or your phone.
2. Go to **Settings > Account > Inbox**. In the mobile app the entry is called **Inbox API** and sits in the account settings.
3. Turn on **Enable Inbox API**. If Notesnook asks about a PGP key, let it generate one, or use your own. Notesnook validates the key before saving it.
4. In the **API Keys** section, choose **Create Key**. Depending on the app version, Notesnook may already have made a default key when you turned the API on; prefer a key of your own, so you can revoke it without touching anything else that uses the Inbox API.
5. Name it something you will recognise, for example `claude-notesnook`.
6. Choose an expiry: `1 day`, `1 week`, `1 month` (the default), `1 year`, or `Never`. A shorter expiry is safer; when it expires, notes stop arriving with a 401 until you create a new key.
7. Copy the key. It is shown once. Treat it like a password.

Keep the key out of this repository, out of chat messages, and out of screenshots. You will paste it into your host's secret store in Step 3.

**To revoke it:** go back to **Settings > Account > Inbox**, find the key under **API Keys**, and delete it. Turning off **Enable Inbox API** revokes *every* key and deletes unsynced inbox items, so prefer deleting the one key.

**If notes do not arrive:** Notesnook keeps failed inbox items under **Settings > Account > Inbox > Failed inbox items**. That list names the field that failed. A note that arrives as a code block is not in that list; it means the HTML was unbalanced (this server prevents that).

**Tags (optional):** the Inbox API only accepts tag IDs, not tag names. To use a tag by name, right-click the tag in Notesnook, choose **Copy ID**, and add `name:24hexid` pairs to the optional `NOTESNOOK_TAGS` variable. You can also pass a 24-character tag ID directly in the tool call.

## 6. Step 2: choose a host

| Host | Cost | Good for | Public HTTPS |
| --- | --- | --- | --- |
| **Cloudflare Workers** | Free plan, no card | The simplest path. No server to maintain. | Built in (`*.workers.dev`) or your own domain |
| **Docker** | Free (your hardware) | A NAS, VPS or home server that already runs Docker. | You provide a reverse proxy or tunnel |
| **Plain Node 22** | Free (your hardware) | A VPS, Raspberry Pi or home server without Docker. | You provide a reverse proxy or tunnel |

All three run the same core code. The Node adapter is the one the end-to-end test suite starts as a real HTTP server; the Cloudflare adapter runs the same suite with a fake KV binding.

### Claude needs a public HTTPS URL on port 443

Claude connects from Anthropic's infrastructure, not from your browser. A private `http://192.168.1.20:8787` URL will not work. You need one of:

- **A domain with a reverse proxy** (for example Caddy) that terminates HTTPS on port 443 and forwards to the server on `127.0.0.1:8787`.
- **A tunnel** (for example Cloudflare Tunnel or Tailscale Funnel) that gives your local server a public HTTPS hostname.
- **Cloudflare Workers**, which gives you a public HTTPS URL without a proxy.

`PUBLIC_URL` must be that public origin, with no path and no trailing slash: `https://notes.example.com`, not `https://notes.example.com/mcp` and not `http://localhost:8787` (except for a local test). The server refuses `http://` except on localhost, and it refuses the example domain.

## 7. Step 3: install the server

Clone the repository once:

```bash
git clone https://github.com/NpcD3X/Claude-Notesnook-Connector.git
cd Claude-Notesnook-Connector
```

Generate two values now:

```bash
openssl rand -base64 48   # SIGNING_SECRET
openssl rand -base64 24   # OWNER_PASSWORD (or use a long passphrase you remember)
```

`SIGNING_SECRET` signs OAuth tokens, client registrations and the login form. Keep it stable: changing it signs everyone out and makes Claude register again. `OWNER_PASSWORD` is what you type when Claude asks you to sign in. It must be at least 12 characters.

The full list of variables is in [section 12](#configuration-reference).

### 7a. Cloudflare Workers

There are two ways in. **Option 1 (dashboard, no command line)** was run end to end on a real Cloudflare account on 17 December 2026: deploy, sign in from Claude, one note delivered. **Option 2 (Wrangler)** follows Cloudflare's documentation and is **not tested by the maintainers**. Both use the same Worker code.

#### Option 1: from the Cloudflare dashboard, with a GitHub-linked build

1. Put the code in a GitHub repository you own (Cloudflare builds from a repository connected to your GitHub account). The maintainer built from the original repository; a fork should work the same way but was not tried.
2. In the Cloudflare dashboard, go to **Storage & databases > KV > Create namespace**. Name it anything, for example `claude-notesnook-oauth`, and copy its **ID**. The ID is an identifier, not a secret.
3. Go to **Workers & Pages > Create > Import a repository** and pick the repository. Use:
   - **Worker name:** `claude-notesnook`
   - **Production branch:** `main`
   - **Build command:** leave empty
   - **Deploy command**, with your own KV ID in place of `YOUR_KV_NAMESPACE_ID`:

     ```
     sed -i "s/REPLACE_WITH_KV_NAMESPACE_ID/YOUR_KV_NAMESPACE_ID/" deploy/cloudflare/wrangler.toml && npx wrangler deploy --config deploy/cloudflare/wrangler.toml
     ```

     The build checks out a fresh copy each time, so the placeholder in the repository stays untouched.
   - Leave builds for non-production branches **off**, and do **not** turn on Cloudflare Access for this Worker: it would block Claude's requests.
4. When the first build finishes, open the Worker's **Settings > Variables and Secrets** and add four values, each of type **Secret**: `NOTESNOOK_INBOX_KEY`, `OWNER_PASSWORD`, `SIGNING_SECRET` and `PUBLIC_URL` (`https://claude-notesnook.<your-subdomain>.workers.dev`, no trailing slash). Each one you add creates a new deployed version by itself.
5. Open `https://claude-notesnook.<your-subdomain>.workers.dev/healthz`. Expected: `{"ok":true,"service":"claude-notesnook"}`. The Worker's overview page can say "No URLs enabled" even when this address works, so trust `/healthz`.
6. **Updates:** a merge or push to `main` should start a new build. If you changed something and no new build appears under **Deployments** or **Builds**, start one from the **Builds** page. In the maintainer's run a merge did not start a build on its own, so check before assuming a change is live.

The connector URL is `https://claude-notesnook.<your-subdomain>.workers.dev/mcp`.

#### Option 2: with Wrangler from your computer

1. Install Node 22 or newer and log in to Cloudflare:

   ```bash
   npx wrangler login
   ```

2. Create the KV namespace that stores OAuth state:

   ```bash
   npx wrangler kv namespace create OAUTH_KV
   ```

   Copy the `id` it prints.

3. Open `deploy/cloudflare/wrangler.toml` and replace `REPLACE_WITH_KV_NAMESPACE_ID` with that id.

4. Set the three secrets. Wrangler prompts for each value, so the value is not in your shell history:

   ```bash
   npx wrangler secret put NOTESNOOK_INBOX_KEY --config deploy/cloudflare/wrangler.toml
   npx wrangler secret put OWNER_PASSWORD      --config deploy/cloudflare/wrangler.toml
   npx wrangler secret put SIGNING_SECRET      --config deploy/cloudflare/wrangler.toml
   ```

5. Deploy once to learn your URL:

   ```bash
   npx wrangler deploy --config deploy/cloudflare/wrangler.toml
   ```

   Wrangler prints a URL such as `https://claude-notesnook.<your-subdomain>.workers.dev`. That is your public origin.

6. Set `PUBLIC_URL` to that origin (no trailing slash). This also deploys the new version:

   ```bash
   npx wrangler secret put PUBLIC_URL --config deploy/cloudflare/wrangler.toml
   ```

   If you use a custom domain instead, set `PUBLIC_URL` to the custom origin and add the route or domain in the Cloudflare dashboard.

7. Check it:

   ```bash
   curl -fsS https://claude-notesnook.<your-subdomain>.workers.dev/healthz
   ```

   Expected: `{"ok":true,"service":"claude-notesnook"}`. A 500 with `server_misconfigured` names the missing variable.

The connector URL is `https://claude-notesnook.<your-subdomain>.workers.dev/mcp`.

**Free plan:** the Worker and KV namespace fit the Workers free plan. No card is required. Cloudflare's free-plan quotas apply; see <https://developers.cloudflare.com/workers/platform/pricing/>.

**Optional local test before deploying:** create `deploy/cloudflare/.dev.vars` (it is gitignored) with the four variables, then run `npx wrangler dev --config deploy/cloudflare/wrangler.toml`. Use `PUBLIC_URL=http://localhost:8787` for that local test only. The maintainers did not run this command.

### 7b. Docker

> **Docker not verified.** Docker is not installed in the maintainers' environment. The Dockerfile and compose file are written to the documented Node 22 and Compose v2 behaviour, but the image was not built here.

1. Copy the example environment file and fill it in:

   ```bash
   cp deploy/docker/.env.example deploy/docker/.env
   chmod 600 deploy/docker/.env
   ```

   Edit `deploy/docker/.env` and set `NOTESNOOK_INBOX_KEY`, `OWNER_PASSWORD`, `SIGNING_SECRET` and `PUBLIC_URL`. Do not commit `.env`; it is gitignored.

2. Build and start:

   ```bash
   docker compose -f deploy/docker/compose.yaml up -d --build
   ```

   The image runs as the `node` user and keeps OAuth state in the named volume `claude-notesnook-data` mounted at `/data`. The compose example publishes the port on `127.0.0.1:8787` only, so it is not exposed on other interfaces; the image sets `HOST=0.0.0.0` inside the container so the published port can reach it.

3. Check it:

   ```bash
   curl -fsS http://127.0.0.1:8787/healthz
   ```

4. Put it behind HTTPS. For example, with Caddy on the same machine:

   ```
   notes.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

   Then set `PUBLIC_URL=https://notes.example.com` in `.env`, restart with `docker compose -f deploy/docker/compose.yaml up -d`, and check `https://notes.example.com/healthz`.

5. The connector URL is `https://notes.example.com/mcp`.

To see logs: `docker compose -f deploy/docker/compose.yaml logs -f`. The server does not log notes or secrets.

### 7c. Plain Node 22 on a VPS, Raspberry Pi or home server

> The server code and this adapter are covered by the end-to-end test. The maintainers did not run this exact installation on a VPS or Pi.

1. Install Node 22 or newer (`node --version`). On a Raspberry Pi, use a 64-bit OS and the official Node binaries or your distribution's Node 22 package.

2. Create a directory for the code and a directory for OAuth state:

   ```bash
   sudo mkdir -p /opt/claude-notesnook /var/lib/claude-notesnook
   sudo chown "$USER" /opt/claude-notesnook /var/lib/claude-notesnook
   git clone https://github.com/NpcD3X/Claude-Notesnook-Connector.git /opt/claude-notesnook
   ```

3. Create an environment file that only your user can read:

   ```bash
   sudo install -m 600 -o "$USER" -g "$(id -gn)" /dev/null /etc/claude-notesnook.env
   sudoedit /etc/claude-notesnook.env
   ```

   The file is owned by your user so the foreground test can read it; systemd reads it as root. Put these lines in it, with your own values:

   ```
   NOTESNOOK_INBOX_KEY=your-inbox-key
   OWNER_PASSWORD=your-long-password
   SIGNING_SECRET=your-openssl-rand-value
   PUBLIC_URL=https://notes.example.com
   STORAGE_DIR=/var/lib/claude-notesnook
   ```

4. Try it in the foreground:

   ```bash
   set -a
   . /etc/claude-notesnook.env
   set +a
   node /opt/claude-notesnook/src/adapters/node.js
   ```

   It prints `claude-notesnook listening on port 8787` and binds `127.0.0.1` by default. In another terminal:

   ```bash
   curl -fsS http://127.0.0.1:8787/healthz
   ```

5. Keep it running with systemd. Save this as `/etc/systemd/system/claude-notesnook.service` (adjust paths if yours differ):

   ```ini
   [Unit]
   Description=Claude Notesnook MCP server
   After=network.target

   [Service]
   User=claude-notesnook
   WorkingDirectory=/opt/claude-notesnook
   EnvironmentFile=/etc/claude-notesnook.env
   ExecStart=/usr/bin/node /opt/claude-notesnook/src/adapters/node.js
   Restart=on-failure
   NoNewPrivileges=true
   PrivateTmp=true
   ProtectSystem=strict
   ReadWritePaths=/var/lib/claude-notesnook

   [Install]
   WantedBy=multi-user.target
   ```

   Create the service user, install the unit, and enable it:

   ```bash
   sudo useradd --system --home /var/lib/claude-notesnook --shell /usr/sbin/nologin claude-notesnook
   sudo chown -R claude-notesnook /var/lib/claude-notesnook
   sudo systemctl daemon-reload
   sudo systemctl enable --now claude-notesnook
   ```

   The maintainers did not run this unit.

6. Put it behind HTTPS. With Caddy:

   ```
   notes.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

   Reload Caddy after editing its config (`sudo systemctl reload caddy`). Caddy obtains a certificate automatically when the domain points at the machine and ports 80 and 443 are reachable. Then check `https://notes.example.com/healthz`.

   With Cloudflare Tunnel, create a tunnel in the Cloudflare dashboard (**Networking > Tunnels**), add a **Published application** route to `http://localhost:8787` on a hostname you control, and use that hostname as `PUBLIC_URL`. The maintainers did not run a tunnel.

   With Tailscale Funnel (beta), run `tailscale funnel 8787` on the server and use the `https://<machine>.<tailnet>.ts.net` URL it prints as `PUBLIC_URL`. Funnel requires MagicDNS, HTTPS certificates and the funnel node attribute in your tailnet policy. The maintainers did not run Funnel.

7. The connector URL is `https://notes.example.com/mcp` (or your tunnel hostname plus `/mcp`).

## 8. Step 4: add it to Claude

These steps follow Claude's custom connector documentation. A real Claude account on the Free plan was connected to a real deployment on 17 December 2026 and a note arrived in Notesnook. The button labels below come from Claude's documentation and may differ slightly from what you see.

1. Open Claude's connectors page: <https://claude.ai/customize/connectors>.
2. Choose **Add**, then **Add custom connector**.
3. Enter the server URL, including the path: `https://notes.example.com/mcp` (or your Workers URL plus `/mcp`). Give it a name such as `Notesnook`.
4. Click **Continue**. Claude reads the server's discovery documents and selects OAuth (DCR) automatically. Keep the detected sign-in option.
5. Click **Add**, then **Connect**.
6. Claude opens a sign-in page served by your server. Type the `OWNER_PASSWORD` you set in Step 3. The page shows the host you will return to; it should be `claude.ai`.
7. Back in Claude, open the connector's settings and set the `save_note` tool to **ask each time**. Do not choose **Always allow**. Keep the approval on so you see every note before it is saved.
8. If you use **Research** mode, turn this connector off for research chats. A research run can call tools many times; this server rate-limits, but the safest choice is to leave `save_note` out of research.

On the Free plan you can add one custom connector. On paid plans you can add more. Add it once in Claude; the Claude apps that support custom connectors use the same connector, so you do not run a separate server per device.

**If the connector cannot connect,** see [Troubleshooting](#11-troubleshooting). The most common cause is a `PUBLIC_URL` that does not match the URL you typed into Claude exactly.

## 9. Step 5: test it

1. In a Claude chat with the connector enabled, ask:

   > Save a note to Notesnook titled "MCP test" with the body "Hello from Claude."

2. Claude shows the note and asks to run `save_note`. Approve it.
3. Claude reports that the note was saved. The tool result says it will appear after the next sync.
4. Open Notesnook and sync. The note `MCP test` should be there.
5. If it is not, check **Settings > Account > Inbox > Failed inbox items** in Notesnook. If the note is not in either place, check the server's health endpoint and the troubleshooting table.

You can also check the server directly:

```bash
curl -fsS https://notes.example.com/healthz
# {"ok":true,"service":"claude-notesnook"}
```

A 401 from `/mcp` without a token is expected and healthy; it is how Claude starts the OAuth flow.

## 10. Updating, rotating and uninstalling

### Update the server

```bash
cd /opt/claude-notesnook     # or your clone
git pull
```

Then restart the service (systemd), let the GitHub-linked build run on Cloudflare (or start one from the **Builds** page if none appears), rebuild the container (`docker compose -f deploy/docker/compose.yaml up -d --build`), or redeploy the Worker (`npx wrangler deploy --config deploy/cloudflare/wrangler.toml`). OAuth state and existing refresh tokens survive an update as long as the storage directory/volume/KV namespace and `SIGNING_SECRET` stay the same.

### Rotate the Notesnook inbox key

1. Create a new key in Notesnook (**Settings > Account > Inbox > Create Key**).
2. Replace `NOTESNOOK_INBOX_KEY` in your secret store or environment file.
3. Restart the server.
4. Delete the old key in Notesnook.

The server does not need to re-register with Claude for this.

### Rotate the owner password

1. Change `OWNER_PASSWORD` in your secret store or environment file.
2. Restart the server.

Existing access tokens remain valid until they expire (one hour by default), and existing refresh tokens keep working. To sign every client out immediately, also rotate `SIGNING_SECRET` and clear the stored refresh tokens:

- **Cloudflare KV:** delete keys with the prefix `oauth:refresh:` (and `oauth:code:` while you are there).
- **File storage:** stop the server and delete the files in `STORAGE_DIR`.
- **Docker:** stop the container and remove the `claude-notesnook-data` volume.

Rotating `SIGNING_SECRET` invalidates access tokens and the signed client registrations, so remove the connector in Claude and add it again.

### Uninstall

1. Remove the connector in Claude (**your connectors > the connector's menu > Remove**).
2. Revoke the inbox key in Notesnook.
3. Delete the server:
   - Cloudflare: `npx wrangler delete --config deploy/cloudflare/wrangler.toml`, then delete the `OAUTH_KV` namespace in the dashboard.
   - Docker: `docker compose -f deploy/docker/compose.yaml down -v`.
   - Node: stop and disable the service, then delete the code and `STORAGE_DIR`.
4. Optionally turn off **Enable Inbox API** in Notesnook. This revokes every key and deletes unsynced inbox items, so only do it if you want that.

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| **"Couldn't reach the MCP server"** | Claude cannot reach the URL. | The URL must be `https://…/mcp` on port 443 and reachable from the public internet. Check `/healthz` from another network. Check the tunnel or reverse proxy. On Cloudflare, check that the Worker is deployed and the route matches. |
| **"Authorization with the MCP server failed"** | `PUBLIC_URL` does not match the connector URL's origin, or discovery failed. | `PUBLIC_URL` must be the exact origin you typed into Claude (scheme + host + port, no path, no trailing slash). Remove the connector and add it again after fixing it. |
| **401 on every MCP call** | The access token expired and the refresh failed, or storage is unavailable. | Reconnect the connector. Check `/healthz`; a 500 `server_misconfigured` names the missing setting. On Cloudflare, check the `OAUTH_KV` binding. On Node/Docker, check that `STORAGE_DIR` is writable. |
| **429 from the server** | More than 6 `save_note` calls in a minute (default). | Wait a minute. Raise `RATE_LIMIT_PER_MINUTE` (maximum 30) only if you need to. |
| **429 from Notesnook** | Notesnook's own limit is 60 requests per minute per IP. | Wait a minute. This server's default limit is far below it. |
| **The note arrives as a code block** | The HTML sent to Notesnook was unbalanced. | This server builds balanced HTML itself, so this should not happen. Open an issue with the note body that caused it (remove anything private first). |
| **Nothing appears in Notesnook** | The key expired or was revoked, the Inbox API is off, or the note failed after acceptance. | Create a new key and update the secret. Check **Settings > Account > Inbox > Failed inbox items**. Check the key's expiry. |
| **500 `server_misconfigured`** | A required variable is missing or too weak. | The response names the variable and the rule, never the value. Set it and restart. `healthz` gives the same message. |
| **The sign-in page says the form expired** | More than 15 minutes passed, the server restarted and lost in-memory state, or the system clock is wrong. | Start again from Claude. Use file/KV storage, not memory. Check the server clock. |
| **"Unknown tag"** | The tag name is not configured and is not a 24-character ID. | Add `NOTESNOOK_TAGS=name:24hexid` or pass the tag ID. |
| **"title/body must be at most …"** | The note exceeds the caps (200 title characters, 100,000 body characters, 20 tags). | Shorten the note or split it. |
| **Docker: permission denied on `/data`** | A bind mount is owned by another user. | Use the named volume from the compose file, or `chown 1000:1000` the bind-mount directory. |
| **Correct password, but the sign-in page does nothing** | An older version of this server blocked the redirect back to Claude in Chromium-based browsers (seen in Brave). A wrong password still showed an error, which made it look like a password problem. | Update to the current version and redeploy. |
| **Cloudflare: my change is not live** | The GitHub push did not start a build. | Look under **Deployments**. If the newest one is older than your change, start a build from the **Builds** page. |
| **Cloudflare: "No URLs enabled" on the overview page** | The overview can lag behind the real setting. | Open `/healthz` on the workers.dev address. If it answers, the address is on. |
| **Cloudflare: KV id error on deploy** | The placeholder id is still in `wrangler.toml`. | Run `npx wrangler kv namespace create OAUTH_KV` and paste the id. |
| **Claude shows "No tools"** | The connector connected but the tool list failed. | Check `/mcp` returns 401 without a token (expected), then reconnect. Check the Worker logs with `npx wrangler tail`. |

## 12. Security, limits, configuration and FAQ

### Security model in one page

- **Closed by default.** Every `/mcp` request needs a bearer token issued by this server. There are no anonymous writes.
- **One owner.** The only login is the owner password. There is no sign-up and no second account.
- **OAuth, because Claude requires it.** Dynamic client registration, PKCE S256, a 401 with a `resource_metadata` pointer, a form-encoded token endpoint, and rotating refresh tokens. Tokens are never accepted in a URL or query string.
- **Short-lived access, rotating refresh.** Access tokens last one hour by default. Refresh tokens are opaque, stored as hashes, and rotated on every use; replaying an old one returns `invalid_grant`.
- **Brute-force limit.** Five wrong passwords lock the login for 15 minutes. The comparison is constant-time after hashing both sides.
- **Secrets only in the environment.** The inbox key, owner password and signing secret are never in the repository, logs, responses or error messages. Error text that could echo a secret is redacted.
- **Small blast radius.** The only outbound call is `https://inbox.notesnook.com/`. The server has no telemetry and no other third-party calls. It cannot read your notes.
- **Bounded input.** Title 200 characters, body 100,000 characters, 20 tags, a 10 MB payload guard, a 20-second Notesnook timeout, and a 6-per-minute default save limit.

The full threat model, including what an attacker with the URL or a stolen token can do, is in [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

### Limits

| Limit | Value | Where |
| --- | --- | --- |
| Title | 1 to 200 characters | Server validation |
| Body | 0 to 100,000 characters | Server validation |
| Tags | 0 to 20, each up to 64 characters | Server validation |
| Payload | 10 MB | Notesnook's documented Inbox limit; also guarded by the server |
| Save rate | 6 per minute by default (1 to 30) | Server, per owner |
| Notesnook rate | 60 per minute per IP | Notesnook |
| Request timeout | 20 seconds | Server to Notesnook |
| Access token | 1 hour by default (5 minutes to 24 hours) | Server |
| Refresh token | 30 days by default (1 hour to 366 days) | Server |
| MCP request body | 512 KB | Server |

### Configuration reference

All values come from the environment. Required values stop the server if missing or too weak.

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `NOTESNOOK_INBOX_KEY` | Yes | — | The Notesnook Inbox API key from Step 1. |
| `OWNER_PASSWORD` | Yes | — | The password you type in the Claude sign-in page. At least 12 characters; not a common placeholder. |
| `SIGNING_SECRET` | Yes | — | Signs access tokens, client registrations and the login form. At least 32 characters. Generate with `openssl rand -base64 48`. |
| `PUBLIC_URL` | Yes | — | The public HTTPS origin, no path or trailing slash, for example `https://notes.example.com`. `http://` is allowed only for `localhost`/`127.0.0.1`. The example domain is refused. |
| `NOTESNOOK_TAGS` | No | empty | Comma-separated `name:24hexid` pairs, for example `work:0123456789abcdef01234567`. |
| `RATE_LIMIT_PER_MINUTE` | No | `6` | `save_note` calls per minute, 1 to 30. |
| `ACCESS_TOKEN_TTL_SECONDS` | No | `3600` | Access token lifetime, 300 to 86400. |
| `REFRESH_TOKEN_TTL_SECONDS` | No | `2592000` | Refresh token lifetime, 3600 to 31622400. |
| `STORAGE_DIR` | No | `./data` | Node file storage directory. The Docker image uses `/data`. |
| `PORT` | No | `8787` | Node listen port. |
| `HOST` | No | `127.0.0.1` | Node listen address. The Docker image sets `0.0.0.0` inside the container. |
| `OAUTH_KV` | Cloudflare only | — | KV binding name in `wrangler.toml`. The adapter reads it automatically. |

The server refuses to start (Node) or returns `500 server_misconfigured` (Cloudflare) when a required value is missing or too weak. The message names the variable and the rule, never the value.

### FAQ

**Can it read or search my notes?**
No. The Inbox API is write-only, and the server has no read tool. It cannot see notes you already have.

**Can more than one person use one server?**
No. It is a single-owner server. Run one instance per person if you need more.

**Does it store my notes?**
No. It holds a note in memory while it sends it. Storage holds only OAuth state and rate counters.

**Does it use AI or send my notes to a model?**
No. Claude writes the note; this server validates and delivers it. It calls no model.

**Why OAuth for a single user?**
Because Claude's custom connectors require OAuth or a static credential, and this project does not want anonymous writes. OAuth also gives you short-lived tokens and a clean revoke path.

**Can I use a different host?**
Yes. The core is platform-neutral. A host needs a small adapter and a storage implementation; Node 22 and Cloudflare Workers are included.

**Does it cost money?**
The Cloudflare path fits the free plan and needs no card. Docker and Node use hardware you already have. There are no paid services in the design.

**Does it work with Claude Code?**
Not verified. Claude Code uses its own client metadata document (CIMD); this server deliberately does not fetch third-party metadata, so it advertises DCR only. Use claude.ai, Desktop or mobile.

**Can I save attachments, notebooks or favorites?**
No. v1 has one tool and sends a title, a body and optional tags. Notebook and favorite fields are not exposed.

**What markup can the body use?**
Plain text with light Markdown: `##` headings, `-` bullets, `1.` steps, `>` quotes, `**bold**` and `[text](https://url)`. Raw HTML is escaped, never passed through, so a stray tag cannot turn the note into a code block.

**How do I know it is working?**
`curl -fsS https://your-host/healthz` returns `{"ok":true,"service":"claude-notesnook"}`, and a test note appears in Notesnook after a sync.

### Contributing

- Node 22 or newer, no install step: `node tests/run.mjs`. `ONLY=<text>` runs matching tests.
- No runtime dependencies. Ask before adding one.
- Keep one change per pull request, include tests, and never commit a secret, a real account id or a personal URL.
- The CI check is named `tests` and runs on Node 22 with read-only repository permissions.
- Security reports: do not open a public issue with a working exploit. Contact the maintainer through the repository's private security advisory page.

### Licence

MIT. See [LICENSE](LICENSE).
