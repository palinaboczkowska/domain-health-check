import { Router, type Request, type Response } from "express";
import { ZodError } from "zod";
import { parseDomain } from "../../validation/domainSchema.js";
import type { WatchStore } from "../../watch/store.js";
import type { WatchRunner } from "../../watch/watchRunner.js";

export interface WatchRoutesDeps {
  store: WatchStore;
  runner: WatchRunner;
}

function domainOr400(input: unknown, res: Response): string | null {
  try {
    return parseDomain(input);
  } catch (error) {
    const message = error instanceof ZodError ? error.issues[0]?.message : undefined;
    res.status(400).json({ error: message ?? "Invalid domain" });
    return null;
  }
}

export function createWatchRoutes({ store, runner }: WatchRoutesDeps): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    const domains = store.listDomains().map((d) => {
      const [last] = store.history(d.domain, 1);
      return {
        ...d,
        lastCheckedAt: last?.checkedAt ?? null,
        lastChanges: last?.changes ?? [],
        statuses:
          last?.report.checks.map((c) => ({
            checkId: c.checkId,
            checkName: c.checkName,
            status: c.status,
            summary: c.summary,
          })) ?? [],
      };
    });
    res.json({ domains });
  });

  router.post("/", (req: Request, res: Response) => {
    const domain = domainOr400(
      (req.body as { domain?: unknown } | undefined)?.domain,
      res,
    );
    if (!domain) return;
    const added = store.addDomain(domain);
    res.status(added ? 201 : 200).json({ domain, added });
  });

  router.delete("/:domain", (req, res) => {
    const domain = domainOr400(req.params.domain, res);
    if (!domain) return;
    res.status(store.removeDomain(domain) ? 204 : 404).end();
  });

  router.get("/:domain/history", (req, res) => {
    const domain = domainOr400(req.params.domain, res);
    if (!domain) return;
    const runs = store.history(domain).map((run) => ({
      checkedAt: run.checkedAt,
      changes: run.changes,
      statuses: run.report.checks.map((c) => ({ checkId: c.checkId, status: c.status })),
    }));
    res.json({ domain, runs });
  });

  // A watch run can take minutes, so it starts in the background and the
  // page asks for its state. Declared before "/:domain" routes on purpose.
  router.post("/run", (_req, res) => {
    if (!runner.start()) {
      res
        .status(409)
        .json({ ...runner.state(), error: "A watch run is already in progress" });
      return;
    }
    res.status(202).json(runner.state());
  });

  router.get("/run", (_req, res) => {
    res.json(runner.state());
  });

  return router;
}
