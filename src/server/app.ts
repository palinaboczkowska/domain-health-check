import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express } from "express";
import type { DomainHealthService } from "./domainHealthService.js";
import { createCheckRoute } from "./routes/checkRoute.js";
import { createWatchRoutes, type WatchRoutesDeps } from "./routes/watchRoutes.js";
import { createJobRoutes } from "./routes/jobRoutes.js";
import type { JobRunner } from "./jobs.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(currentDir, "..", "..", "public");

export function createApp(
  service: DomainHealthService,
  watch?: WatchRoutesDeps,
  jobs?: JobRunner,
): Express {
  const app = express();
  app.use(express.json());
  app.use(express.static(publicDir));
  app.post("/api/check", createCheckRoute(service));
  if (jobs) app.use("/api/jobs", createJobRoutes(jobs));
  if (watch) app.use("/api/watch", createWatchRoutes(watch));
  return app;
}
