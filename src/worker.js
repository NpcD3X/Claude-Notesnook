// Claude Notesnook - Cloudflare Worker entry point.
//
// Scaffold only: the MCP endpoint, the Notesnook client and OAuth are added in
// later pull requests. Until then every request gets an explicit 501 and no
// request can write anywhere.

const notBuilt = () =>
  new Response(
    JSON.stringify({
      error: "not_implemented",
      message: "claude-notesnook is not built yet.",
    }),
    {
      status: 501,
      headers: { "content-type": "application/json; charset=utf-8" },
    },
  );

export default {
  async fetch() {
    return notBuilt();
  },
};
