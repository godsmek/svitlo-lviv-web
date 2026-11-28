const upstream = "https://api.svitlo-lviv.pp.ua";
const site = "https://svitlo-lviv.pp.ua";
const routes = new Map([
  ["/api/schedule", ["GET", "HEAD"]],
  ["/api/webpush/key", ["GET"]],
  ["/api/webpush/subscribe", ["POST", "DELETE"]],
  ["/api/webpush/unsubscribe", ["POST", "DELETE"]],
]);

export default {
  async fetch(request) {
    const { pathname, search } = new URL(request.url);
    const methods = routes.get(pathname);
    const headers = new Headers({ "Access-Control-Allow-Origin": site, "Cache-Control": "no-store" });
    const reply = status => new Response(null, { status, headers });
    if (!methods) return reply(404);
    if (request.method === "OPTIONS") {
      if (request.headers.get("Origin") !== site) return reply(403);
      const requested = request.headers.get("Access-Control-Request-Method");
      if (requested && !methods.includes(requested)) return reply(405);
      headers.set("Access-Control-Allow-Methods", methods.join(", "));
      headers.set("Access-Control-Allow-Headers", "Content-Type");
      headers.set("Access-Control-Max-Age", "600");
      return reply(204);
    }
    if (!methods.includes(request.method)) {
      headers.set("Allow", methods.join(", "));
      return reply(405);
    }
    try {
      const body = request.body ? await request.arrayBuffer() : undefined;
      if (body?.byteLength > 8192) return reply(413);
      const contentType = request.headers.get("Content-Type");
      const response = await fetch(upstream + pathname + search, {
        method: request.method, body, headers: contentType ? { "Content-Type": contentType } : {},
        redirect: "error", signal: AbortSignal.timeout(8000),
      });
      for (const name of ["Content-Type", "Allow", "Retry-After"]) {
        if (response.headers.has(name)) headers.set(name, response.headers.get(name));
      }
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return reply(502);
    }
  },
};
