import { eq, desc, lt, inArray, or } from "drizzle-orm";
import {
  attractionPoints,
  zones,
  feedback,
  events,
  type AttractionPoint,
  type InsertAttractionPoint,
  type Zone,
  type InsertZone,
  type Feedback,
  type InsertFeedback,
  type InsertEvent,
} from "@shared/schema";
import { db } from "./db";
import { aggregate, type Report } from "./analytics";

export class CapacityError extends Error {}
export const MAX_EVENTS = 100_000;

export interface IStorage {
  purgeExpired(now?: number): Promise<void>;
  // Attraction Points
  getAttractionPoints(userId: string): Promise<AttractionPoint[]>;
  getAttractionPoint(id: number): Promise<AttractionPoint | undefined>;
  createAttractionPoint(point: InsertAttractionPoint): Promise<AttractionPoint>;
  updateAttractionPoint(
    id: number,
    patch: Partial<InsertAttractionPoint>,
  ): Promise<AttractionPoint | undefined>;
  deleteAttractionPoint(id: number): Promise<boolean>;
  deleteAttractionPointsForUser(userId: string): Promise<void>;

  // Zones
  getZones(userId: string): Promise<Zone[]>;
  createZone(zone: InsertZone): Promise<Zone>;
  deleteZonesForUser(userId: string): Promise<void>;

  // Feedback
  createFeedback(entry: InsertFeedback): Promise<Feedback>;
  getFeedback(id: number): Promise<Feedback | undefined>;
  addFeedbackComment(id: number, comment: string): Promise<boolean>;
  listFeedback(limit: number): Promise<Feedback[]>;

  // Funnel
  createEvent(entry: InsertEvent): Promise<void>;
  report(days: number, threads: boolean): Promise<Report>;
  status(): string;
}

// In-memory storage. Also the base class for the file-backed storage, which
// only adds saving and loading — so the fields and the mutation hook below are
// protected rather than private, and every method that changes something calls
// `onChange()` on its way out.
export class MemStorage implements IStorage {
  protected attractionPoints: Map<number, AttractionPoint>;
  protected zones: Map<number, Zone>;
  protected feedback: Map<number, Feedback>;
  protected events: Array<InsertEvent & { createdAt: Date }> = [];
  protected currentPointId: number;
  protected currentZoneId: number;
  protected currentFeedbackId: number;

  /** Called after anything changes. A no-op here; FileStorage saves. */
  protected onChange(): void {}

  async purgeExpired(now=Date.now()) {
    let changed = false;
    const fresh=(date:Date,days:number)=>date.getTime()>=now-days*86400000;
    this.attractionPoints.forEach((v,id)=>{
      if(!fresh(v.createdAt,30)){this.attractionPoints.delete(id);changed=true;}
    });
    this.zones.forEach((v,id)=>{
      if(!fresh(v.createdAt,30) || (v.pointId!=null && !this.attractionPoints.has(v.pointId))){
        this.zones.delete(id);changed=true;
      }
    });
    this.feedback.forEach((v,id)=>{
      if(!fresh(v.createdAt,30)){this.feedback.delete(id);changed=true;}
    });
    const kept=this.events.filter(v=>fresh(v.createdAt,90));
    if(kept.length!==this.events.length){this.events=kept;changed=true;}
    if(changed)this.onChange();
  }

  constructor() {
    this.attractionPoints = new Map();
    this.zones = new Map();
    this.feedback = new Map();
    this.currentPointId = 1;
    this.currentZoneId = 1;
    this.currentFeedbackId = 1;
  }

  async getAttractionPoints(userId: string): Promise<AttractionPoint[]> {
    return Array.from(this.attractionPoints.values()).filter((point) => point.userId === userId);
  }

  async getAttractionPoint(id: number): Promise<AttractionPoint | undefined> {
    return this.attractionPoints.get(id);
  }

  async createAttractionPoint(insertPoint: InsertAttractionPoint): Promise<AttractionPoint> {
    if (this.attractionPoints.size >= 25_000) throw new CapacityError();
    const id = this.currentPointId++;
    const point: AttractionPoint = {
      ...insertPoint,
      id,
      arrivalHour: insertPoint.arrivalHour ?? 9,
      transport: insertPoint.transport ?? "public_transport",
      createdAt: new Date(),
    };
    this.attractionPoints.set(id, point);
    this.onChange();
    return point;
  }

  async updateAttractionPoint(
    id: number,
    patch: Partial<InsertAttractionPoint>,
  ): Promise<AttractionPoint | undefined> {
    const existing = this.attractionPoints.get(id);
    if (!existing) return undefined;
    const updated = { ...existing, ...patch };
    this.attractionPoints.set(id, updated);
    this.onChange();
    return updated;
  }

  async deleteAttractionPoint(id: number): Promise<boolean> {
    const removed = this.attractionPoints.delete(id);
    if (removed) {
      this.zones.forEach((zone,zoneId)=>{if(zone.pointId===id)this.zones.delete(zoneId);});
      this.onChange();
    }
    return removed;
  }

  async deleteAttractionPointsForUser(userId: string): Promise<void> {
    const idsToDelete = Array.from(this.attractionPoints.entries())
      .filter(([, point]) => point.userId === userId)
      .map(([id]) => id);

    idsToDelete.forEach((id) => this.attractionPoints.delete(id));
    if (idsToDelete.length) this.onChange();
  }

  async getZones(userId: string): Promise<Zone[]> {
    return Array.from(this.zones.values()).filter((zone) => zone.userId === userId);
  }

  async createZone(insertZone: InsertZone): Promise<Zone> {
    if (this.zones.size >= 50_000) throw new CapacityError();
    const id = this.currentZoneId++;
    const zone: Zone = {
      ...insertZone,
      id,
      createdAt: new Date(),
      pointId: insertZone.pointId ?? null,
    };
    this.zones.set(id, zone);
    this.onChange();
    return zone;
  }

  async deleteZonesForUser(userId: string): Promise<void> {
    const zonesToDelete = Array.from(this.zones.entries()).filter(([_, zone]) => zone.userId === userId);

    zonesToDelete.forEach(([id]) => {
      this.zones.delete(id);
    });
    if (zonesToDelete.length) this.onChange();
  }

  async createFeedback(entry: InsertFeedback): Promise<Feedback> {
    if (this.feedback.size >= 5_000) throw new CapacityError();
    const id = this.currentFeedbackId++;
    const saved: Feedback = {
      ...entry,
      id,
      comment: entry.comment ?? null,
      context: entry.context ?? null,
      createdAt: new Date(),
    };
    this.feedback.set(id, saved);
    this.onChange();
    return saved;
  }

  async getFeedback(id: number): Promise<Feedback | undefined> {
    return this.feedback.get(id);
  }

  async addFeedbackComment(id: number, comment: string): Promise<boolean> {
    const existing = this.feedback.get(id);
    if (!existing) return false;
    this.feedback.set(id, { ...existing, comment });
    this.onChange();
    return true;
  }

  async listFeedback(limit: number): Promise<Feedback[]> {
    return Array.from(this.feedback.values())
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  async createEvent(entry: InsertEvent): Promise<void> {
    this.events.push({ ...entry, createdAt: new Date() });
    if (this.events.length > MAX_EVENTS) {
      this.truncated = true;
      this.events = this.events.slice(-95_000);
    }
    this.onChange();
  }

  protected truncated = false;
  status() {
    return "Временная память. После перезапуска данные пропадут.";
  }
  async report(days: number, threads: boolean) {
    return aggregate(this.events, days, threads, Date.now(), this.truncated);
  }
}

// PostgreSQL-backed storage (Drizzle ORM). Used when DATABASE_URL is set.
export class DbStorage implements IStorage {
  async purgeExpired(now=Date.now()) {
    const cutoff = new Date(now-30*86400000);
    await db.transaction(async tx=>{
      const expired = tx.select({id:attractionPoints.id}).from(attractionPoints).where(lt(attractionPoints.createdAt,cutoff));
      await tx.delete(zones).where(or(lt(zones.createdAt,cutoff),inArray(zones.pointId,expired)));
      await tx.delete(attractionPoints).where(lt(attractionPoints.createdAt,cutoff));
      await tx.delete(feedback).where(lt(feedback.createdAt,cutoff));
      await tx.delete(events).where(lt(events.createdAt,new Date(now-90*86400000)));
    });
  }
  async getAttractionPoints(userId: string): Promise<AttractionPoint[]> {
    return db.select().from(attractionPoints).where(eq(attractionPoints.userId, userId));
  }

  async getAttractionPoint(id: number): Promise<AttractionPoint | undefined> {
    const rows = await db.select().from(attractionPoints).where(eq(attractionPoints.id, id));
    return rows[0];
  }

  async createAttractionPoint(insertPoint: InsertAttractionPoint): Promise<AttractionPoint> {
    const rows = await db.insert(attractionPoints).values(insertPoint).returning();
    return rows[0];
  }

  async updateAttractionPoint(
    id: number,
    patch: Partial<InsertAttractionPoint>,
  ): Promise<AttractionPoint | undefined> {
    const rows = await db.update(attractionPoints).set(patch).where(eq(attractionPoints.id, id)).returning();
    return rows[0];
  }

  async deleteAttractionPoint(id: number): Promise<boolean> {
    return db.transaction(async tx=>{
      await tx.delete(zones).where(eq(zones.pointId,id));
      const rows = await tx.delete(attractionPoints).where(eq(attractionPoints.id, id))
        .returning({ id: attractionPoints.id });
      return rows.length > 0;
    });
  }

  async deleteAttractionPointsForUser(userId: string): Promise<void> {
    await db.delete(attractionPoints).where(eq(attractionPoints.userId, userId));
  }

  async getZones(userId: string): Promise<Zone[]> {
    return db.select().from(zones).where(eq(zones.userId, userId));
  }

  async createZone(insertZone: InsertZone): Promise<Zone> {
    const rows = await db
      .insert(zones)
      .values({ ...insertZone, pointId: insertZone.pointId ?? null })
      .returning();
    return rows[0];
  }

  async deleteZonesForUser(userId: string): Promise<void> {
    await db.delete(zones).where(eq(zones.userId, userId));
  }

  async createFeedback(entry: InsertFeedback): Promise<Feedback> {
    const rows = await db.insert(feedback).values(entry).returning();
    return rows[0];
  }

  async getFeedback(id: number): Promise<Feedback | undefined> {
    const rows = await db.select().from(feedback).where(eq(feedback.id, id)).limit(1);
    return rows[0];
  }

  async addFeedbackComment(id: number, comment: string): Promise<boolean> {
    const rows = await db
      .update(feedback)
      .set({ comment })
      .where(eq(feedback.id, id))
      .returning({ id: feedback.id });
    return rows.length > 0;
  }

  async listFeedback(limit: number): Promise<Feedback[]> {
    return db.select().from(feedback).orderBy(desc(feedback.createdAt)).limit(limit);
  }

  async createEvent(entry: InsertEvent): Promise<void> {
    await db.insert(events).values(entry);
  }

  status() {
    return "PostgreSQL";
  }
  async report(days: number, threads: boolean) {
    // Limit memory and query time even if a public campaign generates many events.
    const rows = await db
      .select()
      .from(events)
      .orderBy(desc(events.id))
      .limit(MAX_EVENTS + 1);
    return aggregate(
      rows.slice(0, MAX_EVENTS).reverse(),
      days,
      threads,
      Date.now(),
      rows.length > MAX_EVENTS,
    );
  }
}
