import type { CheckResult } from "./types.js";

/** Characters that look alike in many fonts, the classic phishing swaps. */
const HOMOGLYPHS: Record<string, string[]> = {
  o: ["0"],
  "0": ["o"],
  l: ["1", "i"],
  i: ["1", "l"],
  "1": ["l"],
  e: ["3"],
  a: ["4"],
  s: ["5"],
  g: ["q"],
};

const MULTI_CHAR_SWAPS: [string, string][] = [
  ["m", "rn"],
  ["rn", "m"],
  ["w", "vv"],
  ["vv", "w"],
  ["d", "cl"],
];

const ALTERNATIVE_TLDS = ["com", "se", "nu", "net", "org", "eu", "io", "co"];

export const MAX_CANDIDATES = 80;

/**
 * Generates typo and look-alike variants of a registrable domain like
 * "defentry.se": swapped look-alike characters, a missing or doubled letter,
 * two neighbouring letters swapped, an inserted hyphen, and the same name
 * under other common TLDs. Deterministic, so it is testable without a network.
 */
export function generateLookalikes(domain: string): string[] {
  const dot = domain.indexOf(".");
  if (dot <= 0) return [];
  const name = domain.slice(0, dot);
  const tld = domain.slice(dot + 1);
  const names = new Set<string>();

  for (let i = 0; i < name.length; i += 1) {
    // Look-alike single characters.
    for (const swap of HOMOGLYPHS[name[i]!] ?? []) {
      names.add(name.slice(0, i) + swap + name.slice(i + 1));
    }
    // Missing letter.
    if (name.length > 3) names.add(name.slice(0, i) + name.slice(i + 1));
    // Doubled letter.
    names.add(name.slice(0, i + 1) + name[i] + name.slice(i + 1));
    // Two neighbouring letters swapped.
    if (i < name.length - 1 && name[i] !== name[i + 1]) {
      names.add(name.slice(0, i) + name[i + 1] + name[i] + name.slice(i + 2));
    }
    // Hyphen inserted.
    if (i > 0) names.add(`${name.slice(0, i)}-${name.slice(i)}`);
  }
  for (const [from, to] of MULTI_CHAR_SWAPS) {
    let index = name.indexOf(from);
    while (index !== -1) {
      names.add(name.slice(0, index) + to + name.slice(index + from.length));
      index = name.indexOf(from, index + 1);
    }
  }
  names.delete(name);

  const candidates = new Set<string>();
  // Same name, other TLDs first: the most common way to impersonate a brand.
  for (const other of ALTERNATIVE_TLDS) {
    if (other !== tld) candidates.add(`${name}.${other}`);
  }
  for (const variant of names) {
    if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(variant))
      candidates.add(`${variant}.${tld}`);
  }
  return [...candidates].slice(0, MAX_CANDIDATES);
}

export interface RegisteredLookalike {
  domain: string;
  hasWebsite: boolean;
  receivesMail: boolean;
  /**
   * A certificate first valid in the last 30 days, from the public
   * certificate logs: often the sign of a site about to go live.
   * null = not looked up (crt.sh did not answer, or outside the lookup budget).
   */
  freshCertificate?: boolean | null;
}

export interface RawLookalikeInfo {
  checked: number;
  registered: RegisteredLookalike[];
  /**
   * Variants whose DNS lookup failed (timeout, server error) even after a
   * retry. Unknown, NOT "not registered": treating them as free is what made
   * the watch report long-registered domains as "newly registered".
   */
  uncertain?: string[];
}

/**
 * A registered look-alike is not proof of an attack: brands often register
 * their own typos defensively, and many are parked. So the tool only warns,
 * and the strongest signal is a look-alike that can receive email, which is
 * what phishing and invoice fraud need.
 */
export function interpretLookalikes(
  raw: RawLookalikeInfo,
): Omit<CheckResult, "checkId" | "checkName" | "checkedAt"> {
  const withMail = raw.registered.filter((d) => d.receivesMail);
  const withFreshCert = raw.registered.filter((d) => d.freshCertificate === true);
  const details = {
    variantsChecked: raw.checked,
    registeredCount: raw.registered.length,
    registered: raw.registered.map((d) => d.domain).join(", ") || null,
    canReceiveMail: withMail.map((d) => d.domain).join(", ") || null,
    freshCertificates: withFreshCert.map((d) => d.domain).join(", ") || null,
    // Look-alikes whose certificate logs were actually read this run (fresh or not).
    // Only these can later be said to have "got a new certificate".
    certificatesChecked:
      raw.registered
        .filter((d) => d.freshCertificate === true || d.freshCertificate === false)
        .map((d) => d.domain)
        .join(", ") || null,
    couldNotCheck: raw.uncertain?.join(", ") || null,
  };
  const uncertainNote =
    raw.uncertain && raw.uncertain.length > 0
      ? ` (${raw.uncertain.length} could not be checked)`
      : "";

  if (raw.registered.length === 0) {
    return {
      status: "ok",
      summary: `None of ${raw.checked} look-alike domains are registered${uncertainNote}`,
      details,
    };
  }

  if (withMail.length === 0 && withFreshCert.length === 0) {
    return {
      status: "ok",
      summary: `${raw.registered.length} of ${raw.checked} look-alike domains are registered, none can receive email${uncertainNote}`,
      details,
    };
  }

  const signals: string[] = [];
  if (withMail.length > 0) signals.push(`${withMail.length} can receive email`);
  if (withFreshCert.length > 0)
    signals.push(`${withFreshCert.length} got a new certificate in the last 30 days`);
  return {
    status: "warning",
    summary: `${raw.registered.length} look-alike domains are registered, ${signals.join(" and ")}. Check who owns them${uncertainNote}`,
    details,
  };
}
