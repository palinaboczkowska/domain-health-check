import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

// Loaded through Node's own require on purpose: node:sqlite only exists with
// the "node:" prefix, and Vite (used by the tests) strips that prefix and then
// looks for an npm package called "sqlite". A static import broke every test
// file that touched the store; this keeps the real module in both places.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: typeof DatabaseSyncType;
};
import type { DomainHealthReport } from "../checks/types.js";
import type { Change } from "./diff.js";

export interface WatchedDomain {
  domain: string;
  addedAt: string;
}

export interface RunRecord {
  id: number;
  domain: string;
  checkedAt: string;
  report: DomainHealthReport;
  changes: Change[];
}

export interface WatchStore {
  addDomain(domain: string, now?: Date): boolean;
  removeDomain(domain: string): boolean;
  listDomains(): WatchedDomain[];
  saveRun(report: DomainHealthReport, changes: Change[]): number;
  lastReport(domain: string): DomainHealthReport | null;
  history(domain: string, limit?: number): RunRecord[];
  close(): void;
}

/**
 * SQLite via Node's built-in node:sqlite: no native dependency to install.
 * Pass ":memory:" in tests. Reports are stored whole as JSON, so a new check
 * added later needs no schema change.
 */
export function createWatchStore(file: string): WatchStore {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS watched_domains (
      domain   TEXT PRIMARY KEY,
      added_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      domain       TEXT NOT NULL,
      checked_at   TEXT NOT NULL,
      report_json  TEXT NOT NULL,
      changes_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runs_by_domain ON runs (domain, id DESC);
  `);

  const insertDomain = db.prepare(
    "INSERT OR IGNORE INTO watched_domains (domain, added_at) VALUES (?, ?)",
  );
  const deleteDomain = db.prepare("DELETE FROM watched_domains WHERE domain = ?");
  const selectDomains = db.prepare(
    "SELECT domain, added_at AS addedAt FROM watched_domains ORDER BY domain",
  );
  const insertRun = db.prepare(
    "INSERT INTO runs (domain, checked_at, report_json, changes_json) VALUES (?, ?, ?, ?)",
  );
  const selectLast = db.prepare(
    "SELECT report_json FROM runs WHERE domain = ? ORDER BY id DESC LIMIT 1",
  );
  const selectHistory = db.prepare(
    "SELECT id, domain, checked_at, report_json, changes_json FROM runs WHERE domain = ? ORDER BY id DESC LIMIT ?",
  );

  return {
    addDomain(domain, now = new Date()) {
      return Number(insertDomain.run(domain, now.toISOString()).changes) > 0;
    },
    removeDomain(domain) {
      return Number(deleteDomain.run(domain).changes) > 0;
    },
    listDomains() {
      return selectDomains.all() as unknown as WatchedDomain[];
    },
    saveRun(report, changes) {
      const result = insertRun.run(
        report.domain,
        report.checkedAt,
        JSON.stringify(report),
        JSON.stringify(changes),
      );
      return Number(result.lastInsertRowid);
    },
    lastReport(domain) {
      const row = selectLast.get(domain) as { report_json: string } | undefined;
      return row ? (JSON.parse(row.report_json) as DomainHealthReport) : null;
    },
    history(domain, limit = 30) {
      const rows = selectHistory.all(domain, limit) as {
        id: number;
        domain: string;
        checked_at: string;
        report_json: string;
        changes_json: string;
      }[];
      return rows.map((row) => ({
        id: row.id,
        domain: row.domain,
        checkedAt: row.checked_at,
        report: JSON.parse(row.report_json) as DomainHealthReport,
        changes: JSON.parse(row.changes_json) as Change[],
      }));
    },
    close() {
      db.close();
    },
  };
}
