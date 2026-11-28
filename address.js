const $ = id => document.getElementById(id);
const collator = new Intl.Collator("uk", { numeric: true, sensitivity: "base" });
const normalize = value => value.toLocaleLowerCase("uk").replace(/[’ʼ']/g, "").trim();
const lookup = async path => {
  const response = await fetch(path);
  if (!response.ok) throw new Error("Адреси недоступні");
  return response.json();
};

export function setupAddress(onSelect) {
  let cities = [];
  let streets = [];
  let houses = [];
  const cityNames = new Map();
  let selectedCity;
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

  async function load(path, onData) {
    const request = ++revision;
    status.textContent = "Завантажуємо адреси…";
    retry.hidden = true;
    try {
      const rows = await lookup(path);
      if (request !== revision) return;
      status.textContent = rows.length ? "" : "Для цього вибору адреси ще недоступні.";
      onData(rows);
    } catch {
      if (request !== revision) return;
      status.textContent = "Адреси тимчасово недоступні.";
      retry.hidden = false;
      retry.onclick = () => load(path, onData);
    }
  }

  function renderHouses() {
    const choices = houses.flatMap(([house, groups]) => groups.map(group => [house, group]));
    list("houses", choices.filter(([house]) => normalize(house).includes(normalize(houseInput.value))),
      "", ([house, group]) => `Буд. ${house} · Група ${group}`, ([, group]) => {
        onSelect(group);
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
      load(`/api/addresses?city=${selectedCity}&street=${id}`, rows => {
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
      load(`/api/addresses?city=${id}`, rows => {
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
    $("streets").replaceChildren();
  }
  cityInput.oninput = () => { resetStreet(); renderCities(); };
  streetInput.oninput = () => { resetHouse(); renderStreets(); };
  houseInput.oninput = renderHouses;
  dialog.addEventListener("close", () => { revision++; });
  $("address-open").onclick = () => {
    cityInput.value = "";
    resetStreet();
    dialog.showModal();
    if (cities.length) renderCities();
    else load("./data/cities.json", rows => {
      cities = rows.sort((a, b) => collator.compare(a[1], b[1]));
      for (const [, name] of cities) cityNames.set(name, (cityNames.get(name) ?? 0) + 1);
      renderCities();
    });
  };
}
