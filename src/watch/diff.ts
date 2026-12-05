import type {
  CertificateLogDetails,
  EmailSpoofingDetails,
  LookalikeDetails,
  SecurityHeadersDetails,
} from "../checks/details.js";
import type {
  CheckResult,
  CheckStatus,
  DetailValue,
  DomainHealthReport,
} from "../checks/types.js";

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

/**
 * Reads a list from stored details. New runs store real arrays. Runs saved
 * before lists were typed stored "a, b (+3 more)" text, and history must keep
 * working for them, so text is still understood here and nowhere else.
 */
export function listOf(value: DetailValue | undefined): string[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || value.trim() === "") return [];
  return value
    .replace(/\s*\(\+\d+ more\)$/, "")
    .split(/\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Kept for older callers and tests: text lists only. */
export const splitList = (value: unknown): string[] =>
  typeof value === "string" ? listOf(value) : [];

/** Typed view of a check's details (fields may be missing in old stored runs). */
function detailsOf<T>(check: CheckResult): { [K in keyof T]?: T[K] | string | null } {
  return check.details as { [K in keyof T]?: T[K] | string | null };
}

function added(
  before: DetailValue | undefined,
  after: DetailValue | undefined,
): string[] {
  const old = new Set(listOf(before));
  return listOf(after).filter((item) => !old.has(item));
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
  lookalikes: (beforeCheck, afterCheck) => {
    const before = detailsOf<LookalikeDetails>(beforeCheck);
    const after = detailsOf<LookalikeDetails>(afterCheck);
    // Names we could not check last time are not "new" now, only confirmed.
    const unknownBefore = new Set(listOf(before.couldNotCheck));
    const registeredBefore = listOf(before.registered);
    const checkedBefore = listOf(before.certificatesChecked);
    const level = (domain: string): ChangeLevel =>
      unknownBefore.has(domain) ? "info" : "alert";
    const note = (domain: string): string =>
      unknownBefore.has(domain) ? " (could not be checked in the previous run)" : "";
    return [
      ...added(before.registered, after.registered).map((domain) => ({
        checkId: "lookalikes",
        level: level(domain),
        message: unknownBefore.has(domain)
          ? `Look-alike domain confirmed registered: ${domain}${note(domain)}`
          : `New look-alike domain registered: ${domain}`,
      })),
      ...added(before.canReceiveMail, after.canReceiveMail).map((domain) => ({
        checkId: "lookalikes",
        level: level(domain),
        message: `Look-alike domain can now receive email: ${domain}${note(domain)}`,
      })),
      ...added(before.freshCertificates, after.freshCertificates).map((domain) => {
        // Only news if last run read this look-alike's certificates and found
        // nothing fresh, or the look-alike did not exist then. Otherwise we
        // simply did not know before (found live: iana.io).
        const newlyRegistered =
          !registeredBefore.includes(domain) && !unknownBefore.has(domain);
        const knownBefore = checkedBefore.includes(domain) || newlyRegistered;
        return {
          checkId: "lookalikes",
          level: knownBefore ? ("alert" as const) : ("info" as const),
          message: knownBefore
            ? `Look-alike domain got a new certificate (site may be going live): ${domain}`
            : `Look-alike domain has a recent certificate (not known in the previous run): ${domain}`,
        };
      }),
    ];
  },

  emailSpoofing: (beforeCheck, afterCheck) => {
    const from = String(
      detailsOf<EmailSpoofingDetails>(beforeCheck).dmarcPolicy ?? "missing",
    );
    const to = String(
      detailsOf<EmailSpoofingDetails>(afterCheck).dmarcPolicy ?? "missing",
    );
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

  securityHeaders: (beforeCheck, afterCheck) => {
    const before = detailsOf<SecurityHeadersDetails>(beforeCheck);
    const after = detailsOf<SecurityHeadersDetails>(afterCheck);
    return [
      ...added(before.missing, after.missing).map((header) => ({
        checkId: "securityHeaders",
        level: "alert" as const,
        message: `Security header no longer sent: ${header}`,
      })),
      ...added(before.versionLeaks, after.versionLeaks).map((leak) => ({
        checkId: "securityHeaders",
        level: "alert" as const,
        message: `Server now exposes a software version: ${leak}`,
      })),
    ];
  },

  certTransparency: (beforeCheck, afterCheck) => {
    const before = detailsOf<CertificateLogDetails & { allSubdomains: string }>(
      beforeCheck,
    );
    const after = detailsOf<CertificateLogDetails & { allSubdomains: string }>(
      afterCheck,
    );
    // Cert Spotter and crt.sh cover different amounts of the logs (a live
    // test went from 147 to 421 subdomains just by switching source), so
    // results are only compared when the same source answered both times.
    if (before.source !== after.source) {
      return [
        {
          checkId: "certTransparency",
          level: "info",
          message: `Certificate logs answered from a different source (${String(before.source)} -> ${String(after.source)}), not compared this time`,
        },
      ];
    }
    const changes: Change[] = added(before.issuers, after.issuers).map((issuer) => ({
      checkId: "certTransparency",
      level: "alert" as const,
      message: `Certificate issued by a CA not seen before for this domain: ${issuer}`,
    }));
    const newNames = added(
      // Old text runs kept the full list in allSubdomains (subdomains was shortened).
      before.allSubdomains ?? before.subdomains,
      after.allSubdomains ?? after.subdomains,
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
