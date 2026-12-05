import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckStatus, DomainHealthReport } from "../../src/checks/types.js";
import type { DomainHealthService } from "../../src/server/domainHealthService.js";
import { createWatchStore, type WatchStore } from "../../src/watch/store.js";
import { createWebhookNotifier, runWatch } from "../../src/watch/watchService.js";

let store: WatchStore | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
});

/** A fake service whose DNS status for each domain the test controls. */
function fakeService(statuses: Record<string, CheckStatus>): DomainHealthService {
  return {
    async checkDomain(domain): Promise<DomainHealthReport> {
      const status = statuses[domain] ?? "ok";
      return {
        domain,
        checkedAt: new Date().toISOString(),
        checks: [
          {
            checkId: "dns",
            checkName: "DNS",
            status,
            summary: `dns ${status}`,
            details: {},
            checkedAt: "",
          },
        ],
      };
    },
  };
}

describe("runWatch", () => {
  it("saves a baseline on the first run and notifies nobody", async () => {
    store = createWatchStore(":memory:");
    const db = store;
    db.addDomain("a.com");
    const notify = vi.fn();
    const [result] = await runWatch(db, fakeService({ "a.com": "critical" }), {
      notify,
    });
    expect(result).toEqual({ domain: "a.com", baseline: true, changes: [] });
    expect(notify).not.toHaveBeenCalled();
    expect(db.history("a.com")).toHaveLength(1);
  });

  it("notifies only about alerts on later runs", async () => {
    store = createWatchStore(":memory:");
    const db = store;
    db.addDomain("a.com");
    db.addDomain("b.com");
    const statuses: Record<string, CheckStatus> = { "a.com": "ok", "b.com": "critical" };
    await runWatch(db, fakeService(statuses));

    statuses["a.com"] = "critical"; // worse -> alert
    statuses["b.com"] = "ok"; // better -> info only
    const notify = vi.fn().mockResolvedValue(undefined);
    const results = await runWatch(db, fakeService(statuses), { notify });

    expect(results.map((r) => r.changes.map((c) => c.level))).toEqual([
      ["alert"],
      ["info"],
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toBe("a.com");
  });

  it("keeps checking other domains when the webhook fails", async () => {
    store = createWatchStore(":memory:");
    const db = store;
    db.addDomain("a.com");
    db.addDomain("b.com");
    const statuses: Record<string, CheckStatus> = { "a.com": "ok", "b.com": "ok" };
    await runWatch(db, fakeService(statuses));
    statuses["a.com"] = "critical";
    statuses["b.com"] = "critical";

    const log = vi.fn();
    const notify = vi.fn().mockRejectedValue(new Error("webhook down"));
    const results = await runWatch(db, fakeService(statuses), { notify, log });

    expect(results).toHaveLength(2);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith("Could not send alert for a.com: webhook down");
    expect(db.history("b.com")).toHaveLength(2);
  });
});

describe("webhook notifier", () => {
  it("posts Slack-style text listing every alert", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    await createWebhookNotifier("https://hooks.example/abc", fetchImpl)("a.com", [
      { checkId: "dns", level: "alert", message: "DNS: ok -> critical" },
    ]);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://hooks.example/abc");
    expect(JSON.parse(init.body)).toEqual({
      text: "domain-health-check: 1 change(s) on a.com\n- DNS: ok -> critical",
    });
  });

  it("throws when the webhook answers with an error", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 500 }));
    await expect(
      createWebhookNotifier("https://hooks.example/abc", fetchImpl)("a.com", []),
    ).rejects.toThrow("HTTP 500");
  });
});
