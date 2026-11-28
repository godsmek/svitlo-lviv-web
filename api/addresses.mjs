import { addressLookup } from "../address-api.js";

export default async function handler(request, response) {
  const origin = "https://svitlo-lviv.pp.ua";
  response.setHeader("Access-Control-Allow-Origin", origin);
  if (request.method === "OPTIONS") {
    response.statusCode = 204;
    response.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    response.end();
    return;
  }

  const url = new URL(request.url, "https://address-proxy.invalid");
  const source = await addressLookup(new Request(url, { method: request.method }));
  response.statusCode = source.status;
  for (const [name, value] of source.headers) response.setHeader(name, value);
  if (source.ok) response.setHeader("Vercel-CDN-Cache-Control", "public, s-maxage=86400");
  response.end(Buffer.from(await source.arrayBuffer()));
}
