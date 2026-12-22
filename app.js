import { GROUPS, dayKey, nextDay, minuteOfDay, powerPeriod, clock } from "./schedule.js";
import { setupAddress } from "./address.js";
import { installed, onIOS, syncPush } from "./web-push.js";
import { loadSchedule } from "./api-config.js";
import { DEFAULT_ICON, LOCATION_ICONS, locationIconId, locationIconUrl } from "./location-icons.js";
import "./notification-history.js";

const $ = id => document.getElementById(id);
const region = { id: "lviv", name: "Львівська область" };
const settings = matchMedia("(prefers-color-scheme: dark)");
const WHATS_NEW_VERSION = "2026-12-11-emergency-completed";
const WHATS_NEW_ITEMS = [
  {
    title: "Сповіщення про завершення аварійних робіт",
    description: "Якщо для прив’язаної адреси ввімкнено адресні сповіщення, повідомлення про завершення робіт надійде після підтвердження від Львівобленерго й збережеться в історії локації.",
  },
  {
    title: "Історія сповіщень для кожної локації",
    description: "Переглядайте останні 30 повідомлень із повним текстом. У меню картки та в налаштуваннях сповіщень видно кількість непрочитаних.",
  },
  {
    title: "Аварійно-ремонтні роботи та тимчасова зміна черги",
    description: "У меню «Сповіщення» прив’яжіть адресу до картки й увімкніть новий перемикач, щоб отримувати сповіщення про ремонти або тимчасове переведення будинку на іншу чергу.",
  },
  {
    title: "Графік для вибраної локації",
    description: "Торкніться картки, щоб переглянути графік за днями тижня, поділитися ним або налаштувати сповіщення.",
  },
];
const dateFormat = new Intl.DateTimeFormat("uk-UA", { timeZone: "UTC", day: "numeric", month: "long" });
const updateFormat = new Intl.DateTimeFormat("uk-UA", {
  timeZone: "Europe/Kyiv", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit",
});
const detailTimeFormat = new Intl.DateTimeFormat("uk-UA", {
  timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit",
});
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"];
const DAY_MS = 86400000;

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem("svitlo." + key)) ?? fallback; }
  catch { return fallback; }
}

function write(key, value) {
  try { localStorage.setItem("svitlo." + key, JSON.stringify(value)); }
  catch { $("status").textContent = "Браузер не дозволив зберегти зміни"; }
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function setupWhatsNew() {
  const dialog = $("whats-new");
  $("whats-new-items").replaceChildren(...WHATS_NEW_ITEMS.map(({ title, description }) => {
    const item = node("li");
    item.append(node("h3", "", title), node("p", "muted", description));
    return item;
  }));
  dialog.addEventListener("close", () => write("lastSeenWhatsNew", WHATS_NEW_VERSION), { once: true });
  $("whats-new-open").onclick = () => dialog.showModal();
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const { left, top, right, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) {
      dialog.close();
    }
  });

  function openWhenClear() {
    if (document.querySelector("dialog[open]")) return;
    document.removeEventListener("close", openWhenClear, true);
    if (locations.length && read("lastSeenWhatsNew", null) !== WHATS_NEW_VERSION) dialog.showModal();
  }
  if (locations.length && read("lastSeenWhatsNew", null) !== WHATS_NEW_VERSION) {
    document.addEventListener("close", openWhenClear, true);
    openWhenClear();
  }
}

let locations = read("locations", []);
let theme = read("theme", null);
let snapshot = read("schedule", { days: {}, fetchedAt: 0 });
let currentDay = dayKey(Date.now());
let editing = null;
let editorAddress = null;
let draftOrder = [];
let overviewTomorrow = false;
let onlySaved = false;
let selectedIcon = DEFAULT_ICON;
let statsLocation;
let pushLocation;
let pushAddress;
let pushSave = 0;
let lastRequest = 0;
let refreshing = false;
const timers = [];
const form = $("location-form");
const notificationHistory = globalThis.svitloNotificationHistory;
const historyChanges = typeof BroadcastChannel === "function" ? new BroadcastChannel("svitlo-history") : null;
let savedNotifications = new Map();
let historyLocationId;
let menuLocationId;
let detailLocationId;
let detailGroup;
let addingDetailGroup = false;
let detailDay;
let historyUnavailable = false;
let historyRefresh = 0;

function unreadCount(id) {
  return savedNotifications.get(id)?.filter(item => !item.isRead).length ?? 0;
}

function historyLabel(id) {
  const total = savedNotifications.get(id)?.length ?? 0;
  const unread = unreadCount(id);
  return `Історія сповіщень (${total}${unread ? ` · нових: ${unread}` : ""})`;
}

function setBellBadge(bell, location) {
  const count = unreadCount(location.id);
  bell.classList.toggle("has-unread", count > 0);
  bell.setAttribute("aria-label", "Сповіщення для " + location.label
    + (count ? " · непрочитаних " + count : ""));
}

async function refreshNotificationHistory() {
  const refresh = ++historyRefresh;
  try {
    const data = await notificationHistory.all();
    if (refresh !== historyRefresh) return data;
    savedNotifications = data;
    historyUnavailable = false;
  } catch {
    if (refresh !== historyRefresh) return;
    historyUnavailable = true;
  }
  const byId = new Map(locations.map(location => [location.id, location]));
  for (const bell of $("locations").querySelectorAll(".notify")) {
    const location = byId.get(bell.closest(".location").dataset.location);
    if (location) setBellBadge(bell, location);
  }
  if ($("location-menu").open) $("location-history-open").textContent = historyLabel(menuLocationId);
  if ($("notifications").open) $("push-history-open").textContent = historyLabel(pushLocation.id);
  if ($("notification-history").open) renderNotificationHistory();
  return savedNotifications;
}

async function syncHistoryLocations() {
  try {
    // Use the persisted list when multiple tabs write settings for the same origin.
    const saved = JSON.parse(localStorage.getItem("svitlo.locations") ?? "[]");
    if (Array.isArray(saved)) await notificationHistory.replaceLocations(saved);
  } catch { /* The cards can still be used when local storage is unavailable. */ }
  await refreshNotificationHistory();
}

function openLocationMenu(location) {
  menuLocationId = location.id;
  $("location-menu-title").textContent = location.label;
  $("location-history-open").textContent = historyLabel(location.id);
  $("location-menu").showModal();
  refreshNotificationHistory();
}

function renderNotificationHistory() {
  const entries = savedNotifications.get(historyLocationId) ?? [];
  $("history-read-all").disabled = historyUnavailable || !entries.some(entry => !entry.isRead);
  $("history-clear").disabled = historyUnavailable || !entries.length;
  $("history-status").textContent = historyUnavailable ? "Не вдалося відкрити історію сповіщень."
    : entries.length ? "" : "Сповіщень поки немає.";
  $("history-entries").replaceChildren(...entries.map(entry => {
    const item = node("li", "");
    const button = node("button", "history-entry" + (entry.isRead ? "" : " unread"));
    button.type = "button";
    if (!entry.isRead) button.append(node("span", "visually-hidden", "Непрочитане"));
    button.append(node("strong", "history-entry-title", entry.title),
      node("span", "muted", entry.timestamp), node("span", "history-preview", entry.fullText));
    button.onclick = () => openNotificationEntry(entry);
    item.append(button);
    return item;
  }));
}

async function changeHistory(action) {
  try {
    await action();
    historyChanges?.postMessage("changed");
    await refreshNotificationHistory();
  } catch {
    $("history-status").textContent = "Не вдалося зберегти зміни в історії.";
  }
}

function openNotificationEntry(entry) {
  $("history-entry-heading").textContent = entry.title;
  $("history-entry-time").textContent = entry.timestamp;
  $("history-entry-text").textContent = entry.fullText;
  $("notification-entry").showModal();
  if (!entry.isRead) changeHistory(() => notificationHistory.markRead(entry.locationId, entry.id));
}

function openNotificationHistory(locationId, entryId) {
  const location = locations.find(item => item.id === locationId);
  if (!location) return;
  historyLocationId = locationId;
  $("history-title").textContent = "Історія сповіщень · " + location.label;
  renderNotificationHistory();
  $("notification-history").showModal();
  refreshNotificationHistory().then(data => {
    if (!entryId || historyLocationId !== locationId || !$("notification-history").open) return;
    const entry = data?.get(locationId)?.find(item => item.id === entryId);
    if (entry && !$("notification-entry").open) openNotificationEntry(entry);
  });
}

function openNotificationFromUrl() {
  const url = new URL(window.location.href);
  const id = url.searchParams.get("notification-location");
  if (!id) return;
  const entry = url.searchParams.get("notification-entry");
  url.searchParams.delete("notification-location");
  url.searchParams.delete("notification-entry");
  window.history.replaceState(window.history.state, "", url);
  openNotificationHistory(id, entry);
}

$("location-history-open").onclick = () => {
  $("location-menu").close();
  openNotificationHistory(menuLocationId);
};
$("location-edit-open").onclick = () => {
  $("location-menu").close();
  const location = locations.find(item => item.id === menuLocationId);
  if (location) openEditor(location);
};
$("push-history-open").onclick = () => {
  $("notifications").close();
  openNotificationHistory(pushLocation.id);
};
$("history-read-all").onclick = () => changeHistory(() => notificationHistory.markRead(historyLocationId));
$("history-clear").onclick = () => $("history-confirm-clear").showModal();
$("history-confirm-clear").addEventListener("close", () => {
  if ($("history-confirm-clear").returnValue === "clear") {
    changeHistory(() => notificationHistory.clear(historyLocationId));
  }
  $("history-confirm-clear").returnValue = "";
});
if (historyChanges) historyChanges.onmessage = refreshNotificationHistory;
navigator.serviceWorker?.addEventListener("message", event => {
  if (event.data?.type === "notification-history-changed") refreshNotificationHistory();
});
window.addEventListener("storage", event => {
  if (event.key === "svitlo.locations") syncHistoryLocations();
});

function applyTheme() {
  const choices = [...$("theme-select").querySelectorAll("input")];
  const mode = choices.some(input => input.value === theme) ? theme : settings.matches ? "dark" : "light";
  document.documentElement.dataset.theme = mode;
  document.querySelector('meta[name="theme-color"]').content = mode === "light" ? "#e8eff7" : "#0b1019";
  $("theme").textContent = "☰";
  $("theme").setAttribute("aria-label", "Оформлення");
  choices.find(input => input.value === mode).checked = true;
  $("background-label").hidden = mode !== "custom";
  const photo = mode === "custom" && read("background", "");
  document.documentElement.style.setProperty("--photo", photo ? `url("${photo}")` : "none");
}

function iconImage(name = DEFAULT_ICON, label = "") {
  const image = node("img", "location-icon");
  image.src = locationIconUrl(name);
  image.alt = label;
  image.width = image.height = 44;
  return image;
}

function attachDrag(handle, card, id) {
  let target;
  let frame;
  let point;
  function updateTarget() {
    target?.classList.remove("drop-target");
    target = document.elementFromPoint(point.x, point.y)?.closest(".location");
    if (target !== card) target?.classList.add("drop-target");
  }
  function scrollWhileDragging() {
    const edge = 64;
    const speed = point.y < edge ? -9 : point.y > innerHeight - edge ? 9 : 0;
    if (!speed) { frame = undefined; return; }
    window.scrollBy(0, speed);
    updateTarget();
    frame = requestAnimationFrame(scrollWhileDragging);
  }
  function clear(event) {
    if (!card.classList.contains("dragging")) return;
    cancelAnimationFrame(frame);
    frame = undefined;
    const targetId = target?.dataset.location;
    card.classList.remove("dragging");
    target?.classList.remove("drop-target");
    target = undefined;
    if (event.type !== "pointerup" || !targetId || targetId === id) return;
    const from = locations.findIndex(item => item.id === id);
    const to = locations.findIndex(item => item.id === targetId);
    locations.splice(to, 0, ...locations.splice(from, 1));
    write("locations", locations);
    renderLocations();
    syncHistoryLocations();
  }
  handle.onpointerdown = event => {
    if (event.button !== 0 || locations.length < 2) return;
    handle.setPointerCapture(event.pointerId);
    card.classList.add("dragging");
  };
  handle.onpointermove = event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    point = { x: event.clientX, y: event.clientY };
    updateTarget();
    if (frame === undefined) frame = requestAnimationFrame(scrollWhileDragging);
  };
  handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = clear;
}

function makeTimeline(intervals, isToday, compact) {
  const bar = node(compact ? "span" : "div", "timeline");
  bar.setAttribute("aria-hidden", "true");
  for (const [start, end] of intervals) {
    const band = node("span", "outage-band");
    band.style.left = `${start / 14.4}%`;
    band.style.width = `${(end - start) / 14.4}%`;
    bar.append(band);
  }
  if (isToday) bar.append(node("span", "timeline-now"));
  return bar;
}

function scheduleLine(key, group, compact = false) {
  const intervals = snapshot.days[key]?.[group];
  const tag = compact ? "span" : "p";
  const line = node(compact ? "span" : "div", "schedule-line");
  if (!intervals) {
    line.append(node(tag, "muted summary", "Графік ще недоступний"));
    return line;
  }
  line.append(makeTimeline(intervals, key === currentDay, compact));
  if (!compact) {
    const scale = node("div", "scale muted");
    for (const hour of ["00", "06", "12", "18", "24"]) scale.append(node("span", "", hour));
    line.append(scale);
  }
  const text = intervals.map(([from, to]) => `${clock(from)}–${clock(to)}`).join(" · ");
  line.append(node(tag, "summary " + (text ? "off-text" : "on-text"), text ? "Без світла  " + text : "Відключень за графіком немає"));
  return line;
}

function detailDate(key) {
  const day = (new Date(key).getUTCDay() + 6) % 7;
  return `${WEEKDAYS[day].toUpperCase()}, ${key.split("-").reverse().join(".")}`;
}

function dayPeriods(outages) {
  const periods = [];
  let cursor = 0;
  for (const [start, end] of outages) {
    if (start > cursor) periods.push({ start: cursor, end: start, off: false });
    periods.push({ start, end, off: true });
    cursor = end;
  }
  if (cursor < 1440) periods.push({ start: cursor, end: 1440, off: false });
  return periods;
}

function detailDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return [hours && `${hours} год`, (remainder || !hours) && `${remainder} хв`].filter(Boolean).join(" ");
}

function detailSummary(outages) {
  const offMinutes = outages.reduce((total, [start, end]) => total + end - start, 0);
  return `Зі світлом: ${detailDuration(1440 - offMinutes)} · Відключень: ${offMinutes} хв`;
}

function markCurrentDetailPeriod(now) {
  if (!$("location-detail").open) return;
  const minute = detailDay === currentDay ? minuteOfDay(now) : -1;
  const rows = $("detail-periods").querySelectorAll("li");
  for (const row of rows) {
    const marker = row.querySelector(".detail-now");
    const active = minute >= Number(row.dataset.start) && minute < Number(row.dataset.end);
    if (marker.hidden === active) marker.hidden = !active;
  }
}

function renderLocationDetail() {
  for (const button of $("detail-week").children) {
    button.setAttribute("aria-pressed", String(button.dataset.day === detailDay));
    if (button.dataset.day === currentDay) button.setAttribute("aria-current", "date");
    else button.removeAttribute("aria-current");
  }
  $("detail-date").textContent = detailDate(detailDay);
  $("detail-updated").textContent = snapshot.fetchedAt
    ? `Графік оновлено о ${detailTimeFormat.format(snapshot.fetchedAt)}` : "Графік оновлюється автоматично";
  $("detail-refresh").disabled = refreshing;
  const schedule = $("detail-periods");
  const groups = snapshot.days[detailDay];
  const outages = groups?.[detailGroup];
  schedule.replaceChildren();
  if (!outages) {
    const message = groups ? "Графік для групи ще не опубліковано" : "Графік ще не сформовано";
    const empty = node("div", "detail-empty muted");
    empty.append(node("p", "", message));
    if (!groups) empty.append(node("p", "", "Потрібно трохи зачекати"));
    schedule.append(empty);
    return;
  }
  if (!outages.length) {
    schedule.append(node("p", "detail-status on-text", "За графіком вимкнень не очікується"));
  }
  schedule.append(node("p", "detail-summary muted", detailSummary(outages)));
  const list = node("ul", "detail-intervals");
  for (const { start, end, off } of dayPeriods(outages)) {
    const row = node("li", off ? "detail-off" : "detail-on");
    row.dataset.start = start;
    row.dataset.end = end;
    const icon = node("span", "detail-period-icon", "ϟ");
    icon.setAttribute("aria-hidden", "true");
    const range = node("span", "", `${clock(start)} – ${clock(end)}`);
    const now = node("span", "detail-now", "ЗАРАЗ");
    now.hidden = true;
    range.append(now);
    row.append(icon, range, node("span", "detail-duration", detailDuration(end - start)),
      node("span", "visually-hidden", off ? "Відключення світла" : "Світло є"));
    list.append(row);
  }
  schedule.append(list);
  markCurrentDetailPeriod(Date.now());
}

function openLocationDetail(location, day = currentDay) {
  detailLocationId = location.id;
  detailGroup = location.group;
  detailDay = day;
  $("detail-notify").hidden = $("detail-delete").hidden = !location.id;
  $("detail-add").hidden = Boolean(location.id);
  const groupLabel = `Група ${location.group}`;
  $("detail-title").textContent = groupLabel;
  const identity = node("div", "identity");
  identity.append(node("h3", "", location.label),
    node("p", "muted", location.address?.addressLabel || region.name),
    node("span", "detail-group muted", groupLabel));
  $("detail-location").replaceChildren(iconImage(location.icon), identity);
  const monday = Date.parse(day) - (new Date(day).getUTCDay() + 6) % 7 * DAY_MS;
  $("detail-week").replaceChildren(...WEEKDAYS.map((day, index) => {
    const key = new Date(monday + index * DAY_MS).toISOString().slice(0, 10);
    const button = node("button", "", day);
    button.type = "button";
    button.dataset.day = key;
    button.setAttribute("aria-label", detailDate(key));
    button.onclick = () => {
      detailDay = key;
      $("detail-feedback").textContent = "";
      renderLocationDetail();
    };
    return button;
  }));
  $("detail-feedback").textContent = "";
  if (!$("location-detail").open) $("location-detail").showModal();
  $("location-detail").scrollTop = 0;
  renderLocationDetail();
}

async function shareLocationSchedule() {
  const location = locations.find(item => item.id === detailLocationId);
  const feedback = $("detail-feedback");
  const outages = snapshot.days[detailDay]?.[detailGroup];
  if (!outages) {
    feedback.textContent = "Немає графіка на обраний день";
    return;
  }
  const groupLabel = `Група ${detailGroup}`;
  const title = `Графік світла · ${location ? `${location.label} (${groupLabel})` : groupLabel}`;
  const lines = dayPeriods(outages).map(({ start, end, off }) =>
    `${clock(start)} – ${clock(end)} · ${off ? "Відключення світла" : "Світло є"}`);
  const text = [title, detailDate(detailDay), detailSummary(outages), ...lines].join("\n");
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    feedback.textContent = "Скопійовано";
  } catch {
    feedback.textContent = "Не вдалося скопіювати графік";
  }
}

function renderLocations() {
  const list = $("locations");
  list.replaceChildren();
  timers.length = 0;
  if (!locations.length) {
    const empty = node("button", "panel empty");
    empty.type = "button";
    empty.onclick = () => openEditor();
    empty.append(node("span", "empty-plus", "＋"), node("span", "muted", "Додайте першу локацію"));
    list.append(empty);
  }
  for (const location of locations) {
    const card = node("article", "panel location");
    card.dataset.location = location.id;
    card.onclick = () => openLocationDetail(location);
    const header = node("div", "section-head");
    const title = node("div", "location-title");
    const identity = node("div", "identity");
    const heading = node("h3", "");
    const details = node("button", "location-details-button", location.label);
    details.type = "button";
    details.setAttribute("aria-haspopup", "dialog");
    heading.append(details);
    identity.append(heading);
    title.append(iconImage(location.icon), identity);
    const actions = node("div", "card-actions");
    const edit = node("button", "square", "⋮");
    edit.type = "button";
    edit.setAttribute("aria-label", "Меню локації " + location.label);
    edit.setAttribute("aria-haspopup", "dialog");
    edit.onclick = event => {
      event.stopPropagation();
      openLocationMenu(location);
    };
    const notify = node("button", "square notify", "🔔");
    notify.type = "button";
    setBellBadge(notify, location);
    notify.onclick = event => {
      event.stopPropagation();
      openPush(location.id);
    };
    const drag = node("button", "square drag", "⠿");
    drag.type = "button";
    drag.setAttribute("aria-label", `Змінити порядок локації ${location.label}`);
    drag.onclick = event => {
      event.stopPropagation();
      openEditor(location);
    };
    attachDrag(drag, card, location.id);
    actions.append(notify, edit, drag);
    header.append(title, actions);
    const timer = node("div", "timer");
    const status = node("p", "power-state");
    const label = node("p", "muted");
    const time = node("p", "digits");
    const progress = node("progress", "");
    progress.max = 1;
    progress.setAttribute("aria-label", "Прогрес поточного періоду");
    timer.append(status, label, time, progress);
    timers.push({ group: location.group, timer, status, label, time, progress });
    card.append(header, node("p", "muted location-region", `Львівська обл. · Група ${location.group}`), timer);
    for (const [label, key] of [["Сьогодні", currentDay], ["Завтра", nextDay(currentDay)]]) {
      const section = node("section", "day");
      section.append(node("h4", "", `${label} · ${dateFormat.format(new Date(key))}`), scheduleLine(key, location.group));
      card.append(section);
    }
    const statistics = node("button", "location-statistics", "Статистика світла");
    statistics.type = "button";
    statistics.onclick = event => {
      event.stopPropagation();
      openStats(location.id);
    };
    card.append(statistics);
    list.append(card);
  }
  updateTimers(Date.now());
}

function updateTimers(now) {
  document.documentElement.style.setProperty("--now", `${minuteOfDay(now) / 14.4}%`);
  const periods = new Map();
  for (const { group, timer, status, label, time, progress } of timers) {
    if (!periods.has(group)) periods.set(group, powerPeriod(snapshot.days, currentDay, group, now));
    const period = periods.get(group);
    timer.dataset.state = period ? (period.off ? "off" : "on") : "unknown";
    const end = period?.end;
    const endTime = end && clock(minuteOfDay(end));
    status.textContent = period ? (period.off ? "Немає світла" : "Світло є") +
      (endTime ? ` до ${endTime}${dayKey(end) !== currentDay ? " завтра" : ""}` : "") : "Очікуємо графік";
    label.textContent = end ? (period.off ? "До ввімкнення" : "До вимкнення") :
      (period && !period.off && !snapshot.days[nextDay(currentDay)]?.[group]
        ? "До кінця доби без вимкнень (графік на завтра очікується)"
        : period ? "Час наступного перемикання невідомий" : "");
    time.hidden = progress.hidden = !end;
    if (end) {
      const seconds = Math.max(0, Math.ceil((end - now) / 1000));
      time.textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(value => String(value).padStart(2, "0")).join(":");
      progress.value = Math.max(0, Math.min(1, (now - period.start) / (end - period.start)));
    }
  }
}

function updateOrderButtons() {
  const index = draftOrder.indexOf(editing);
  $("move-up").disabled = index <= 0;
  $("move-down").disabled = index === -1 || index === draftOrder.length - 1;
}

function openEditor(location, group) {
  addingDetailGroup = Boolean(group);
  editing = location?.id ?? null;
  editorAddress = location?.address ?? null;
  selectedIcon = location?.icon ?? DEFAULT_ICON;
  $("icons-open").textContent = `Іконка · ${LOCATION_ICONS.get(locationIconId(selectedIcon))}`;
  draftOrder = locations.map(item => item.id);
  $("editor-title").textContent = location ? "Редагувати локацію" : "Нова локація";
  form.elements.label.value = group ? `Група ${group}` : location?.label ?? "";
  form.elements.label.setCustomValidity("");
  form.elements.region.value = location?.region ?? region.id;
  form.elements.group.value = group ?? location?.group ?? GROUPS[0];
  $("delete").hidden = $("order").hidden = !location;
  updateOrderButtons();
  $("editor").showModal();
}

function commitLocations() {
  write("locations", locations);
  $("editor").close();
  renderLocations();
  if ($("overview").open) renderOverview();
  syncHistoryLocations();
  reconcilePush();
}

function reconcilePush() {
  if (navigator.onLine && !pushUnavailable()) syncPush(locations).catch(() => {});
}

function pushUnavailable() {
  if (onIOS && !installed()) return "Для доставки сповіщень додайте «Світло» на екран «Додому» та відкрийте його з іконки.";
  if (!("PushManager" in window) || !("Notification" in window) || !("serviceWorker" in navigator)) {
    return "Цей браузер або режим не підтримує доставку сповіщень. Вибір можна зберегти на пристрої.";
  }
  return "";
}

function showPushFeedback(message) {
  const feedback = $("push-feedback");
  feedback.textContent = message;
  feedback.hidden = !message;
}

const pushForm = $("push-form");
function renderPushAddress() {
  const label = $("push-address-label");
  label.textContent = pushAddress?.addressLabel ?? "";
  label.hidden = !pushAddress;
  $("push-address-open").textContent = pushAddress ? "Змінити адресу" : "Прив’язати адресу";
}

function selectPushAddress(enable) {
  openAddress((group, address) => {
    if (!address) return false;
    pushAddress = address;
    if (enable) pushForm.elements.addressAlert.checked = true;
    renderPushAddress();
  });
}

$("push-address-open").onclick = () => selectPushAddress(!pushAddress);
pushForm.elements.addressAlert.onchange = event => {
  if (!pushAddress && event.target.checked) {
    event.target.checked = false;
    selectPushAddress(true);
  }
};

function openPush(id) {
  const location = locations.find(item => item.id === id);
  pushLocation = location;
  pushAddress = location.address ?? null;
  $("push-history-open").textContent = historyLabel(id);
  $("push-title").textContent = `Сповіщення · ${location.label}`;
  const events = location.push ?? [];
  pushForm.elements.change.checked = events.includes("change");
  pushForm.elements.off.value = events.find(event => event.startsWith("off")) ?? "";
  pushForm.elements.on10.checked = events.includes("on10");
  pushForm.elements.addressAlert.checked = Boolean(pushAddress && location.notifyAddressAlerts);
  renderPushAddress();
  $("push-status").textContent = pushUnavailable();
  $("notifications").showModal();
  refreshNotificationHistory();
}

pushForm.onsubmit = async event => {
  event.preventDefault();
  const dialog = $("notifications");
  const location = pushLocation;
  const values = pushForm.elements;
  const events = [values.change.checked && "change", values.off.value, values.on10.checked && "on10"].filter(Boolean);
  const notifyAddressAlerts = Boolean(pushAddress && values.addressAlert.checked);
  const enabled = events.length || notifyAddressAlerts;
  locations = locations.map(item => item.id === location.id
    ? { ...item, push: events, address: pushAddress ?? undefined, notifyAddressAlerts } : item);
  const save = ++pushSave;
  dialog.close();
  showPushFeedback("");
  try {
    localStorage.setItem("svitlo.locations", JSON.stringify(locations));
  } catch {
    showPushFeedback("Сховище браузера недоступне. Вибір збережено до закриття вкладки.");
    return;
  }
  syncHistoryLocations();
  const unavailable = pushUnavailable();
  if (unavailable) {
    if (enabled) showPushFeedback(unavailable);
    return;
  }
  try {
    if (enabled && Notification.permission !== "granted"
        && await Notification.requestPermission() !== "granted") {
      if (save === pushSave) showPushFeedback("Вибір збережено. Щоб отримувати сповіщення, дозвольте їх у налаштуваннях браузера.");
      return;
    }
    await syncPush(locations, true);
  } catch (error) {
    if (save !== pushSave) return;
    const blocked = ["NotAllowedError", "NotSupportedError", "SecurityError"].includes(error.name);
    showPushFeedback(blocked
      ? "Вибір збережено. Доставка сповіщень недоступна в цьому режимі браузера."
      : "Вибір збережено. Щоб повторити синхронізацію, відкрийте сповіщення й натисніть «Зберегти сповіщення».");
  }
};

function dayRange() {
  const custom = $("stats-range").value === "custom";
  $("stats-custom-label").hidden = !custom;
  const value = Number(custom ? $("stats-custom").value : $("stats-range").value);
  return Number.isInteger(value) && value >= 1 && value <= 60 ? value : null;
}

const numberFormat = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 1 });
function renderStats() {
  const range = dayRange();
  const list = $("stats-results");
  list.replaceChildren();
  if (!range) {
    list.append(node("p", "muted", "Введіть ціле число від 1 до 60."));
    return "";
  }
  const end = Date.parse(currentDay);
  const keys = Array.from({ length: range }, (_, i) => new Date(end - i * 86400000).toISOString().slice(0, 10));
  list.append(node("p", "muted", `${dateFormat.format(new Date(keys.at(-1)))} — ${dateFormat.format(new Date(keys[0]))} · Київ`));
  const lines = [`Світло Львів · Статистика за ${range} дн. до ${currentDay}`];
  const selected = statsLocation ? locations.filter(location => location.id === statsLocation) : locations;
  if (!selected.length) list.append(node("p", "muted", "Додайте локацію для звіту."));
  for (const { label, group } of selected) {
    const known = keys.map(key => snapshot.days[key]?.[group]).filter(Array.isArray);
    const off = known.flat().reduce((sum, [start, end]) => sum + end - start, 0);
    const total = known.length * 1440;
    const format = numberFormat.format;
    const summary = total
      ? `Зі світлом ${format((total - off) / 60)} год (${format(100 * (total - off) / total)}%) · Без світла ${format(off / 60)} год (${format(100 * off / total)}%) · Графік за ${known.length} з ${range} дн.`
      : "За цей період немає збережених графіків.";
    const card = node("section", "panel stat-card");
    card.append(node("h3", "", `${label} · ${group}`), node("p", "", summary));
    list.append(card);
    lines.push(`${label} · ${group}: ${summary}`);
  }
  return selected.length ? lines.join("\n") : "";
}

function openStats(id) {
  statsLocation = id;
  $("stats-status").textContent = "";
  renderStats();
  $("stats-dialog").showModal();
}
$("stats").onclick = () => openStats();
$("stats-range").onchange = $("stats-custom").oninput = renderStats;
$("stats-share").hidden = !navigator.share;
$("stats-copy").onclick = async () => {
  const text = renderStats();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    $("stats-status").textContent = "Звіт скопійовано.";
  } catch {
    $("stats-status").textContent = "Не вдалося скопіювати звіт.";
  }
};
$("stats-share").onclick = async () => {
  const text = renderStats();
  if (!text) return;
  try { await navigator.share({ title: "Статистика світла", text }); }
  catch (error) {
    if (error.name !== "AbortError") $("stats-status").textContent = "Не вдалося поширити звіт.";
  }
};

function moveLocation(offset) {
  const index = draftOrder.indexOf(editing);
  const destination = index + offset;
  if (index < 0 || destination < 0 || destination >= draftOrder.length) return;
  [draftOrder[index], draftOrder[destination]] = [draftOrder[destination], draftOrder[index]];
  updateOrderButtons();
}

function renderOverview() {
  const key = overviewTomorrow ? nextDay(currentDay) : currentDay;
  $("overview-today").setAttribute("aria-pressed", String(!overviewTomorrow));
  $("overview-tomorrow").setAttribute("aria-pressed", String(overviewTomorrow));
  const list = $("overview-list");
  list.replaceChildren(node("p", "overview-date", `Графік на ${dateFormat.format(new Date(key))}`));
  const saved = locations.filter(item => item.region === $("overview-region").value);
  $("groups-all").setAttribute("aria-pressed", String(!onlySaved));
  $("groups-saved").setAttribute("aria-pressed", String(onlySaved));
  if (onlySaved && !saved.length) list.append(node("p", "muted", "Збережених груп ще немає."));
  for (const group of GROUPS) {
    const location = saved.find(item => item.group === group);
    if (onlySaved && !location) continue;
    const row = node("button", location ? "group-row saved" : "group-row");
    row.type = "button";
    row.dataset.group = group;
    row.setAttribute("aria-haspopup", "dialog");
    row.onclick = () => openLocationDetail(location ?? { group, label: `Група ${group}` }, key);
    row.append(node("strong", "", `Група ${group}`), scheduleLine(key, group, true));
    list.append(row);
  }
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  lastRequest = Date.now();
  $("refresh").disabled = true;
  $("detail-refresh").disabled = true;
  $("status").textContent = "Оновлюємо графік…";
  try {
    if (!navigator.onLine) throw new Error("Офлайн");
    const { days: fresh, fetchedAt, mirror } = await loadSchedule();
    currentDay = dayKey(Date.now());
    const tomorrow = nextDay(currentDay);
    const days = Object.fromEntries(Object.entries(snapshot.days).filter(([key]) =>
      key >= new Date(Date.parse(currentDay) - 59 * 86400000).toISOString().slice(0, 10) && key <= tomorrow));
    for (const { key, groups } of fresh) days[key] = groups;
    snapshot = { days, fetchedAt };
    $("status").textContent = (mirror ? "Резервний графік GitHub · " : "Перевірено ") + updateFormat.format(fetchedAt);
    write("schedule", snapshot);
    return true;
  } catch {
    $("status").textContent = snapshot.fetchedAt
      ? "Збережений графік · " + updateFormat.format(snapshot.fetchedAt)
      : "Графік тимчасово недоступний";
    return false;
  } finally {
    refreshing = false;
    $("refresh").disabled = false;
    $("detail-refresh").disabled = false;
    renderLocations();
    if ($("location-detail").open) renderLocationDetail();
    if ($("overview").open) renderOverview();
    if ($("stats-dialog").open) renderStats();
  }
}

form.elements.region.add(new Option(region.name, region.id));
$("overview-region").add(new Option(region.name, region.id));
for (const group of GROUPS) form.elements.group.add(new Option(group, group));
form.onsubmit = event => {
  event.preventDefault();
  const group = form.elements.group.value;
  const label = form.elements.label.value.trim() || (locations.length && !editing ? `Група ${group}` : "Мій дім");
  const entry = {
    ...locations.find(item => item.id === editing),
    id: editing ?? crypto.randomUUID(), label, region: form.elements.region.value, group, icon: selectedIcon,
    address: editorAddress ?? undefined,
  };
  const byId = new Map(locations.map(location => [location.id, location]));
  byId.set(entry.id, entry);
  locations = editing ? draftOrder.map(id => byId.get(id)) : [...locations, entry];
  commitLocations();
  if (addingDetailGroup) {
    openLocationDetail(entry, detailDay);
    $("detail-notify").focus({ preventScroll: true });
  }
};
$("move-up").onclick = () => moveLocation(-1);
$("move-down").onclick = () => moveLocation(1);
$("delete").onclick = () => {
  locations = locations.filter(location => location.id !== editing);
  commitLocations();
};
$("add").onclick = () => openEditor();
$("home-address").onclick = () => {
  openEditor();
  $("address-open").click();
};
document.querySelectorAll(".close").forEach(button => { button.onclick = () => button.closest("dialog").close(); });
$("detail-close").onclick = () => {
  $("overview").close();
  $("location-detail").close();
};
$("location-detail").addEventListener("close", () => {
  if ($("overview").open) {
    const row = [...$("overview-list").querySelectorAll(".group-row")].find(item => item.dataset.group === detailGroup);
    (row ?? $("groups-saved")).focus({ preventScroll: true });
    return;
  }
  if (detailLocationId == null) {
    $("all-groups").focus({ preventScroll: true });
    return;
  }
  const card = [...$("locations").children].find(item => item.dataset.location === detailLocationId);
  (card?.querySelector(".location-details-button") ?? $("add")).focus({ preventScroll: true });
});
$("detail-share").onclick = shareLocationSchedule;
$("detail-add").onclick = () => openEditor(null, detailGroup);
$("detail-notify").onclick = () => openPush(detailLocationId);
$("detail-delete").onclick = () => {
  const location = locations.find(item => item.id === detailLocationId);
  if (!location) return;
  $("detail-remove-name").textContent = location.label;
  $("detail-remove").returnValue = "";
  $("detail-remove").showModal();
};
$("detail-remove").addEventListener("close", event => {
  if (event.currentTarget.returnValue !== "remove") return;
  locations = locations.filter(location => location.id !== detailLocationId);
  $("location-detail").close();
  commitLocations();
});
$("detail-refresh").onclick = async () => {
  const feedback = $("detail-feedback");
  feedback.textContent = "Оновлюємо графік…";
  feedback.textContent = await refresh() ? "Графік оновлено" : $("status").textContent;
};
$("all-groups").onclick = () => { renderOverview(); $("overview").showModal(); };
$("overview-region").onchange = renderOverview;
$("overview-today").onclick = () => { overviewTomorrow = false; renderOverview(); };
$("overview-tomorrow").onclick = () => { overviewTomorrow = true; renderOverview(); };
for (const [id, value] of [["groups-all", false], ["groups-saved", true]]) {
  $(id).onclick = () => { onlySaved = value; renderOverview(); };
}
$("theme").onclick = () => $("appearance").showModal();
$("theme-select").onchange = event => {
  theme = event.target.value;
  write("theme", theme);
  applyTheme();
};
$("background-file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const ratio = Math.min(1, 1440 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    localStorage.setItem("svitlo.background", JSON.stringify(canvas.toDataURL("image/jpeg", .82)));
    applyTheme();
    $("appearance-status").textContent = "Фон збережено на цьому пристрої.";
  } catch {
    $("appearance-status").textContent = "Не вдалося зберегти це зображення.";
  } finally {
    URL.revokeObjectURL(url);
    event.target.value = "";
  }
};

$("icons-open").onclick = () => {
  const grid = $("icon-grid");
  grid.replaceChildren(...Array.from(LOCATION_ICONS, ([id, label]) => {
    const button = node("button", "icon-choice");
    button.type = "button";
    button.setAttribute("aria-pressed", String(id === locationIconId(selectedIcon)));
    button.append(iconImage(id), node("span", "", label));
    button.onclick = () => {
      selectedIcon = id;
      $("icons-open").textContent = `Іконка · ${label}`;
      $("icons-picker").close();
    };
    return button;
  }));
  $("icons-picker").showModal();
};
settings.addEventListener("change", applyTheme);
$("refresh").onclick = refresh;
window.addEventListener("online", refresh);
window.addEventListener("online", reconcilePush);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastRequest >= 60000) refresh();
  if (!document.hidden) refreshNotificationHistory();
});

$("install").hidden = installed();
let installPrompt;
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener("appinstalled", () => { $("install").hidden = true; installPrompt = undefined; });
$("install-button").onclick = async () => {
  if (installed()) return;
  if (!onIOS && installPrompt) {
    const prompt = installPrompt;
    installPrompt = undefined;
    await prompt.prompt();
    return;
  }
  $("install-note").hidden = false;
  $(onIOS ? "install-ios" : "install-generic").hidden = false;
  $("install-button").setAttribute("aria-expanded", "true");
};
const openAddress = setupAddress((group, address) => {
  form.elements.group.value = group;
  editorAddress = address;
});
applyTheme();
renderLocations();
syncHistoryLocations();
openNotificationFromUrl();
setupWhatsNew();
refresh();
setInterval(() => {
  if (document.hidden) return;
  const now = Date.now();
  const day = dayKey(now);
  if (day !== currentDay) {
    currentDay = day;
    renderLocations();
    if ($("overview").open) renderOverview();
    refresh();
  } else {
    updateTimers(now);
  }
  markCurrentDetailPeriod(now);
}, 1000);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js")
    .then(() => navigator.serviceWorker.ready).then(reconcilePush).catch(console.warn);
}
