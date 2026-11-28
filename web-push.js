import { workerApi } from "./api-config.js";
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
  const response = await fetch(workerApi("/api/webpush/" + path), data ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  } : { cache: "no-store" });
  if (!response.ok) {
    throw new Error(response.status === 503 ? "Сервіс сповіщень ще не налаштовано." : "Не вдалося оновити підписку.");
  }
  return data ? undefined : response.json();
}

let pending = Promise.resolve();

export function syncPush(locations, allowSubscribe = false) {
  const sync = pending.catch(() => {}).then(() => updateSubscription(locations, allowSubscribe));
  pending = sync;
  return sync;
}

async function updateSubscription(locations, allowSubscribe) {
  const options = new Map();
  for (const { group, push } of locations) {
    if (!push?.length) continue;
    if (!options.has(group)) options.set(group, new Set());
    push.forEach(event => options.get(group).add(event));
  }
  const storedEndpoint = localStorage.getItem(endpointKey);
  const preferences = [...options].sort(([a], [b]) => a.localeCompare(b))
    .map(([group, events]) => ({ group, events: [...events].sort() }));
  const signature = JSON.stringify(preferences);
  if (!options.size && !storedEndpoint) return;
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
  if (!options.size) {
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
    ...subscription.toJSON(), owner, preferences,
  });
  localStorage.setItem(endpointKey, subscription.endpoint);
  localStorage.setItem(syncedKey, signature);
}
