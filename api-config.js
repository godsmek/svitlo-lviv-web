import { dayKey, nextDay, parseDay } from "./schedule.js";

export const API_BASE_URL = "https://api.svitlo-lviv.pp.ua";
export const ADDRESS_PROXY_URL = "https://svitlo-lviv-web.vercel.app";
export const SCHEDULE_MIRROR_URL = "https://raw.githubusercontent.com/godsmek/svitlo-lviv-releases/main/schedule.json";
const PAGES_HOST = "svitlo-lviv.pages.dev";

export function workerApi(path) {
  const hostname = globalThis.location?.hostname;
  const pagesProxy = hostname === PAGES_HOST || hostname?.endsWith("." + PAGES_HOST);
  const localPreview = globalThis.location?.protocol === "http:";
  return pagesProxy || localPreview ? path : new URL(path, API_BASE_URL).href;
}

async function fetchSchedule(url, timeoutMs, mirror = false) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!response.ok) throw new Error("Графік недоступний");
    const payload = await response.json();
    const now = Date.now();
    const today = dayKey(now);
    const tomorrow = nextDay(today);
    const days = [parseDay(payload.today), parseDay(payload.tomorrow)]
      .filter(day => day && (day.key === today || day.key === tomorrow));
    if (!Number.isFinite(payload.fetchedAt) || !days.length ||
        (mirror && (now - payload.fetchedAt > 7200000 || !days.some(day => day.key === today)))) {
      throw new Error("Немає актуального графіка");
    }
    return { days, fetchedAt: payload.fetchedAt, mirror };
  } finally {
    clearTimeout(timeout);
  }
}

export async function loadSchedule() {
  try {
    return await fetchSchedule(workerApi("/api/schedule"), 4000);
  } catch {
    return fetchSchedule(SCHEDULE_MIRROR_URL, 6000, true);
  }
}
