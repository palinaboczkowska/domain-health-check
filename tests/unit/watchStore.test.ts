import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createWatchStore, type WatchStore } from "../../src/watch/store.js";
import type { DomainHealthReport } from "../../src/checks/types.js";

let store: WatchStore | undefined;
afterEach(() => store?.close());

function report(domain: string, checkedAt: string): DomainHealthReport {
  return {
    domain,
    checkedAt,
    checks: [
      {
        checkId: "dns",
        checkName: "DNS",
        status: "ok",
        summary: "",
        details: {},
        checkedAt,
      },
    ],
  };
}

describe("watch store", () => {
  it("adds, lists (sorted) and removes domains, ignoring duplicates", () => {
    store = createWatchStore(":memory:");
    expect(store.addDomain("b.com")).toBe(true);
    expect(store.addDomain("a.com")).toBe(true);
    expect(store.addDomain("a.com")).toBe(false);
    expect(store.listDomains().map((d) => d.domain)).toEqual(["a.com", "b.com"]);
    expect(store.removeDomain("a.com")).toBe(true);
    expect(store.removeDomain("a.com")).toBe(false);
    expect(store.listDomains().map((d) => d.domain)).toEqual(["b.com"]);
  });

  it("returns null before the first run", () => {
    store = createWatchStore(":memory:");
    expect(store.lastReport("a.com")).toBeNull();
  });

  it("returns the newest run as the last report, per domain", () => {
    store = createWatchStore(":memory:");
    store.saveRun(report("a.com", "2026-12-01T00:00:00Z"), []);
    store.saveRun(report("b.com", "2026-12-02T00:00:00Z"), []);
    store.saveRun(report("a.com", "2026-12-03T00:00:00Z"), [
      { checkId: "dns", level: "info", message: "x" },
    ]);
    expect(store.lastReport("a.com")!.checkedAt).toBe("2026-12-03T00:00:00Z");
    const history = store.history("a.com");
    expect(history.map((r) => r.checkedAt)).toEqual([
      "2026-12-03T00:00:00Z",
      "2026-12-01T00:00:00Z",
    ]);
    expect(history[0]!.changes).toEqual([
      { checkId: "dns", level: "info", message: "x" },
    ]);
    expect(store.history("a.com", 1)).toHaveLength(1);
  });

  it("keeps data in a file between restarts", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dhc-"));
    const file = path.join(dir, "nested", "watch.db");
    try {
      const first = createWatchStore(file);
      first.addDomain("a.com");
      first.saveRun(report("a.com", "2026-12-01T00:00:00Z"), []);
      first.close();
      store = createWatchStore(file);
      expect(store.listDomains().map((d) => d.domain)).toEqual(["a.com"]);
      expect(store.lastReport("a.com")).not.toBeNull();
    } finally {
      store?.close();
      store = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
