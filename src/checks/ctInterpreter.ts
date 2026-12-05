import type { CtEntry } from "../ct/ctClient.js";
import type { CheckResult } from "./types.js";

export const RECENT_DAYS = 30;
const MAX_LISTED = 25;

export interface CtSummary {
  certificates: number;
  /** Which public log search answered. */
  source?: string;
  /** Names under the domain (wildcards kept as "*.x"), sorted. */
  subdomains: string[];
  /** Short issuer names, e.g. "Let's Encrypt", sorted. */
  issuers: string[];
  /** Certificates first valid within the last RECENT_DAYS days. */
  recentCertificates: number;
}

/** "C=US, O=Let's Encrypt, CN=R11" -> "Let's Encrypt". */
export function shortIssuer(issuerName: string): string {
  const org = /(?:^|,\s*)O=("([^"]*)"|[^,]*)/.exec(issuerName);
  if (org) return (org[2] ?? org[1] ?? "").trim();
  const cn = /(?:^|,\s*)CN=([^,]*)/.exec(issuerName);
  return (cn?.[1] ?? issuerName).trim();
}

function isUnder(name: string, domain: string): boolean {
  const bare = name.startsWith("*.") ? name.slice(2) : name;
  return bare === domain || bare.endsWith(`.${domain}`);
}

export function summarizeCertificates(
  entries: CtEntry[],
  domain: string,
  now: Date,
): CtSummary {
  const subdomains = new Set<string>();
  const issuers = new Set<string>();
  let recent = 0;
  const cutoff = now.getTime() - RECENT_DAYS * 24 * 60 * 60 * 1000;

  for (const entry of entries) {
    // crt.sh's substring search can return unrelated names; keep only ours.
    const ours = entry.names.filter((name) => isUnder(name, domain));
    if (ours.length === 0) continue;
    for (const name of ours) {
      if (name !== domain && name !== `www.${domain}`) subdomains.add(name);
    }
    issuers.add(shortIssuer(entry.issuerName));
    if (Date.parse(entry.notBefore) >= cutoff) recent += 1;
  }

  return {
    certificates: entries.length,
    subdomains: [...subdomains].sort(),
    issuers: [...issuers].filter(Boolean).sort(),
    recentCertificates: recent,
  };
}

/**
 * Informational on purpose: having subdomains or several CAs is normal.
 * What matters is change over time, which the watch diff reports
 * (a new subdomain, a CA never seen before for this domain).
 */
export function interpretCertificateTransparency(
  summary: CtSummary,
): Omit<CheckResult, "checkId" | "checkName" | "checkedAt"> {
  const listed = summary.subdomains.slice(0, MAX_LISTED);
  const more = summary.subdomains.length - listed.length;
  return {
    status: "ok",
    summary:
      summary.subdomains.length === 0
        ? `No public subdomains in certificate logs; ${summary.recentCertificates} certificate(s) issued in the last ${RECENT_DAYS} days`
        : `${summary.subdomains.length} public subdomain(s) in certificate logs; ${summary.recentCertificates} certificate(s) issued in the last ${RECENT_DAYS} days`,
    details: {
      certificates: summary.certificates,
      source: summary.source ?? null,
      subdomainCount: summary.subdomains.length,
      // The full list, for comparing runs; `subdomains` is shortened for display.
      allSubdomains: summary.subdomains.join(", ") || null,
      subdomains: listed.join(", ") + (more > 0 ? ` (+${more} more)` : "") || null,
      issuers: summary.issuers.join(", ") || null,
      recentCertificates: summary.recentCertificates,
    },
  };
}
