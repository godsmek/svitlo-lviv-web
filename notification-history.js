(() => {
  const STORE = "locations";
  const LIMIT = 30;
  const clock = new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", year: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  let opening;

  function database() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = indexedDB.open("svitlo-notification-history", 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); opening = undefined; };
          resolve(db);
        };
        request.onerror = () => reject(request.error);
      }).catch(error => {
        opening = undefined;
        throw error;
      });
    }
    return opening;
  }

  async function operate(mode, locationId, action) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const store = transaction.objectStore(STORE);
      const request = locationId == null ? store.getAll() : store.get(locationId);
      let result;
      request.onsuccess = () => { result = action(request.result, store); };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error ?? new Error("History transaction aborted"));
    });
  }

  function replaceLocations(locations) {
    return operate("readwrite", null, (rows, store) => {
      const previous = new Map(rows.map(row => [row.id, row]));
      locations.forEach((location, order) => {
        const { id, group, push, address, notifyAddressAlerts } = location;
        if (typeof id !== "string" || !id) return;
        const accountId = notifyAddressAlerts && Number.isSafeInteger(address?.accountId)
          ? address.accountId : null;
        const events = Array.isArray(push) ? push : [];
        const old = previous.get(id);
        if (!old || old.group !== group || old.order !== order || old.accountId !== accountId
            || old.events.join(",") !== events.join(",")) {
          store.put({ id, group, order, accountId, events, entries: old?.entries ?? [] });
        }
        previous.delete(id);
      });
      for (const id of previous.keys()) store.delete(id);
    });
  }

  function target(tag) {
    const address = /^address:([1-9]\d{0,14}):.+$/.exec(tag);
    if (address) return row => row.accountId === Number(address[1]);
    const schedule = /^change:\d+:([1-6]\.[12])$/.exec(tag);
    if (schedule) return row => row.group === schedule[1] && row.events.includes("change");
    const reminder = /^reminders:v1:sent:\d{4}-\d{2}-\d{2}:\d+:rem_(on_10|off_15|off_30)_lviv_([1-6])_([12])$/.exec(tag);
    if (reminder) {
      const event = reminder[1].replace("_", "");
      const group = reminder[2] + "." + reminder[3];
      return row => row.group === group && row.events.includes(event);
    }
    return null;
  }

  async function record({ title, body, tag }) {
    const matches = typeof tag === "string" && target(tag);
    if (!matches) return null;
    const time = Object.fromEntries(clock.formatToParts().map(part => [part.type, part.value]));
    const timestamp = time.day + "." + time.month + "." + time.year + " " + time.hour + ":" + time.minute;
    return operate("readwrite", null, (rows, store) => {
      const recipients = rows.filter(matches).sort((a, b) => a.order - b.order);
      for (const row of recipients) {
        if (row.entries.some(entry => entry.id === tag)) continue;
        row.entries.unshift({ id: tag, locationId: row.id, timestamp, title, fullText: body, isRead: false });
        row.entries.length = Math.min(row.entries.length, LIMIT);
        store.put(row);
      }
      return recipients.length ? { locationId: recipients[0].id, entryId: tag } : null;
    });
  }

  function updateEntries(locationId, edit) {
    return operate("readwrite", locationId, (row, store) => {
      if (row) store.put({ ...row, entries: edit(row.entries) });
    });
  }

  globalThis.svitloNotificationHistory = {
    replaceLocations,
    record,
    all: () => operate("readonly", null, rows => new Map(rows.map(row => [row.id, row.entries]))),
    markRead: (locationId, id) => updateEntries(locationId, entries => entries.map(entry =>
      id == null || entry.id === id ? { ...entry, isRead: true } : entry)),
    clear: locationId => updateEntries(locationId, () => []),
  };
})();
