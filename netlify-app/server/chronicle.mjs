import {createHash} from "node:crypto";

const dayMs = 86_400_000;
const isoDay = timestamp => new Date(timestamp).toISOString().slice(0, 10);
const number = value => Number.isFinite(value) ? value : null;
const worldKey = ({seed, width, height}) => createHash("sha256")
  .update(JSON.stringify([seed, width, height])).digest("hex");
const prefix = "chronicle-day/";

export function reportPeriod(type, date) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date ?? "")) return null;
  const time = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(time) || isoDay(time) !== date) return null;
  const selected = new Date(time);
  const year = selected.getUTCFullYear();
  const month = selected.getUTCMonth();
  if (year < 1970 || year > 9998) return null;
  const firstOf = offset => Date.UTC(year, offset, 1);
  const monday = time - ((selected.getUTCDay() + 6) % 7) * dayMs;
  const quarter = month - month % 3;
  const periods = {
    daily: [time, time + dayMs],
    weekly: [monday, monday + 7 * dayMs],
    monthly: [firstOf(month), firstOf(month + 1)],
    quarterly: [firstOf(quarter), firstOf(quarter + 3)],
    yearly: [firstOf(0), firstOf(12)],
  };
  if (!Object.hasOwn(periods, type)) return null;
  const [start, end] = periods[type];
  return {type, start, end};
}

function observation(snapshot) {
  const timestamp = Date.parse(snapshot?.captured_at);
  if (!snapshot?.world || !Number.isFinite(timestamp)) return null;
  const metric = snapshot.metrics?.find(row => row.tick === snapshot.tick);
  const inventory = Object.fromEntries(Object.entries(snapshot.supplies ?? {})
    .filter(([, amount]) => Number.isFinite(amount)));
  return {
    world: worldKey(snapshot.world), name: snapshot.world.name || "Aitizen Realm",
    timestamp, tick: snapshot.tick, population: number(snapshot.population),
    structures: Array.isArray(snapshot.buildings) && !snapshot.truncated ? snapshot.buildings.length : null,
    completed: Array.isArray(snapshot.buildings) && !snapshot.truncated
      ? snapshot.buildings.filter(building => building.progress >= 1).length : null,
    day: number(snapshot.calendar?.day), hour: number(snapshot.calendar?.hour),
    weather: snapshot.calendar?.weather, state: snapshot.state, inventory,
    resources: number(metric?.resources_available),
  };
}

export async function archiveObservation(db, snapshot, previousSnapshot, freshAlerts) {
  const current = observation(snapshot);
  if (!current) return;
  const key = prefix + current.world + "/" + isoDay(current.timestamp);
  const day = await db.get(key, {type: "json"});
  const previous = observation(previousSnapshot);
  const events = new Map((day?.events ?? []).map(event => [event.id, event]));
  for (const alert of freshAlerts) {
    if (previous?.world === current.world && current.tick >= previous.tick && alert.tick < previous.tick) continue;
    if (!events.has(alert.id)) events.set(alert.id, {...alert, observed: current.timestamp});
  }
  await db.setJSON(key, {
    first: day && day.first.timestamp <= current.timestamp ? day.first : current,
    last: day && day.last.timestamp > current.timestamp ? day.last : current,
    events: [...events.values()],
  });
}

export async function readChronicle(db, period) {
  const latest = observation(await db.get("snapshot/latest", {type: "json"}));
  const entries = await db.list({prefix});
  const inPeriod = timestamp => timestamp >= period.start && timestamp < period.end;
  const keys = entries.blobs.filter(({key}) => inPeriod(Date.parse(key.split("/").at(-1))));
  const days = [];
  for (let index = 0; index < keys.length; index += 24) {
    const batch = await Promise.all(keys.slice(index, index + 24).map(({key}) => db.get(key, {type: "json"})));
    days.push(...batch.filter(Boolean));
  }
  if (latest && inPeriod(latest.timestamp) && !days.some(day =>
    day.last.world === latest.world && isoDay(day.last.timestamp) === isoDay(latest.timestamp))) {
    days.push({first: latest, last: latest, events: []});
  }
  days.sort((a, b) => a.last.timestamp - b.last.timestamp);
  const last = days.at(-1)?.last;
  if (!last) return null;
  const series = days.filter(day => day.last.world === last.world);
  const events = new Map();
  for (const day of series) {
    for (const event of day.events) if (!events.has(event.id)) events.set(event.id, event);
  }

  return {
    ...period, startDate: isoDay(period.start), endDate: isoDay(period.end - dayMs),
    first: series[0].first, last, days: series,
    events: [...events.values()].sort((a, b) => a.observed - b.observed || a.tick - b.tick),
    totalDays: (period.end - period.start) / dayMs,
    worldCount: new Set(days.map(day => day.last.world)).size,
  };
}
