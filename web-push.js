import { apiUrls } from "./api-config.js";
const ownerKey = "svitlo.push-owner";
const endpointKey = "svitlo.push-endpoint";
const syncedKey = "svitlo.push-synced";

export const installed = () => navigator.standalone || matchMedia("(display-mode: standalone)").matches;
export const onIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function decodeKey(key) {
  return Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
}

async function request(path, data) {
  const options = data ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  } : { cache: "no-store" };
  let status;
  for (const url of apiUrls("/api/webpush/" + path)) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(5000) });
      if (response.ok) return data ? undefined : await response.json();
      status = response.status;
      if (status < 500 && status !== 404 && status !== 429) break;
    } catch { /* Try the direct Worker if the proxy is unavailable. */ }
  }
  if (!status || status === 404 || status === 429 || status >= 500) {
    throw new Error("Сервіс сповіщень тимчасово недоступний. Спробуйте ще раз пізніше.");
  }
  throw new Error("Не вдалося оновити підписку.");
}

let pending = Promise.resolve();

export function syncPush(locations, allowSubscribe = false) {
  const sync = pending.catch(() => {}).then(() => updateSubscription(locations, allowSubscribe));
  pending = sync;
  return sync;
}

async function updateSubscription(locations, allowSubscribe) {
  const options = new Map();
  const addressOptions = new Map();
  for (const { group, push, address, notifyAddressAlerts } of locations) {
    if (notifyAddressAlerts && address?.accountId) addressOptions.set(address.accountId, address);
    if (!push?.length) continue;
    if (!options.has(group)) options.set(group, new Set());
    push.forEach(event => options.get(group).add(event));
  }
  const storedEndpoint = localStorage.getItem(endpointKey);
  const preferences = [...options].sort(([a], [b]) => a.localeCompare(b))
    .map(([group, events]) => ({ group, events: [...events].sort() }));
  const addresses = [...addressOptions.values()].sort((a, b) => a.accountId - b.accountId);
  const enabled = options.size || addresses.length;
  const signature = JSON.stringify(addresses.length ? { preferences, addresses } : preferences);
  if (!enabled && !storedEndpoint) return;
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    throw new Error("Цей браузер не підтримує Web Push.");
  }
  const registration = await navigator.serviceWorker.getRegistration("./");
  if (!registration?.active) throw new Error("Зачекайте на активацію застосунку й повторіть.");
  let subscription = await registration.pushManager.getSubscription();
  let owner = localStorage.getItem(ownerKey);
  if (!owner) {
    owner = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(ownerKey, owner);
  }
  if (!enabled) {
    await request("unsubscribe", { endpoint: storedEndpoint, owner });
    await subscription?.unsubscribe();
    localStorage.removeItem(endpointKey);
    localStorage.removeItem(syncedKey);
    return;
  }
  if (!allowSubscribe && subscription?.endpoint === storedEndpoint
      && localStorage.getItem(syncedKey) === signature) return;
  if (!subscription) {
    if (!allowSubscribe) throw new Error("Відкрийте сповіщення локації, щоб відновити підписку.");
    const { publicKey } = await request("key");
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: decodeKey(publicKey),
    });
  }
  if (storedEndpoint && storedEndpoint !== subscription.endpoint) {
    await request("unsubscribe", { endpoint: storedEndpoint, owner });
  }
  await request("subscribe", {
    ...subscription.toJSON(), owner, preferences, addresses,
  });
  localStorage.setItem(endpointKey, subscription.endpoint);
  localStorage.setItem(syncedKey, signature);
}
