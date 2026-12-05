import type { CheckResult, CheckStatus, DomainHealthReport } from "../checks/types.js";

export type ChangeLevel = "alert" | "info";

export interface Change {
  checkId: string;
  level: ChangeLevel;
  message: string;
}

/** More new subdomains than this are summarized in one line. */
const MAX_LISTED_NAMES = 5;

const SEVERITY: Partial<Record<CheckStatus, number>> = { ok: 0, warning: 1, critical: 2 };

/** DMARC policy strength, strongest last. */
const DMARC_STRENGTH: Record<string, number> = {
  missing: 0,
  invalid: 0,
  none: 1,
  quarantine: 2,
  reject: 3,
};

/** "a, b (+3 more)" -> ["a", "b"]. Details store lists as comma-separated text. */
export function splitList(value: unknown): string[] {
  if (typeof value !== "string" || value.trim() === "") return [];
  return value
    .replace(/\s*\(\+\d+ more\)$/, "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function added(before: unknown, after: unknown): string[] {
  const old = new Set(splitList(before));
  return splitList(after).filter((item) => !old.has(item));
}

/**
 * "unavailable" and "unknown" mean "we could not look", not "something
 * changed". Comparing against them would turn every crt.sh outage or DNS
 * hiccup into an alarm, so a check only counts when both runs have real data.
 */
function hasData(check: CheckResult | undefined): check is CheckResult {
  return check !== undefined && SEVERITY[check.status] !== undefined;
}

type Rule = (before: CheckResult, after: CheckResult) => Change[];

const SPECIFIC_RULES: Record<string, Rule> = {
  lookalikes: (before, after) => {
    // Names we could not check last time are not "new" now, only confirmed.
    const unknownBefore = new Set(splitList(before.details.couldNotCheck));
    const level = (domain: string): ChangeLevel =>
      unknownBefore.has(domain) ? "info" : "alert";
    const note = (domain: string): string =>
      unknownBefore.has(domain) ? " (could not be checked in the previous run)" : "";
    return [
      ...added(before.details.registered, after.details.registered).map((domain) => ({
        checkId: "lookalikes",
        level: level(domain),
        message: unknownBefore.has(domain)
          ? `Look-alike domain confirmed registered: ${domain}${note(domain)}`
          : `New look-alike domain registered: ${domain}`,
      })),
      ...added(before.details.canReceiveMail, after.details.canReceiveMail).map(
        (domain) => ({
          checkId: "lookalikes",
          level: level(domain),
          message: `Look-alike domain can now receive email: ${domain}${note(domain)}`,
        }),
      ),
      ...added(before.details.freshCertificates, after.details.freshCertificates).map(
        (domain) => {
          // Only news if last run read this look-alike's certificates and found
          // nothing fresh. Otherwise we simply did not know before (a live test
          // alerted on iana.io this way when the logs had not answered).
          const checkedBefore = splitList(before.details.certificatesChecked).includes(
            domain,
          );
          // A look-alike that did not exist last run has a genuinely new certificate too.
          const newlyRegistered =
            !splitList(before.details.registered).includes(domain) &&
            !unknownBefore.has(domain);
          const knownBefore = checkedBefore || newlyRegistered;
          return {
            checkId: "lookalikes",
            level: knownBefore ? ("alert" as const) : ("info" as const),
            message: knownBefore
              ? `Look-alike domain got a new certificate (site may be going live): ${domain}`
              : `Look-alike domain has a recent certificate (not known in the previous run): ${domain}`,
          };
        },
      ),
    ];
  },

  emailSpoofing: (before, after) => {
    const from = String(before.details.dmarcPolicy ?? "missing");
    const to = String(after.details.dmarcPolicy ?? "missing");
    const diff = (DMARC_STRENGTH[to] ?? 0) - (DMARC_STRENGTH[from] ?? 0);
    if (diff < 0) {
      return [
        {
          checkId: "emailSpoofing",
          level: "alert",
          message: `DMARC weakened from ${from} to ${to}`,
        },
      ];
    }
    if (diff > 0) {
      return [
        {
          checkId: "emailSpoofing",
          level: "info",
          message: `DMARC strengthened from ${from} to ${to}`,
        },
      ];
    }
    return [];
  },

  securityHeaders: (before, after) => [
    ...added(before.details.missing, after.details.missing).map((header) => ({
      checkId: "securityHeaders",
      level: "alert" as const,
      message: `Security header no longer sent: ${header}`,
    })),
    ...added(before.details.versionLeaks, after.details.versionLeaks).map((leak) => ({
      checkId: "securityHeaders",
      level: "alert" as const,
      message: `Server now exposes a software version: ${leak}`,
    })),
  ],

  certTransparency: (before, after) => {
    // Cert Spotter and crt.sh cover different amounts of the logs (a live
    // test went from 147 to 421 subdomains just by switching source), so
    // results are only compared when the same source answered both times.
    if (before.details.source !== after.details.source) {
      return [
        {
          checkId: "certTransparency",
          level: "info",
          message: `Certificate logs answered from a different source (${String(before.details.source)} -> ${String(after.details.source)}), not compared this time`,
        },
      ];
    }
    const changes: Change[] = added(before.details.issuers, after.details.issuers).map(
      (issuer) => ({
        checkId: "certTransparency",
        level: "alert" as const,
        message: `Certificate issued by a CA not seen before for this domain: ${issuer}`,
      }),
    );
    const newNames = added(
      before.details.allSubdomains ?? before.details.subdomains,
      after.details.allSubdomains ?? after.details.subdomains,
    );
    if (newNames.length > MAX_LISTED_NAMES) {
      changes.push({
        checkId: "certTransparency",
        level: "info",
        message: `${newNames.length} new subdomains in certificate logs, e.g. ${newNames.slice(0, MAX_LISTED_NAMES).join(", ")}`,
      });
    } else {
      for (const name of newNames) {
        changes.push({
          checkId: "certTransparency",
          level: "info",
          message: `New certificate for subdomain: ${name}`,
        });
      }
    }
    return changes;
  },
};

function statusChange(before: CheckResult, after: CheckResult): Change[] {
  const from = SEVERITY[before.status]!;
  const to = SEVERITY[after.status]!;
  if (to > from) {
    return [
      {
        checkId: after.checkId,
        level: "alert",
        message: `${after.checkName}: ${before.status} -> ${after.status}. ${after.summary}`,
      },
    ];
  }
  if (to < from) {
    return [
      {
        checkId: after.checkId,
        level: "info",
        message: `${after.checkName} improved: ${before.status} -> ${after.status}. ${after.summary}`,
      },
    ];
  }
  return [];
}

/**
 * What changed between two runs for the same domain. The first run (no
 * previous report) is a baseline and produces no changes: everything would
 * otherwise be "new", and a monitor that cries wolf on day one is ignored.
 */
export function compareReports(
  previous: DomainHealthReport | null,
  current: DomainHealthReport,
): Change[] {
  if (previous === null) return [];
  const changes: Change[] = [];
  const beforeById = new Map(previous.checks.map((check) => [check.checkId, check]));

  for (const after of current.checks) {
    const before = beforeById.get(after.checkId);
    if (!hasData(before) || !hasData(after)) continue;

    const specific = SPECIFIC_RULES[after.checkId]?.(before, after) ?? [];
    // A specific message says more than "ok -> warning"; only fall back to
    // the plain status change when no specific rule explained it.
    changes.push(...(specific.length > 0 ? specific : statusChange(before, after)));
  }

  // Alerts first, then in check order.
  return changes.sort((x, y) => (x.level === y.level ? 0 : x.level === "alert" ? -1 : 1));
}
