const API = "https://power-api.loe.lviv.ua/api";
const headers = { "Cache-Control": "public, max-age=86400" };

export async function addressLookup(request) {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const url = new URL(request.url);
  const city = url.searchParams.get("city") || "";
  const street = url.searchParams.get("street");
  const id = /^[1-9]\d{0,8}$/;
  if (!id.test(city) || (street !== null && !id.test(street))) return new Response(null, { status: 400 });
  const endpoint = street
    ? `/pw_accounts?pagination=false&city.id=${city}&street.id=${street}`
    : `/pw_streets?pagination=false&city.id=${city}`;
  const key = new Request(new URL(`/api/addresses?city=${city}${street ? "&street=" + street : ""}`, url));
  try {
    const cache = globalThis.caches?.default;
    const cached = await cache?.match(key);
    if (cached) return cached;
    const upstream = await fetch(API + endpoint, {
      headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) throw new Error("Address API " + upstream.status);
    const payload = await upstream.json();
    const rows = Array.isArray(payload) ? payload : payload["hydra:member"] ?? payload.member;
    if (!Array.isArray(rows)) throw new Error("Invalid address response");
    const buildings = new Map();
    if (street) {
      for (const row of rows) {
        const name = row.buildingName?.trim();
        const group = row.chergGpv?.trim();
        if (!name || !/^[1-6]\.[12]$/.test(group)) continue;
        if (!buildings.has(name)) buildings.set(name, new Set());
        buildings.get(name).add(group);
      }
    }
    const result = street
      ? [...buildings].map(([name, groups]) => [name, [...groups].sort()])
      : rows.filter(row => row.id > 0 && row.name?.trim() && row.name.toLowerCase() !== "невідомо")
        .map(row => [row.id, row.name.trim()]);
    const response = Response.json(result, { headers });
    await cache?.put(key, response.clone()).catch(() => {});
    return response;
  } catch {
    return Response.json({ error: "Адреси тимчасово недоступні" }, {
      status: 502, headers: { "Cache-Control": "no-store" },
    });
  }
}
