const API = "https://power-api.loe.lviv.ua/api";
const headers = { "Cache-Control": "public, max-age=86400" };

async function getAddressData(path, accept = "application/json") {
  const upstream = await fetch(API + path, {
    headers: { Accept: accept }, signal: AbortSignal.timeout(10000),
  });
  if (!upstream.ok) throw new Error("Address API " + upstream.status);
  return upstream.json();
}

const members = payload => Array.isArray(payload) ? payload : payload["hydra:member"] ?? payload.member;

async function communityId(city) {
  const place = await getAddressData("/pw_cities/" + city, "application/ld+json");
  const id = Number((place.otg?.["@id"] ?? "").split("/").at(-1));
  if (id > 0) return id;
  if (!place.codeOtg) return null;
  const rows = members(await getAddressData("/pw_otgs?pagination=false&code=" + encodeURIComponent(place.codeOtg)));
  return rows?.find(row => row.code === place.codeOtg)?.id ?? null;
}

export async function addressLookup(request) {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const url = new URL(request.url);
  const city = url.searchParams.get("city") || "";
  const street = url.searchParams.get("street");
  const details = street && url.searchParams.get("details") === "1";
  const id = /^[1-9]\d{0,8}$/;
  if (!id.test(city) || (street !== null && !id.test(street))) return new Response(null, { status: 400 });
  const endpoint = street
    ? `/pw_accounts?pagination=false&city.id=${city}&street.id=${street}`
    : `/pw_streets?pagination=false&city.id=${city}`;
  const key = new Request(new URL(`/api/addresses?city=${city}${street ? "&street=" + street : ""}${details ? "&details=1" : ""}`, url));
  try {
    const cache = globalThis.caches?.default;
    const cached = await cache?.match(key);
    if (cached) return cached;
    const [payload, otgId] = await Promise.all([
      getAddressData(endpoint),
      details ? communityId(city).catch(() => null) : null,
    ]);
    const rows = members(payload);
    if (!Array.isArray(rows)) throw new Error("Invalid address response");
    const buildings = new Map();
    if (street) {
      for (const row of rows) {
        const name = row.buildingName?.trim();
        const group = row.chergGpv?.trim();
        if (!name || !/^[1-6]\.[12]$/.test(group)) continue;
        if (!buildings.has(name)) buildings.set(name, new Map());
        const groups = buildings.get(name);
        const account = Number.isSafeInteger(row.id) && row.id > 0 ? row.id : null;
        if (!groups.has(group) || (account && (!groups.get(group) || account < groups.get(group)))) {
          groups.set(group, account);
        }
      }
    }
    const result = street
      ? [...buildings].map(([name, groups]) => {
        const pair = [name, [...groups.keys()].sort()];
        return details ? [...pair, Object.fromEntries(groups), otgId] : pair;
      })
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
