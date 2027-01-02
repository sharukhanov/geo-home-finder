// Database connection (PostgreSQL via node-postgres + Drizzle ORM).
//
// Railway (and most managed Postgres providers) expose a standard TCP
// connection string in DATABASE_URL, so we use the node-postgres driver
// rather than the Neon serverless driver.

import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@shared/schema";

const url = process.env.DATABASE_URL;
if (url && Array.from(new URL(url).searchParams.keys()).some(k=>/^ssl/i.test(k))) {
  throw Error("Set TLS options via PG_CA_PEM instead of URL parameters");
}
if (url && process.env.NODE_ENV === "production" && process.env.PGSSL === "disable")
  throw Error("Production requires PostgreSQL TLS");

export const pool = new Pool({
  connectionTimeoutMillis: 4000,
  statement_timeout: 12000,
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === "disable" ? false : { rejectUnauthorized:true, ca:process.env.PG_CA_PEM?.replace(/\\n/g,"\n") },
});

pool.on("error", () => console.error("Database connection interrupted"));

export const db = drizzle(pool, { schema });

// Create the tables if they don't exist yet. This keeps the app self-contained
// on first deploy without a separate migration step. The DDL mirrors
// shared/schema.ts — keep them in sync (or switch to drizzle-kit migrations
// once the schema grows).
export async function ensureSchema(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS attraction_points (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      travel_time_minutes INTEGER NOT NULL,
      arrival_hour INTEGER NOT NULL DEFAULT 9,
      transport TEXT NOT NULL DEFAULT 'public_transport',
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    -- Add columns for databases created before these fields existed.
    ALTER TABLE attraction_points ADD COLUMN IF NOT EXISTS arrival_hour INTEGER NOT NULL DEFAULT 9;
    ALTER TABLE attraction_points ADD COLUMN IF NOT EXISTS transport TEXT NOT NULL DEFAULT 'public_transport';

    CREATE TABLE IF NOT EXISTS zones (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      center_latitude REAL NOT NULL,
      center_longitude REAL NOT NULL,
      radius_meters REAL NOT NULL,
      zone_type TEXT NOT NULL,
      point_id INTEGER REFERENCES attraction_points(id),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      rating TEXT NOT NULL,
      comment TEXT,
      context TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS events (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      source TEXT,
      props TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    -- The funnel counts distinct visitors per step, and filters by date.
    CREATE INDEX IF NOT EXISTS events_name_created_idx ON events (name, created_at);
  `);
}
