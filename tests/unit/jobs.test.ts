import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createApp } from "../../src/server/app.js";
import {
  createDomainHealthService,
  type DomainHealthService,
} from "../../src/server/domainHealthService.js";
import { createJobRunner } from "../../src/server/jobs.js";
import type { CheckResult, DomainChecker } from "../../src/checks/types.js";

/** A checker that finishes only when the test calls finish(). */
function gatedChecker(checkId: string) {
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve) => (finish = resolve));
  const checker: DomainChecker = {
    checkId,
    checkName: checkId,
    async run(): Promise<CheckResult> {
      await done;
      return {
        checkId,
        checkName: checkId,
        status: "ok",
        summary: "",
        details: {},
        checkedAt: "",
      };
    },
  };
  return { checker, finish: () => finish() };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("domainHealthService onResult", () => {
  it("reports each check as soon as it finishes", async () => {
    const a = gatedChecker("a");
    const b = gatedChecker("b");
    const seen: string[] = [];
    const service = createDomainHealthService([a.checker, b.checker]);
    const report = service.checkDomain("x.com", {
      onResult: (r) => seen.push(r.checkId),
    });
    b.finish();
    await tick();
    expect(seen).toEqual(["b"]);
    a.finish();
    await report;
    expect(seen).toEqual(["b", "a"]);
  });

  it("keeps the result even if the progress callback throws", async () => {
    const a = gatedChecker("a");
    a.finish();
    const report = await createDomainHealthService([a.checker]).checkDomain("x.com", {
      onResult: () => {
        throw new Error("broken listener");
      },
    });
    expect(report.checks.map((c) => c.checkId)).toEqual(["a"]);
  });
});

describe("job runner", () => {
  it("shows partial results while running and all of them when done", async () => {
    const a = gatedChecker("a");
    const b = gatedChecker("b");
    const jobs = createJobRunner(createDomainHealthService([a.checker, b.checker]), {
      checkOrder: ["a", "b"],
    });
    const job = jobs.start("x.com")!;
    expect(job).toMatchObject({
      domain: "x.com",
      status: "running",
      total: 2,
      checkOrder: ["a", "b"],
      checks: [],
    });

    a.finish();
    await tick();
    expect(jobs.get(job.id)!.checks.map((c) => c.checkId)).toEqual(["a"]);
    expect(jobs.get(job.id)!.status).toBe("running");

    b.finish();
    await tick();
    await tick();
    expect(jobs.get(job.id)!.status).toBe("done");
    expect(jobs.get(job.id)!.checks).toHaveLength(2);
    expect(jobs.get(job.id)!.finishedAt).not.toBeNull();
  });

  it("refuses new jobs when too many are running", () => {
    const gate = gatedChecker("a");
    const jobs = createJobRunner(createDomainHealthService([gate.checker]), {
      checkOrder: ["a"],
      maxRunning: 2,
    });
    expect(jobs.start("a.com")).not.toBeNull();
    expect(jobs.start("b.com")).not.toBeNull();
    expect(jobs.start("c.com")).toBeNull();
  });

  it("forgets finished jobs after the time limit", async () => {
    let clock = Date.parse("2026-12-05T12:00:00Z");
    const service: DomainHealthService = {
      async checkDomain(domain) {
        return { domain, checkedAt: "", checks: [] };
      },
    };
    const jobs = createJobRunner(service, { checkOrder: [],
      ttlMs: 60_000, now: () => clock });
    const job = jobs.start("x.com")!;
    await tick();
    expect(jobs.get(job.id)?.status).toBe("done");
    clock += 61_000;
    expect(jobs.get(job.id)).toBeUndefined();
  });
});

describe("/api/jobs", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  async function start(checkers: DomainChecker[], maxRunning = 5): Promise<string> {
    const service = createDomainHealthService(checkers);
    const app = createApp(
      service,
      undefined,
      createJobRunner(service, { checkOrder: checkers.map((c) => c.checkId),
        maxRunning }),
    );
    return new Promise((resolve) => {
      server = app.listen(0, () => {
        const address = server!.address();
        resolve(
          `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
        );
      });
    });
  }
  const post = (url: string, body: unknown) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("answers 202 at once, then serves the job until it is done", async () => {
    const a = gatedChecker("a");
    const base = await start([a.checker]);
    const created = await post(`${base}/api/jobs`, { domain: "https://Example.com/x" });
    expect(created.status).toBe(202);
    const { id, domain, total } = (await created.json()) as {
      id: string;
      domain: string;
      total: number;
    };
    expect({ domain, total }).toEqual({ domain: "example.com", total: 1 });
    expect(created.headers.get("location")).toBe(`/api/jobs/${id}`);

    const running = (await (await fetch(`${base}/api/jobs/${id}`)).json()) as {
      status: string;
    };
    expect(running.status).toBe("running");

    a.finish();
    await tick();
    const done = (await (await fetch(`${base}/api/jobs/${id}`)).json()) as {
      status: string;
      checks: unknown[];
    };
    expect(done.status).toBe("done");
    expect(done.checks).toHaveLength(1);
  });

  it("rejects an invalid domain with 400 and an unknown job with 404", async () => {
    const base = await start([]);
    expect((await post(`${base}/api/jobs`, { domain: "not a domain" })).status).toBe(400);
    expect((await fetch(`${base}/api/jobs/nope`)).status).toBe(404);
  });

  it("answers 429 when too many checks are running", async () => {
    const a = gatedChecker("a");
    const base = await start([a.checker], 1);
    expect((await post(`${base}/api/jobs`, { domain: "a.com" })).status).toBe(202);
    expect((await post(`${base}/api/jobs`, { domain: "b.com" })).status).toBe(429);
    a.finish();
  });
});
