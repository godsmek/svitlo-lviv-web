import { ADDRESS_PROXY_URL } from "./api-config.js";

const $ = id => document.getElementById(id);
const collator = new Intl.Collator("uk", { numeric: true, sensitivity: "base" });
const normalize = value => value.toLocaleLowerCase("uk").replace(/[’ʼ']/g, "").trim();
const indexShards = new Map();
const liveAddressOrigin = "https://svitlo-lviv.pages.dev";
const lookup = async path => {
  try {
    const response = await fetch(path);
    if (!response.ok) throw new Error();
    return await response.json();
  } catch {
    throw new Error("Адресний довідник тимчасово недоступний.");
  }
};

async function cityAddresses(id) {
  const shard = id % 32;
  if (!indexShards.has(shard)) {
    indexShards.set(shard, lookup(`./data/addresses/${shard}.json`).catch(error => {
      indexShards.delete(shard);
      throw error;
    }));
  }
  const data = await indexShards.get(shard);
  return data[id] ?? [[], {}];
}

async function requestHouses(origin, city, street, timeout) {
  const url = new URL("/api/addresses", origin);
  url.search = new URLSearchParams({ city, street, details: "1" });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error();
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error();
    return rows;
  } finally {
    clearTimeout(timer);
  }
}

async function liveHouses(city, street, saved) {
  if (ADDRESS_PROXY_URL) {
    try { return await requestHouses(ADDRESS_PROXY_URL, city, street, 12000); }
    catch { /* Continue with saved data or the Pages proxy. */ }
  }
  if (saved !== undefined) return saved;
  try { return await requestHouses(liveAddressOrigin, city, street, 12000); }
  catch { throw new Error("Для цієї вулиці немає збережених будинків, а живий пошук недоступний."); }
}

export function setupAddress(onSelect) {
  let cities = [];
  let streets = [];
  let houses = [];
  const cityNames = new Map();
  let buildings = {};
  let selectedCity;
  let selectedStreet;
  let pick;
  let cityRequest;
  let revision = 0;
  const cityInput = $("city-query");
  const streetInput = $("street-query");
  const houseInput = $("house-query");
  const dialog = $("address");
  const status = $("address-status");
  const retry = $("address-retry");

  function list(id, rows, query, getLabel, select) {
    const term = normalize(query);
    const rank = label => label === term ? 0 : label.startsWith(term) ? 1 : 2;
    const filtered = rows.map(row => ({ row, label: normalize(getLabel(row)) }))
      .filter(({ label }) => label.includes(term))
      .sort((a, b) => rank(a.label) - rank(b.label)).map(({ row }) => row);
    const visible = filtered.slice(0, 25).map(row => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = getLabel(row);
      button.onclick = () => select(row);
      return button;
    });
    if (filtered.length > visible.length || (query && !visible.length)) {
      const hint = document.createElement("p");
      hint.textContent = visible.length ? "Уточніть пошук, щоб побачити інші збіги" : "Збігів немає";
      hint.className = "muted";
      visible.push(hint);
    }
    $(id).replaceChildren(...visible);
  }

  async function load(getRows, onData) {
    const request = ++revision;
    status.textContent = "Завантажуємо адреси…";
    retry.hidden = true;
    try {
      const rows = await getRows();
      if (request !== revision) return;
      status.textContent = rows.length ? "" : "Для цього вибору адреси ще недоступні.";
      onData(rows);
    } catch (error) {
      if (request !== revision) return;
      status.textContent = error.message || "Адреси тимчасово недоступні.";
      retry.hidden = false;
      retry.onclick = () => load(getRows, onData);
    }
  }

  function renderHouses() {
    const choices = houses.flatMap(([house, groups, accounts, otgId]) =>
      groups.map(group => [house, group, accounts?.[group], otgId]));
    list("houses", choices.filter(([house]) => normalize(house).includes(normalize(houseInput.value))),
      "", ([house, group]) => `Буд. ${house} · Група ${group}`, ([buildingName, group, accountId, otgId]) => {
        const binding = accountId > 0 && otgId > 0 ? {
          accountId, otgId, cityId: selectedCity, streetId: selectedStreet, buildingName,
          addressLabel: `${cityInput.value}, ${streetInput.value}, ${buildingName}`,
        } : null;
        if (pick(group, binding) === false) {
          status.textContent = "Адресна прив’язка потребує живого довідника. Перевірте з’єднання й повторіть пошук.";
          return;
        }
        dialog.close();
      });
  }

  function renderStreets() {
    list("streets", streets, streetInput.value, row => row[1], ([id, name]) => {
      streetInput.value = name;
      $("streets").replaceChildren();
      houses = [];
      houseInput.value = "";
      houseInput.disabled = true;
      $("houses").replaceChildren();
      const city = selectedCity;
      selectedStreet = id;
      load(() => liveHouses(city, id, buildings[id]), rows => {
        houses = rows.sort((a, b) => collator.compare(a[0], b[0]));
        houseInput.disabled = !houses.length;
        renderHouses();
      });
    });
  }

  function renderCities() {
    const filtered = cityInput.value.trim() ? cities : cities.filter(row => row[1] === "Львів");
    list("cities", filtered, cityInput.value, ([, name, community]) =>
      cityNames.get(name) > 1 && community ? `${name} · ${community} громада` : name, ([id, name]) => {
      cityInput.value = name;
      $("cities").replaceChildren();
      selectedCity = id;
      load(async () => {
        const [rows, housesByStreet] = await cityAddresses(id);
        return rows.map(row => [...row, housesByStreet[row[0]]]);
      }, rows => {
        buildings = Object.fromEntries(rows.filter(row => row[2] !== undefined)
          .map(([street, , houses]) => [street, houses]));
        streets = rows.sort((a, b) => collator.compare(a[1], b[1]));
        streetInput.disabled = !streets.length;
        renderStreets();
      });
    });
  }

  function resetHouse() {
    revision++;
    status.textContent = "";
    retry.hidden = true;
    houseInput.value = "";
    houseInput.disabled = true;
    houses = [];
    $("houses").replaceChildren();
  }
  function resetStreet() {
    resetHouse();
    streetInput.value = "";
    streetInput.disabled = true;
    streets = [];
    buildings = {};
    $("streets").replaceChildren();
  }
  function showCities() {
    if (cities.length) {
      renderCities();
      return;
    }
    load(() => {
      cityRequest ??= lookup("./data/cities.json").catch(error => {
        cityRequest = null;
        throw error;
      });
      return cityRequest;
    }, rows => {
      cities = rows.sort((a, b) => collator.compare(a[1], b[1]));
      for (const [, name] of cities) cityNames.set(name, (cityNames.get(name) ?? 0) + 1);
      renderCities();
    });
  }
  cityInput.oninput = () => { resetStreet(); showCities(); };
  streetInput.oninput = () => { resetHouse(); renderStreets(); };
  houseInput.oninput = renderHouses;
  dialog.addEventListener("close", () => {
    if (!dialog.open) revision++;
  });
  function open(callback = onSelect) {
    pick = callback;
    cityInput.value = "";
    resetStreet();
    dialog.showModal();
    showCities();
  }
  $("address-open").onclick = () => open();
  return open;
}
