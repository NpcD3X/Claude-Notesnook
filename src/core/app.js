// Platform-neutral core.
//
// Everything the server does lives under src/core and uses only Web-standard
// APIs (Request, Response, fetch, URL, crypto.subtle, TextEncoder). Hosts are
// thin adapters that turn their native request into a Request, call handle(),
// and write the Response back.
//
// This scaffold answers 501 everywhere. The MCP endpoint, the Notesnook client
// and OAuth land in later pull requests.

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

/**
 * @param {Request} request
 * @param {Record<string, string | undefined>} env
 * @param {unknown} storage
 * @returns {Promise<Response>}
 */
export async function handle(request, env, storage) {
  void request;
  void env;
  void storage;
  return notBuilt();
}
