// Cloudflare Workers adapter. The Worker is a thin wrapper: it passes the
// native Request and env straight to the core, and gives the core a storage
// adapter backed by the OAUTH_KV namespace.

import { handle } from "../core/app.js";
import { kvStorage } from "./kv-storage.js";

export default {
  fetch(request, env) {
    const storage = env.OAUTH_KV ? kvStorage(env.OAUTH_KV) : undefined;
    return handle(request, env, storage);
  },
};
