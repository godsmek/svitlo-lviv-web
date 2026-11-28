export const GROUPS = Array.from({ length: 12 }, (_, i) => `${1 + Math.floor(i / 2)}.${1 + i % 2}`);
const kyiv = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function kyivParts(timestamp) {
  return Object.fromEntries(kyiv.formatToParts(timestamp).map(({ type, value }) => [type, value]));
}

export function dayKey(timestamp) {
  const { year, month, day } = kyivParts(timestamp);
  return `${year}-${month}-${day}`;
}

export function minuteOfDay(timestamp) {
  const { hour, minute } = kyivParts(timestamp);
  return Number(hour) * 60 + Number(minute);
}

export function nextDay(key) {
  return new Date(Date.parse(key) + 86400000).toISOString().slice(0, 10);
}

function minuteStamp(key, minutes) {
  const wallTime = Date.parse(key) + minutes * 60000;
  let estimate = wallTime;
  for (let i = 0; i < 3; i++) {
    const { year, month, day, hour, minute, second } = kyivParts(estimate);
    estimate += wallTime - Date.UTC(year, month - 1, day, hour, minute, second);
  }
  return estimate;
}

function toMinutes(time) {
  const [hour, minute] = time.split(":").map(Number);
  return minute < 60 && (hour < 24 || (hour === 24 && minute === 0)) ? hour * 60 + minute : NaN;
}

function merge(intervals) {
  const result = [];
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && last[1] >= start) last[1] = Math.max(last[1], end);
    else result.push([start, end]);
  }
  return result;
}

export function parseDay(html) {
  if (!html) return null;
  // Decode the source as plain text without attaching upstream markup to the page.
  const clean = html.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&(?:ndash|mdash|#8211|#8212);/gi, "–").replace(/\s+/g, " ");
  const date = clean.match(/\b(\d{2})\.(\d{2})\.(\d{4})\b/);
  if (!date) return null;
  const key = `${date[3]}-${date[2]}-${date[1]}`;
  if (!Number.isFinite(Date.parse(key)) || new Date(key).toISOString().slice(0, 10) !== key) return null;
  const groups = {};
  for (const [, group, summary] of clean.matchAll(/Група\s+(\d\.\d)\.?(.*?)(?=Група\s+\d\.\d|$)/gi)) {
    if (!GROUPS.includes(group)) continue;
    const ranges = [];
    for (const [, from, to] of summary.matchAll(/(\d{1,2}:\d{2})\s*(?:до|[–—-])\s*(\d{1,2}:\d{2})/gi)) {
      const start = toMinutes(from);
      const end = toMinutes(to);
      if (start < 1440 && Number.isFinite(end) && start !== end) ranges.push([start, end < start ? 1440 : end]);
    }
    if (ranges.length || /електроенергія\s+є|без\s+відключень|відключень\s+не\s+(?:буде|заплановано)/i.test(summary)) {
      groups[group] = merge(ranges);
    }
  }
  return Object.keys(groups).length ? { key, groups } : null;
}

export function powerPeriod(days, key, group, now) {
  const today = days[key]?.[group];
  if (!today) return null;
  const dayEnd = minuteStamp(key, 1440);
  const tomorrowKey = nextDay(key);
  const tomorrow = days[tomorrowKey]?.[group];
  const yesterdayKey = new Date(Date.parse(key) - 86400000).toISOString().slice(0, 10);
  const yesterday = days[yesterdayKey]?.[group];
  const toTimestamps = (day, intervals) => (intervals || []).map(([from, to]) =>
    [minuteStamp(day, from), minuteStamp(day, to)]).filter(([from, to]) => to > from);
  const outages = merge([
    ...toTimestamps(yesterdayKey, yesterday), ...toTimestamps(key, today),
    ...toTimestamps(tomorrowKey, tomorrow),
  ]);
  const firstKnown = minuteStamp(yesterday ? yesterdayKey : key, 0);
  const outage = outages.find(([start, end]) => start <= now && now < end);
  if (outage) {
    const [start, end] = outage;
    const transition = end !== (tomorrow ? minuteStamp(tomorrowKey, 1440) : dayEnd);
    return { off: true, start, end: transition ? end : null };
  }
  const previous = outages.filter(([, end]) => end <= now).at(-1);
  const next = outages.find(([start]) => start > now);
  return { off: false, start: previous?.[1] ?? firstKnown, end: next?.[0] ?? null };
}

export function clock(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
