import { actions, channel, type Action } from "../shared/metrics";
import type { InsertEvent } from "@shared/schema";

export type RecordRow = Omit<InsertEvent, "name"> & { name: string; createdAt: Date };
export const sources = ["Прямой", "Threads", "Telegram", "ВКонтакте", "Instagram", "Поиск", "Другой"];
const day = 86400000;
function moscowDay(timestamp: number) {
  return Math.floor((timestamp + 10800000) / day);
}

export function normalizeEvent(data: InsertEvent): InsertEvent | null {
  try {
    const { v, demo, target } = JSON.parse(data.props ?? "{}");
    if (v !== 2 || typeof demo !== "boolean" || data.name === "address_checked") return null;
    const action = data.name === "view" || data.name === "click";
    if (action && (typeof target !== "string" || !Object.hasOwn(actions, target))) return null;
    return {
      name: data.name,
      userId: data.userId,
      source: sources.includes(data.source ?? "") ? data.source : channel(data.source),
      props: JSON.stringify({ v: 2, demo, target: action ? target : undefined }),
    };
  } catch {
    return null;
  }
}

export function aggregate(
  rows: RecordRow[],
  days: number,
  threads = false,
  now = Date.now(),
  truncated = false,
) {
  const today = moscowDay(now),
    start = today - days + 1;
  const visitors = new Map<
    string,
    { first: number; source: string; days: Set<number>; stage: number; opens: number }
  >();
  const series = Array.from({ length: days }, (_, i) => ({
    date: new Date((start + i) * day).toISOString().slice(0, 10),
    visitors: 0,
  }));
  const clicks = new Map<
    string,
    { target: Action; demo: boolean; seen: Set<string>; clicked: Set<string>; hits: number }
  >();
  let empty = 0,
    failed = 0,
    success = 0,
    demoResults = 0;
  const mapUsers = new Set<string>(),
    searchUsers = new Set<string>();
  // Rows arrive in chronological order. Attribute returning browsers to their first observed opening.
  for (const row of rows) {
    const time = row.createdAt.getTime();
    if (!Number.isFinite(time) || time > now || !row.props) continue;
    let props;
    try {
      props = JSON.parse(row.props);
    } catch {
      continue;
    }
    if (props?.v !== 2) continue;
    const { userId: id, name } = row;
    const date = moscowDay(time);
    let visitor = visitors.get(id);
    if (name === "open" && !visitor) {
      const source = sources.includes(row.source ?? "") ? row.source! : "Другой";
      visitor = { first: date, source, days: new Set(), stage: 0, opens: 0 };
      visitors.set(id, visitor);
    }
    if (!visitor || date < start || (threads && visitor.source !== "Threads")) continue;
    if (name === "open") {
      if (!visitor.days.has(date)) series[date - start].visitors++;
      visitor.days.add(date);
      visitor.opens++;
      visitor.stage ||= 1;
    }
    if (!visitor.opens) continue;
    if (name === "click" || name === "view") {
      if (typeof props.target !== "string" || !Object.hasOwn(actions, props.target)) continue;
      const key = String(props.demo) + "/" + props.target;
      const item = clicks.get(key) ?? {
        target: props.target as Action,
        demo: !!props.demo,
        seen: new Set<string>(),
        clicked: new Set<string>(),
        hits: 0,
      };
      clicks.set(key, item);
      if (name === "view") item.seen.add(id);
      else {
        item.clicked.add(id);
        item.hits++;
        if (!props.demo && props.target === "amenities" && visitor.stage === 3) visitor.stage = 4;
      }
    }
    if (name === "demo_zone") demoResults++;
    if (props.demo) continue;
    if (name === "point_map") mapUsers.add(id);
    if (name === "point_search") searchUsers.add(id);
    if (name === "place_added" && visitor.stage === 1) visitor.stage = 2;
    if (name === "zone_shown") {
      success++;
      if (visitor.stage === 2) visitor.stage = 3;
    }
    if (name === "zone_empty") empty++;
    if (name === "zone_error") failed++;
  }
  const active = Array.from(visitors.values()).filter((v) => v.opens > 0);
  const cohorts = active.filter((v) => v.first >= start);
  const retention = [1, 7, 30].map((offset) => {
    const eligible = cohorts.filter((v) => v.first + offset < today);
    return {
      offset,
      eligible: eligible.length,
      returned: eligible.filter((v) => v.days.has(v.first + offset)).length,
    };
  });
  const targets = Array.from(clicks.values(), (row) => ({
    target: row.target,
    demo: row.demo,
    views: row.seen.size,
    clicked: Array.from(row.clicked).filter((id) => row.seen.has(id)).length,
    hits: row.hits,
  })).sort((a, b) => b.hits - a.hits || b.views - a.views);
  return {
    asOf: now,
    days,
    threads,
    truncated,
    visitors: active.length,
    newVisitors: cohorts.length,
    opens: active.reduce((n, v) => n + v.opens, 0),
    returning: active.filter((v) => v.days.size > 1 || v.first < start).length,
    activeDays: [
      active.filter((v) => v.days.size === 1).length,
      active.filter((v) => v.days.size >= 2 && v.days.size <= 3).length,
      active.filter((v) => v.days.size >= 4).length,
    ],
    funnel: [1, 2, 3, 4].map((stage) => active.filter((v) => v.stage >= stage).length),
    retention,
    series,
    targets,
    success,
    empty,
    failed,
    demoResults,
    mapUsers: mapUsers.size,
    searchUsers: searchUsers.size,
    sources: sources
      .map((source) => ({
        source,
        visitors: active.filter((v) => v.source === source).length,
        activated: active.filter((v) => v.source === source && v.stage >= 2).length,
      }))
      .filter((s) => s.visitors > 0)
      .sort((a, b) => b.visitors - a.visitors),
  };
}
export type Report = ReturnType<typeof aggregate>;
