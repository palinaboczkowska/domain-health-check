import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createApp } from "../../src/server/app.js";
import { createDomainHealthService } from "../../src/server/domainHealthService.js";
import { createWatchStore, type WatchStore } from "../../src/watch/store.js";
import type { DomainWatchResult } from "../../src/watch/watchService.js";

let server: Server | undefined;
let store: WatchStore;

afterEach(() => {
  server?.close();
  store.close();
});

async function start(
  runNow: () => Promise<DomainWatchResult[] | null> = async () => [],
): Promise<string> {
  store = createWatchStore(":memory:");
  const app = createApp(createDomainHealthService([]), { store, runNow });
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

  it("answers 409 instead of starting a second overlapping run", async () => {
    const base = await start(async () => null);
    expect((await post(`${base}/api/watch/run`, {})).status).toBe(409);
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
