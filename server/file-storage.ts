// File-backed storage: the in-memory store plus a JSON snapshot on disk.
//
// Why this exists: the hosting provider's managed PostgreSQL would not start,
// and plain memory loses every place and every funnel event on each restart.
// A hosting plan's persistent folder (/data on Amvera) survives restarts and
// redeploys, so a snapshot there is enough — at this scale the whole dataset is
// a few hundred kilobytes and the app already holds it all in memory anyway.
//
// It is not a database and does not pretend to be one: a single process, no
// concurrent writers, no queries. If the data ever outgrows that, switch
// DATABASE_URL back on and DbStorage takes over with no other change.

import fs from "fs";
import path from "path";
import { MemStorage, MAX_EVENTS } from "./storage";
import type { AttractionPoint, Zone, Feedback, InsertEvent } from "@shared/schema";

/** Coalesce a burst of writes into one, so a page load isn't many fsyncs. */
const SAVE_DEBOUNCE_MS = 1_000;

interface Snapshot {
  version: 1;
  truncated?: boolean;
  points: AttractionPoint[];
  zones: Zone[];
  feedback: Feedback[];
  events: Array<InsertEvent & { createdAt: string }>;
}

export class FileStorage extends MemStorage {
  private readonly file: string;
  private timer: NodeJS.Timeout | null = null;
  private writing?: Promise<void>;
  private writeFailed = false;
  private readFailed = false;
  private dirty = false;
  get readable(){return !this.readFailed;}

  constructor(file: string) {
    super();
    this.file = file;
    this.load();
  }

  private load(): void {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf-8");
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        // A corrupt or unreadable file must not take the app down, but losing
        // data silently is worse than a loud log.
        this.readFailed = true;
        console.error(`!!! could not read ${this.file}:`, err);
      }
      return;
    }

    let snapshot: Snapshot;
    try {
      snapshot = JSON.parse(raw);
      if (
        snapshot?.version !== 1 ||
        ![snapshot.points, snapshot.zones, snapshot.feedback, snapshot.events].every(
          (rows) =>
            rows === undefined || (Array.isArray(rows) && rows.every((r) => r && typeof r === "object")),
        )
      )
        throw Error("snapshot");
    } catch (err) {
      this.readFailed = true;
      console.error("Snapshot could not be parsed. Overwrites disabled.");
      return;
    }

    for (const point of snapshot.points ?? []) {
      this.attractionPoints.set(point.id, { ...point, createdAt: new Date(point.createdAt) });
      this.currentPointId = Math.max(this.currentPointId, point.id + 1);
    }
    for (const zone of snapshot.zones ?? []) {
      this.zones.set(zone.id, { ...zone, createdAt: new Date(zone.createdAt) });
      this.currentZoneId = Math.max(this.currentZoneId, zone.id + 1);
    }
    for (const entry of snapshot.feedback ?? []) {
      this.feedback.set(entry.id, { ...entry, createdAt: new Date(entry.createdAt) });
      this.currentFeedbackId = Math.max(this.currentFeedbackId, entry.id + 1);
    }
    this.truncated = !!snapshot.truncated || (snapshot.events?.length ?? 0) > MAX_EVENTS;
    this.events = (snapshot.events ?? [])
      .slice(-MAX_EVENTS)
      .map((e) => ({ ...e, createdAt: new Date(e.createdAt) }));

    console.log(
      `storage: loaded ${this.attractionPoints.size} places, ${this.feedback.size} ratings, ` +
        `${this.events.length} events from ${this.file}`,
    );
  }

  protected override onChange(): void {
    this.dirty = true;
    if (this.timer || this.readFailed) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.save().catch(() => {
          this.onChange();
        });
      },
      this.writeFailed ? 10000 : SAVE_DEBOUNCE_MS,
    );
    this.timer.unref();
  }

  override status() {
    return this.readFailed
      ? "Не удалось открыть снимок. Запись отключена."
      : this.writeFailed
        ? "Не удаётся записать снимок. Повтор через 10 секунд."
        : "Файловое хранилище";
  }

  async save(): Promise<void> {
    if (this.readFailed) throw Error("Unreadable snapshot");
    if (this.writing) await this.writing;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return;
    this.dirty = false;
    this.writing = this.persist();
    try {
      await this.writing;
      this.writeFailed = false;
    } catch (err) {
      this.dirty = true;
      this.writeFailed = true;
      console.error("Snapshot write failed");
      throw err;
    } finally {
      this.writing = undefined;
    }
  }

  private async persist() {
    const snapshot: Snapshot = {
      version: 1,
      truncated: this.truncated,
      points: Array.from(this.attractionPoints.values()),
      zones: Array.from(this.zones.values()),
      feedback: Array.from(this.feedback.values()),
      events: this.events as unknown as Snapshot["events"],
    };

    // Write beside the target and rename: a crash mid-write then leaves the
    // previous good snapshot in place instead of a truncated file.
    const tmp = `${this.file}.tmp`;
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    await fs.promises.writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600, flush: true });
    await fs.promises.rename(tmp, this.file);
  }
}

/**
 * Where to keep the snapshot, or null to stay in memory only.
 *
 * DATA_DIR is set by whoever runs us; on Amvera the persistent mount is /data.
 * Nothing is written unless the folder is actually writable, because a
 * snapshot on an ephemeral disk is a false promise.
 */
export function resolveDataFile(): string | null {
  const dir = process.env.DATA_DIR;
  if (!dir) return null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (err) {
    console.error(`!!! DATA_DIR=${dir} is not writable — falling back to memory:`, err);
    return null;
  }
  return path.join(dir, "fatera.json");
}
