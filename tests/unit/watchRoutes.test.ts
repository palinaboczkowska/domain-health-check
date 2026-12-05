import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createApp } from "../../src/server/app.js";
import { createDomainHealthService } from "../../src/server/domainHealthService.js";
import { createWatchStore, type WatchStore } from "../../src/watch/store.js";
import { createWatchRunner, type WatchRunner } from "../../src/watch/watchRunner.js";
import type { DomainHealthService } from "../../src/server/domainHealthService.js";

let server: Server | undefined;
let store: WatchStore;
let runner: WatchRunner;

afterEach(() => {
  server?.close();
  store.close();
});

/** A service whose checks finish only when the test says so. */
function controllableService(): DomainHealthService & { release: () => void } {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  return {
    release: () => release(),
    async checkDomain(domain) {
      await gate;
      return { domain, checkedAt: new Date().toISOString(), checks: [] };
    },
  };
}

async function start(
  service: DomainHealthService = createDomainHealthService([]),
): Promise<string> {
  store = createWatchStore(":memory:");
  runner = createWatchRunner(store, service);
  const app = createApp(service, { store, runner });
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

describe("/api/watch", () => {
  it("adds a domain (normalizing a pasted URL) and lists it", async () => {
    const base = await start();
    const added = await post(`${base}/api/watch`, { domain: "https://Example.COM/path" });
    expect(added.status).toBe(201);
    expect(await added.json()).toEqual({ domain: "example.com", added: true });

    const again = await post(`${base}/api/watch`, { domain: "example.com" });
    expect(again.status).toBe(200);

    const list = (await (await fetch(`${base}/api/watch`)).json()) as {
      domains: { domain: string; lastCheckedAt: null }[];
    };
    expect(list.domains.map((d) => d.domain)).toEqual(["example.com"]);
    expect(list.domains[0]!.lastCheckedAt).toBeNull();
  });

  it("rejects an invalid domain with 400", async () => {
    const base = await start();
    const response = await post(`${base}/api/watch`, { domain: "not a domain" });
    expect(response.status).toBe(400);
  });

  it("removes a domain, and answers 404 for one that is not watched", async () => {
    const base = await start();
    await post(`${base}/api/watch`, { domain: "example.com" });
    expect(
      (await fetch(`${base}/api/watch/example.com`, { method: "DELETE" })).status,
    ).toBe(204);
    expect(
      (await fetch(`${base}/api/watch/example.com`, { method: "DELETE" })).status,
    ).toBe(404);
  });

  it("returns history newest first", async () => {
    const base = await start();
    store.saveRun(
      { domain: "example.com", checkedAt: "2026-12-01T00:00:00Z", checks: [] },
      [],
    );
    store.saveRun(
      { domain: "example.com", checkedAt: "2026-12-02T00:00:00Z", checks: [] },
      [{ checkId: "dns", level: "alert", message: "m" }],
    );
    const body = (await (
      await fetch(`${base}/api/watch/example.com/history`)
    ).json()) as { runs: { checkedAt: string }[] };
    expect(body.runs.map((r) => r.checkedAt)).toEqual([
      "2026-12-02T00:00:00Z",
      "2026-12-01T00:00:00Z",
    ]);
  });

  it("starts a run in the background, refuses an overlapping one, and reports when it is done", async () => {
    const service = controllableService();
    const base = await start(service);
    await post(`${base}/api/watch`, { domain: "example.com" });

    const first = await post(`${base}/api/watch/run`, {});
    expect(first.status).toBe(202);
    expect(((await first.json()) as { running: boolean }).running).toBe(true);

    const second = await post(`${base}/api/watch/run`, {});
    expect(second.status).toBe(409);

    service.release();
    await runner.idle();
    const state = (await (await fetch(`${base}/api/watch/run`)).json()) as {
      running: boolean;
      results: { domain: string; baseline: boolean }[];
    };
    expect(state.running).toBe(false);
    expect(state.results).toEqual([
      { domain: "example.com", baseline: true, changes: [] },
    ]);
  });
});

describe("/api/watch list details", () => {
  it("includes each check's name and summary so the page can say why a domain warns", async () => {
    const base = await start();
    await post(`${base}/api/watch`, { domain: "example.com" });
    store.saveRun(
      {
        domain: "example.com",
        checkedAt: "2026-12-05T00:00:00Z",
        checks: [
          {
            checkId: "registration",
            checkName: "Domain Registration",
            status: "warning",
            summary: "Expires in 20 day(s)",
            details: {},
            checkedAt: "",
          },
        ],
      },
      [],
    );
    const body = (await (await fetch(`${base}/api/watch`)).json()) as {
      domains: { statuses: unknown[] }[];
    };
    expect(body.domains[0]!.statuses).toEqual([
      {
        checkId: "registration",
        checkName: "Domain Registration",
        status: "warning",
        summary: "Expires in 20 day(s)",
      },
    ]);
  });
});
