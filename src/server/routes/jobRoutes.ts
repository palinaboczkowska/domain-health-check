import { Router, type Request, type Response } from "express";
import { ZodError } from "zod";
import { parseDomain } from "../../validation/domainSchema.js";
import type { JobRunner } from "../jobs.js";

export function createJobRoutes(jobs: JobRunner): Router {
  const router = Router();

  router.post("/", (req: Request, res: Response) => {
    let domain: string;
    try {
      domain = parseDomain((req.body as { domain?: unknown } | undefined)?.domain);
    } catch (error) {
      const message = error instanceof ZodError ? error.issues[0]?.message : undefined;
      res.status(400).json({ error: message ?? "Invalid domain" });
      return;
    }
    const job = jobs.start(domain);
    if (!job) {
      res
        .status(429)
        .json({ error: "Too many checks are running. Try again in a moment." });
      return;
    }
    res
      .status(202)
      .location(`/api/jobs/${job.id}`)
      .json({ id: job.id, domain, total: job.total });
  });

  router.get("/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) {
      res
        .status(404)
        .json({ error: "No such job (finished jobs are kept for 10 minutes)" });
      return;
    }
    res.json(job);
  });

  return router;
}
