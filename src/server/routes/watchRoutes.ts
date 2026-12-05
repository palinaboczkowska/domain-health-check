import { Router, type Request, type Response } from "express";
import { ZodError } from "zod";
import { parseDomain } from "../../validation/domainSchema.js";
import type { WatchStore } from "../../watch/store.js";
import type { DomainWatchResult } from "../../watch/watchService.js";

export interface WatchRoutesDeps {
  store: WatchStore;
  /** Runs the whole watch list; the caller guards against overlapping runs. */
  runNow: () => Promise<DomainWatchResult[] | null>;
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

export function createWatchRoutes({ store, runNow }: WatchRoutesDeps): Router {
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

  router.post("/run", async (_req, res) => {
    const results = await runNow();
    if (results === null) {
      res.status(409).json({ error: "A watch run is already in progress" });
      return;
    }
    res.json({ results });
  });

  return router;
}
