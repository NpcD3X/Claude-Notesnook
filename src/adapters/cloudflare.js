// Cloudflare Workers adapter. The Worker is a thin wrapper: it passes the
// native Request and env straight to the core.

import { handle } from "../core/app.js";

export default {
  fetch(request, env) {
    return handle(request, env, undefined);
  },
};
