import { randomUUID } from "node:crypto";
import type { CheckResult, DomainHealthReport } from "../checks/types.js";
import type { DomainHealthService } from "./domainHealthService.js";

export interface CheckJob {
  id: string;
  domain: string;
  status: "running" | "done";
  /** How many checks there are in total, so the page can show what is still missing. */
  total: number;
  /** Every check's id in a fixed order, so the page can give each one a stable place. */
  checkOrder: string[];
  /** Results so far, in the order they finished. */
  checks: CheckResult[];
  startedAt: string;
  finishedAt: string | null;
}

export interface JobRunnerOptions {
  /** The ids of the checks a job runs, in display order. */
  checkOrder: string[];
  /** Finished jobs are forgotten after this long. */
  ttlMs?: number;
  /** More running jobs than this are refused, to protect DNS and the free CT services. */
  maxRunning?: number;
  now?: () => number;
  newId?: () => string;
}

export interface JobRunner {
  /** Starts a check in the background; null when too many are already running. */
  start(domain: string): CheckJob | null;
  get(id: string): CheckJob | undefined;
}

/**
 * Runs domain checks in the background so an HTTP request never waits up to
 * 45 seconds for the slowest check. Jobs live in memory: they are short-lived
 * views of a running check, not history (history is the watch database).
 */
export function createJobRunner(
  service: DomainHealthService,
  options: JobRunnerOptions,
): JobRunner {
  const ttlMs = options.ttlMs ?? 10 * 60 * 1000;
  const maxRunning = options.maxRunning ?? 5;
  const now = options.now ?? Date.now;
  const newId = options.newId ?? randomUUID;
  const jobs = new Map<string, CheckJob>();

  function forgetExpired(): void {
    for (const [id, job] of jobs) {
      if (job.finishedAt && now() - Date.parse(job.finishedAt) > ttlMs) jobs.delete(id);
    }
  }

  return {
    start(domain) {
      forgetExpired();
      const running = [...jobs.values()].filter((job) => job.status === "running").length;
      if (running >= maxRunning) return null;

      const job: CheckJob = {
        id: newId(),
        domain,
        status: "running",
        total: options.checkOrder.length,
        checkOrder: options.checkOrder,
        checks: [],
        startedAt: new Date(now()).toISOString(),
        finishedAt: null,
      };
      jobs.set(job.id, job);

      void service
        .checkDomain(domain, { onResult: (result) => job.checks.push(result) })
        .then((report: DomainHealthReport) => {
          // The service's final list is authoritative (it also covers any
          // check that failed outside the progress callback).
          job.checks = report.checks;
        })
        .finally(() => {
          job.status = "done";
          job.finishedAt = new Date(now()).toISOString();
        });
      return job;
    },
    get(id) {
      forgetExpired();
      return jobs.get(id);
    },
  };
}
