import { getBudget } from "./providers/budget";
import { forwardPhoneEvent, registerPhoneReceiver, relayEnabled } from "./phone-metrics";
import { mapSession, owner, publicRecord, publicMode } from "./map-session";
import { getPointType } from "@shared/point-types";
import type { Express, RequestHandler } from "express";
import { createServer, type Server } from "http";
import { CapacityError } from "./storage";
import { storage } from "./storage-instance";
import { insertAttractionPointSchema } from "@shared/schema";
import { searchAddress, reverseGeocode, findDistrictsInPolygon } from "./geocode";
import { computeOptimalArea } from "./isochrone";
import { ProviderLimitError, routingProvider } from "./providers";
import { travelTimeMinutes } from "./travel-time";
import { renderFeedbackPage } from "./feedback-page";
import { registerAdmin, adminHeaders, authorize } from "./admin";
import {normalizeEvent} from "./analytics";
import { renderDiagPage } from "./diag-page";
import { feedbackRequest, insertEventSchema } from "@shared/schema";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request } from "express";
import { z } from "zod";
import { departureTime, nextServiceDay, journeyKey } from "@shared/journey";

// Helper function to calculate distance between two points (Haversine formula)
function calculateDistance(point1: { lat: number; lng: number }, point2: { lat: number; lng: number }): number {
  const R = 6371000; // Earth's radius in meters
  const dLat = (point2.lat - point1.lat) * Math.PI / 180;
  const dLng = (point2.lng - point1.lng) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
            Math.cos(point1.lat * Math.PI / 180) * Math.cos(point2.lat * Math.PI / 180) *
            Math.sin(dLng/2) * Math.sin(dLng/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

// Calculate optimal living areas between attraction points
function calculateOptimalLivingAreas(points: any[]) {
  if (points.length === 0) return [];
  
  // An overlap cannot exist if two straight-line travel radii don't meet.
  // Stop before scanning a grid spanning two distant cities.
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    for (const b of points.slice(i + 1)) {
      if (calculateDistance({ lat: a.latitude, lng: a.longitude },
          { lat: b.latitude, lng: b.longitude }) >
          (a.travelTimeMinutes + b.travelTimeMinutes) * 300) return [];
    }
  }

  const optimalAreas: Array<{
    lat: number;
    lng: number;
    radius: number;
    type: 'ideal' | 'good' | 'far';
    score: number;
  }> = [];

  // Define search bounds around all points
  const latitudes = points.map(p => p.latitude);
  const longitudes = points.map(p => p.longitude);
  const bounds = {
    north: Math.max(...latitudes) + 0.05,
    south: Math.min(...latitudes) - 0.05,
    east: Math.max(...longitudes) + 0.05,
    west: Math.min(...longitudes) - 0.05,
  };

  const gridSize = Math.max(0.005, (bounds.north - bounds.south) / 160, (bounds.east - bounds.west) / 160);
  
  // Analyze each point in the grid
  for (let lat = bounds.south; lat <= bounds.north; lat += gridSize) {
    for (let lng = bounds.west; lng <= bounds.east; lng += gridSize) {
      const gridPoint = { lat, lng };
      let totalScore = 0;
      let maxTime = 0;
      let allPointsReachable = true;

      // Calculate accessibility to each attraction point
      for (const point of points) {
        const distance = calculateDistance(gridPoint, {
          lat: point.latitude,
          lng: point.longitude,
        });
        
        // Convert distance to travel time (300m/min average)
        const travelTime = distance / 300;
        const maxAllowedTime = point.travelTimeMinutes;
        
        maxTime = Math.max(maxTime, travelTime);
        
        if (travelTime <= maxAllowedTime) {
          // Score: better for closer distances (all points have equal priority now)
          const distanceScore = (1 - travelTime / maxAllowedTime) * 10;
          totalScore += distanceScore;
        } else {
          allPointsReachable = false;
          break; // This location doesn't work
        }
      }

      // Only consider locations where all points are reachable
      if (allPointsReachable && totalScore > 0) {
        // Determine zone type based on efficiency score and max travel time
        const avgAllowedTime = points.reduce((sum, p) => sum + p.travelTimeMinutes, 0) / points.length;
        const efficiency = totalScore / (points.length * 10); // Normalize score (max points * score factor)
        
        let type: 'ideal' | 'good' | 'far';
        let radius: number;
        
        // Classify zones based on travel time efficiency relative to each point's individual limit
        const worstTimeRatio = Math.max(...points.map(point => {
          const distance = calculateDistance(gridPoint, {
            lat: point.latitude,
            lng: point.longitude,
          });
          const travelTime = distance / 300;
          return travelTime / point.travelTimeMinutes;
        }));
        
        // Use very generous thresholds to ensure all zone types
        if (worstTimeRatio <= 0.9) {
          type = 'ideal';
          radius = 1000;
        } else if (worstTimeRatio <= 0.98) {
          type = 'good';
          radius = 800;
        } else {
          type = 'far';
          radius = 600;
        }
        
        optimalAreas.push({
          lat,
          lng,
          radius,
          type,
          score: totalScore,
        });
      }
    }
  }

  // Sort by score and separate by type
  let idealAreas = optimalAreas.filter(a => a.type === 'ideal').sort((a, b) => b.score - a.score);
  let goodAreas = optimalAreas.filter(a => a.type === 'good').sort((a, b) => b.score - a.score);
  const farAreas = optimalAreas.filter(a => a.type === 'far').sort((a, b) => b.score - a.score);
  
  // Force create ideal zones from best good zones if no ideal zones exist
  if (idealAreas.length === 0 && goodAreas.length > 0) {
    const bestGoodAreas = goodAreas.slice(0, 3);
    bestGoodAreas.forEach(area => {
      area.type = 'ideal';
      area.radius = 1000;
    });
    idealAreas = bestGoodAreas;
    goodAreas = goodAreas.slice(3);
  }
  
  const finalAreas: typeof optimalAreas = [];
  
  // Add areas ensuring we have different types
  const addAreasOfType = (areas: typeof optimalAreas, maxCount: number) => {
    for (const area of areas) {
      // Check if this area overlaps significantly with existing areas
      const overlaps = finalAreas.some(existing => {
        const distance = calculateDistance(area, existing);
        return distance < Math.min(area.radius, existing.radius) * 0.7;
      });
      
      if (!overlaps) {
        finalAreas.push(area);
      }
      
      if (finalAreas.filter(a => a.type === area.type).length >= maxCount) break;
    }
  };
  
  // Add up to 3 ideal, 7 good, and 3 far areas
  addAreasOfType(idealAreas, 3);
  addAreasOfType(goodAreas, 7);
  addAreasOfType(farAreas, 3);
  
  return finalAreas;
}

// Abuse limits. These don't stop a real DDoS (that belongs at the edge), but
// they keep one client from draining the 2GIS quota or hammering the service.
//
// Counting per IP alone is wrong for our audience: Russian mobile carriers put
// thousands of subscribers behind a handful of addresses, so a link shared on
// social media would have arrivals locking each other out. Count per anonymous
// browser id instead, and keep a much higher per-IP ceiling as the backstop
// against a single scripted host.
function clientKey(req: Request): string {
  const body = req.body as { userId?: unknown } | undefined;
  const fromBody = typeof body?.userId === "string" ? body.userId : "";
  const id = (owner(req) || fromBody).slice(0, 64);
  // ipKeyGenerator normalises IPv6 so a client can't cycle through a /64.
  return id ? `u:${id}` : `ip:${ipKeyGenerator(req.ip ?? "")}`;
}

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  keyGenerator: clientKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Слишком много запросов. Попробуйте через несколько минут." },
});

// Per-address ceiling. Set well above what a shared mobile network produces,
// but low enough to stop one machine hammering us.
const perIpCeiling = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 6000,
  keyGenerator: (req: Request) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: false,
  legacyHeaders: false,
  message: { message: "Слишком много запросов с этого адреса." },
});

// Each of these calls the routing provider once per place — the expensive path.
const expensiveLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 40,
  keyGenerator: clientKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Слишком много расчётов подряд. Подождите пару минут." },
});

// Protects the 2GIS quota from one host, without punishing a shared carrier.
const expensivePerIpCeiling = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 400,
  keyGenerator: (req: Request) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: false,
  legacyHeaders: false,
  message: { message: "Слишком много расчётов с этого адреса." },
});

const feedbackLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Слишком много отзывов подряд." },
});

// Keeps one anonymous browser from filling the database.
const MAX_POINTS_PER_USER = 20;

// The live pilot can calculate a temporary example without writing it to a user's points.
const exampleSchema = z.array(
  insertAttractionPointSchema.omit({ userId: true, address: true }).extend({
    id: z.number().int().negative(),
  }),
).min(1).max(MAX_POINTS_PER_USER).refine(
  points => new Set(points.map(p => p.id)).size === points.length,
);

function livePilot() {
  return process.env.FATERA_LIVE_PILOT === "1" && process.env.NODE_ENV === "development";
}

async function routingPoints(req: Request) {
  if (req.body.examplePoints === undefined) {
    return storage.getAttractionPoints(owner(req));
  }
  if (!livePilot()) return [];
  const parsed = exampleSchema.safeParse(req.body.examplePoints);
  return parsed.success ? parsed.data : [];
}

export async function registerRoutes(app: Express): Promise<Server> {
  registerAdmin(app);
  registerPhoneReceiver(app);
  app.get("/api/admin/quota",adminHeaders,authorize(),(_req,res)=>{
    res.json(getBudget().snapshot());
  });
  // A surge in analytics must not use the budget for map operations.
  const eventWindow = 15 * 60 * 1000;
  const eventIpLimit = rateLimit({ windowMs: eventWindow, limit: 6000, legacyHeaders: false });
  const eventLimit = rateLimit({ windowMs: eventWindow, limit: 600, keyGenerator: clientKey, legacyHeaders: false });
  app.post("/api/events", eventIpLimit, eventLimit, async (req, res) => {
    const parsed = insertEventSchema.safeParse(req.body);
    try {
      const event = parsed.success && normalizeEvent(parsed.data);
      if (relayEnabled) {
        if (!event) return res.sendStatus(400);
        return res.sendStatus(await forwardPhoneEvent(event) ? 204 : 503);
      }
      if (event) await storage.createEvent(event);
    } catch {
      console.error("Failed to record event");
      if (relayEnabled) return res.sendStatus(503);
    }
    res.status(204).send();
  });

  app.use("/api", perIpCeiling);

  // Every new tab reads these public flags without a browser ID. Behind
  // carrier NAT, that traffic must not consume the shared geocoding budget.
  app.get("/api/pilot/capabilities", (_req, res) => {
    res.json({ routing: routingProvider.isAvailable(), livePilot: livePilot(), ...(publicMode && {publicMode:true}) });
  });

  app.use("/api", (req,res,next)=>{
    if (!/^\/(attraction-points|zones|reset|check-address|feedback|geocode)(\/|$)/i.test(req.path)) return next();
    return mapSession(req,res,next);
  });
  app.use("/api", generalLimiter);
  app.use("/api/zones/calculate", expensivePerIpCeiling, expensiveLimiter);
  app.use("/api/check-address", expensivePerIpCeiling, expensiveLimiter);

  // Get attraction points for a user
  app.get("/api/attraction-points", async (req, res) => {
    try {
      const userId = owner(req);
      const points = await storage.getAttractionPoints(userId);
      res.json(points.map(publicRecord));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch attraction points" });
    }
  });

  // Create new attraction point
  app.post("/api/attraction-points", async (req, res) => {
    try {
      const validatedData = insertAttractionPointSchema.parse({...req.body,userId:owner(req)});

      const existing = await storage.getAttractionPoints(validatedData.userId);
      if (existing.length >= MAX_POINTS_PER_USER) {
        return res.status(400).json({
          message: `Можно добавить не больше ${MAX_POINTS_PER_USER} мест. Удалите лишние.`,
        });
      }

      const point = await storage.createAttractionPoint(validatedData);
      res.status(201).json(publicRecord(point));
    } catch (error) {
      if(error instanceof CapacityError) return res.status(503).json({message:"Временно нет места для новых данных"});
      if (error instanceof z.ZodError) {
        res.status(400).json({ message: "Invalid data", errors: error.issues });
      } else {
        res.status(500).json({ message: "Failed to create attraction point" });
      }
    }
  });

  // Update an existing attraction point (time, transport, type…).
  app.patch("/api/attraction-points/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (Number.isNaN(id)) {
        return res.status(400).json({ message: "Invalid id" });
      }

      // Same ownership rule as delete — ids are sequential and guessable.
      const userId = owner(req);
      const existing = await storage.getAttractionPoint(id);
      if (!existing || !userId || existing.userId !== userId) {
        return res.status(404).json({ message: "Attraction point not found" });
      }

      const patchSchema = insertAttractionPointSchema.omit({ userId: true }).extend({
        arrivalHour: insertAttractionPointSchema.shape.arrivalHour.removeDefault(),
        transport: insertAttractionPointSchema.shape.transport.removeDefault(),
      }).partial();
      const patch = patchSchema.parse(req.body);
      if (req.body.previous) {
        const previous = patchSchema.parse(req.body.previous);
        if (Object.entries(previous).some(([field, value]) => existing[field as keyof typeof existing] !== value))
          return res.status(409).json({ message: "Точка уже изменена" });
      }

      if (patch.type && !patch.name && existing.name === getPointType(existing.type).name) {
        patch.name = getPointType(patch.type).name;
      }
      const updated = await storage.updateAttractionPoint(id, patch);
      if (!updated) {
        return res.status(404).json({ message: "Attraction point not found" });
      }
      res.json(publicRecord(updated));
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid data", errors: error.issues });
      }
      console.error("Failed to update attraction point:", error);
      res.status(500).json({ message: "Failed to update attraction point" });
    }
  });

  // Delete attraction point
  app.delete("/api/attraction-points/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const userId = owner(req);

      // Ids are sequential, so a point may only be touched by its owner.
      // Answer 404 rather than 403 so ids can't be probed for existence.
      const point = Number.isNaN(id) ? undefined : await storage.getAttractionPoint(id);
      if (!point || !userId || point.userId !== userId) {
        return res.status(404).json({ message: "Attraction point not found" });
      }

      await storage.deleteAttractionPoint(id);
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ message: "Failed to delete attraction point" });
    }
  });

  // Reset everything for a user: remove all attraction points and zones
  app.post("/api/reset", async (req, res) => {
    try {
      const userId = owner(req);
      await storage.deleteZonesForUser(userId);
      await storage.deleteAttractionPointsForUser(userId);
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ message: "Failed to reset data" });
    }
  });

  // Get zones for a user
  app.get("/api/zones", async (req, res) => {
    try {
      const userId = owner(req);
      const zones = await storage.getZones(userId);
      res.json(zones.map(publicRecord));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch zones" });
    }
  });

  // Calculate optimal living zones.
  //
  // Preferred: real travel-time isochrones from 2GIS (public transport / car /
  // walking), intersected to find where all points are reachable in time.
  // Fallback: the approximate straight-line grid algorithm (also used when no
  // 2GIS key is configured or the service is unavailable).
  app.post("/api/zones/calculate", async (req, res) => {
    try {
      const userId = owner(req);

      const points = await routingPoints(req);
      const serviceDay = nextServiceDay();
      if ((req.body.journeyKey !== undefined && req.body.journeyKey !== journeyKey(points)) ||
          (req.body.serviceDay && req.body.serviceDay !== serviceDay))
        return res.status(409).json({ message: "Условия изменились. Обновите расчёт." });
      if (points.length === 0) {
        return res.status(400).json({ message: "No attraction points found" });
      }

      // Which places the provider couldn't answer for, so the response can
      // say why the result is approximate instead of just that it is.
      let failedTransports: string[] = [];

      // Try the real isochrone approach first.
      if (routingProvider.isAvailable()) {
        try {
          const result = await computeOptimalArea(points, serviceDay);
          if (result.ok) {
            // Name the districts inside the zone — the practical takeaway.
            const districts = result.optimalArea
              ? await findDistrictsInPolygon(result.optimalArea)
              : [];
            return res.json({
              mode: "isochrone",
              serviceDay,
              journeyKey: journeyKey(points),
              isochrones: result.isochrones,
              optimalArea: result.optimalArea,
              districts,
            });
          }
          failedTransports = Array.from(new Set(result.failures.map((f) => f.transport)));
          console.warn("Isochrone unavailable for", failedTransports);
        } catch (err) {
          if (err instanceof ProviderLimitError) {
            return res.set("Retry-After","60").status(429).json({ message: "Лимит расчётов исчерпан. Пример доступен." });
          }
          console.error("Isochrone calculation failed");
        }
      }

      if (!livePilot() && (publicMode || req.body.journeyKey !== undefined || routingProvider.isAvailable())) {
        return res.set("Retry-After","30").status(503).json({message:"Расчёт недоступен. Повторите позже."});
      }
      if (livePilot()) {
        return res.status(routingProvider.isAvailable() ? 502 : 503).json({
          message: "Изохроны 2ГИС недоступны", failedTransports,
        });
      }

      // Fallback: approximate circle-based zones (persisted so they survive reload).
      await storage.deleteZonesForUser(userId);
      const optimalAreas = calculateOptimalLivingAreas(points);
      const newZones = [];
      for (const area of optimalAreas) {
        const zone = await storage.createZone({
          userId,
          centerLatitude: area.lat,
          centerLongitude: area.lng,
          radiusMeters: area.radius,
          zoneType: area.type,
          pointId: null,
        });
        newZones.push(zone);
      }

      res.json({ mode: "circle", zones: newZones.map(publicRecord), failedTransports });
    } catch (error) {
      if(error instanceof CapacityError) return res.status(503).json({message:"Временно нет места для новых данных"});
      res.status(500).json({ message: "Failed to calculate zones" });
    }
  });

  // --- Feedback (anonymous, tied to the browser id) ---

  // Record a thumbs up/down on the current result.
  app.post("/api/feedback", feedbackLimiter, async (req, res) => {
    try {
      const parsed = feedbackRequest.safeParse({...req.body,userId:owner(req)});
      if (!parsed.success) return res.status(400).json({message:"Проверьте данные отзыва"});
      const {userId, rating} = parsed.data;
      const context = parsed.data.context ? JSON.stringify(parsed.data.context) : null;
      const saved = await storage.createFeedback({ userId, rating, context, comment: null });
      res.status(201).json({ id: saved.id });
    } catch (error) {
      if(error instanceof CapacityError) return res.status(503).json({message:"Временно нет места для новых данных"});
      console.error("Failed to save feedback");
      res.status(500).json({ message: "Failed to save feedback" });
    }
  });

  // Attach an optional written comment to an existing rating.
  app.patch("/api/feedback/:id", feedbackLimiter, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const comment = typeof req.body.comment === "string" ? req.body.comment.slice(0,2000) : "";
      if (Number.isNaN(id) || !comment.trim()) {
        return res.status(400).json({ message: "Invalid comment" });
      }

      // Feedback ids are sequential, so without this anyone could attach a
      // comment to somebody else's rating. 404 rather than 403, so ids can't
      // be probed for existence.
      const userId = owner(req);
      const existing = await storage.getFeedback(id);
      if (!existing || !userId || existing.userId !== userId) {
        return res.status(404).json({ message: "Feedback not found" });
      }

      const updated = await storage.addFeedbackComment(id, comment);
      if (!updated) return res.status(404).json({ message: "Feedback not found" });
      res.status(204).send();
    } catch (error) {
      console.error("Failed to save comment");
      res.status(500).json({ message: "Failed to save comment" });
    }
  });

  // Read collected feedback. Only available when ADMIN_TOKEN is configured.
  app.get("/api/feedback", adminHeaders, authorize(), async (req, res) => {
    try {
      const limit = Math.max(1,Math.min(parseInt(req.query.limit as string) || 100, 500));
      const entries = await storage.listFeedback(limit);

      // Readable page in the browser; raw JSON on request.
      if (req.query.format === "json") {
        return res.json(entries.map(({userId,...rest})=>rest));
      }
      res.type("html").send(renderFeedbackPage(entries));
    } catch (error) {
      console.error("Failed to load feedback:", error);
      res.status(500).json({ message: "Failed to load feedback" });
    }
  });

  // Why are the zones approximate? Asks the routing provider live and reports
  // what it said. Behind ADMIN_TOKEN: it makes real upstream calls, and the
  // answers say more about our configuration than we want public.
  app.get("/api/diag", adminHeaders, authorize(false), async (req, res) => {
    try {
      // Moscow centre by default: a city we know is covered, so a failure
      // there points at the key rather than at coverage.
      const lat = Number.parseFloat(String(req.query.lat ?? "55.7558"));
      const lng = Number.parseFloat(String(req.query.lng ?? "37.6176"));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return res.status(400).json({ message: "Invalid coordinates" });
      }

      const checks = routingProvider.selfTest
        ? await routingProvider.selfTest({ lat, lng })
        : [
            {
              label: "Самопроверка",
              ok: false,
              detail: `Поставщик "${routingProvider.name}" её не поддерживает`,
            },
          ];

      if (req.query.format === "json") {
        return res.json({ provider: routingProvider.name, point: { lat, lng }, checks });
      }
      res.type("html").send(renderDiagPage(routingProvider.name, { lat, lng }, checks));
    } catch (error) {
      console.error("Diagnostics failed:", error);
      res.status(500).json({ message: "Diagnostics failed" });
    }
  });

  // Check a specific candidate address: real travel time to each place.
  app.post("/api/check-address", async (req, res) => {
    try {
      const { lat, lng } = req.body;
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) {
        return res.status(400).json({ message: "Invalid coordinates" });
      }

      const points = await routingPoints(req);
      const serviceDay = nextServiceDay();
      if ((req.body.journeyKey !== undefined && req.body.journeyKey !== journeyKey(points)) ||
          (req.body.serviceDay && req.body.serviceDay !== serviceDay))
        return res.status(409).json({ message: "Условия изменились. Обновите расчёт." });
      if (!points.length) return res.status(400).json({ message: "Добавьте место" });
      if (livePilot() && !routingProvider.isAvailable()) {
        return res.status(503).json({ message: "Маршруты 2ГИС недоступны" });
      }
      // Resolve retries against the entire validated scenario, never a partial journey key.
      let requested: Array<(typeof points)[number]> = points;
      if (req.body.retryPointIds !== undefined) {
        const ids = z.array(z.number().int()).min(1).max(20).safeParse(req.body.retryPointIds);
        if (!ids.success || !req.body.journeyKey || !req.body.serviceDay) {
          return res.status(400).json({ message: "Проверьте параметры повторного запроса" });
        }
        requested = points.filter(p => ids.data.includes(p.id));
        if (requested.length !== ids.data.length) {
          return res.status(400).json({ message: "Проверьте список точек" });
        }
      }
      const results = await Promise.all(
        requested.map(async (point) => {
          const departure = departureTime(serviceDay, point.arrivalHour, point.travelTimeMinutes * 60);
          let limited = false;
          const minutes = await travelTimeMinutes(
            { lat, lng },
            { lat: point.latitude, lng: point.longitude },
            point.transport,
            departure,
          ).catch(error => {
            if (!(error instanceof ProviderLimitError)) throw error;
            limited = true;
            return null;
          });
          return {
            pointId: point.id,
            limited: limited || undefined,
            type: point.type,
            transport: point.transport,
            departure,
            limitMinutes: point.travelTimeMinutes,
            minutes,
            withinLimit: minutes !== null ? minutes <= point.travelTimeMinutes : null,
          };
        }),
      );

      res.json({ results, serviceDay, journeyKey: journeyKey(points) });
    } catch (error) {
      console.error("Address check failed:", error);
      res.status(500).json({ message: "Failed to check address" });
    }
  });

  // Forward geocoding: search an address string for coordinate candidates
  app.post("/api/geocode/search", async (req, res) => {
    try {
      const query = typeof req.body?.q === "string" ? req.body?.q.slice(0, 500) : "";
      if (!query.trim()) {
        return res.json([]);
      }
      const results = await searchAddress(query, 5, req.body?.submitted === true);
      res.json(results);
    } catch (error) {
      if(error instanceof ProviderLimitError) return res.set("Retry-After","60").status(429).json({message:"Лимит поиска исчерпан"});
      console.error("Geocode search failed:", error);
      res.status(502).json({ message: "Geocoding service unavailable" });
    }
  });

  // Reverse geocoding: turn coordinates into a human-readable address
  app.post("/api/geocode/reverse", async (req, res) => {
    try {
      const lat = parseFloat(req.body?.lat as string);
      const lng = parseFloat(req.body?.lng as string);
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) {
        return res.status(400).json({ message: "Invalid coordinates" });
      }
      const result = await reverseGeocode(lat, lng);
      res.json(result);
    } catch (error) {
      if(error instanceof ProviderLimitError) return res.set("Retry-After","60").status(429).json({message:"Лимит поиска исчерпан"});
      console.error("Reverse geocode failed:", error);
      res.status(502).json({ message: "Geocoding service unavailable" });
    }
  });

  // Anything under /api that got this far doesn't exist. Without this the SPA
  // catch-all answers with the app's HTML, so a typo in an API path looks like
  // a success to whatever called it.
  app.use("/api", (_req, res) => {
    res.status(404).json({ message: "Not found" });
  });

  const httpServer = createServer(app);
  return httpServer;
}
