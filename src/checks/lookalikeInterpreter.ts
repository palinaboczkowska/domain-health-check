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
  /** Its name servers, as DNS returns them. */
  nameServers?: string[];
  /** Host name of its first mail server. */
  mailHost?: string | null;
}

/** The checked domain's own servers, to compare look-alikes against. */
export interface OriginProviders {
  nameServers: string[];
  mailHost: string | null;
}

export interface RawLookalikeInfo {
  checked: number;
  origin?: OriginProviders;
  registered: RegisteredLookalike[];
  /**
   * Variants whose DNS lookup failed (timeout, server error) even after a
   * retry. Unknown, NOT "not registered": treating them as free is what made
   * the watch report long-registered domains as "newly registered".
   */
  uncertain?: string[];
}

/** Two-label public suffixes we meet in practice (ns1.example.co.uk). */
const TWO_LABEL_SUFFIXES = new Set(["co.uk", "com.au", "co.nz", "com.br", "co.in"]);

/** Readable names for the big providers; their key is the name without TLD or shard number. */
const PROVIDER_NAMES: Record<string, string> = {
  awsdns: "Amazon Route 53",
  cloudflare: "Cloudflare",
  google: "Google",
  googledomains: "Google",
  domaincontrol: "GoDaddy",
  secureserver: "GoDaddy",
  one: "one.com",
  outlook: "Microsoft",
  "azure-dns": "Microsoft Azure",
  nsone: "NS1",
};

/**
 * Who runs a server, from its host name, as a comparable key and a readable
 * name. Shards and TLDs are ignored, because AWS answers with
 * ns-309.awsdns-38.com, ns-724.awsdns-26.net and so on for the same zone:
 * "ns-309.awsdns-38.com" -> { key: "awsdns", name: "Amazon Route 53" }.
 */
export function providerOf(
  host: string | null | undefined,
): { key: string; name: string } | null {
  if (!host) return null;
  const labels = host.toLowerCase().replace(/\.$/, "").split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const lastTwo = labels.slice(-2).join(".");
  const take = TWO_LABEL_SUFFIXES.has(lastTwo) && labels.length >= 3 ? 3 : 2;
  const registrable = labels.slice(-take);
  const key = registrable[0]!.replace(/-?\d+$/, "");
  return { key, name: PROVIDER_NAMES[key] ?? registrable.join(".") };
}

function normalizedSet(hosts: string[] | undefined): string {
  return (hosts ?? [])
    .map((h) => h.toLowerCase().replace(/\.$/, ""))
    .sort()
    .join(" ");
}

export interface LookalikeVerdict {
  domain: string;
  /** Exactly the same name servers as the checked domain: very likely the same owner. */
  likelySameOwner: boolean;
  description: string;
}

/**
 * One plain sentence per look-alike: what it has, where it runs, and what
 * that says about the owner. Only identical name servers count as evidence
 * of the same owner: Cloudflare, for example, gives every account its own
 * pair of name servers. Merely using the same big provider (Cloudflare,
 * Google, AWS) says little, and the sentence says so instead of guessing.
 */
export function describeLookalike(
  lookalike: RegisteredLookalike,
  origin: OriginProviders | undefined,
): LookalikeVerdict {
  const dns = providerOf(lookalike.nameServers?.[0]);
  const mailProvider = lookalike.receivesMail ? providerOf(lookalike.mailHost) : null;
  const ownMailServer =
    mailProvider !== null &&
    lookalike.mailHost?.toLowerCase().replace(/\.$/, "").endsWith(lookalike.domain);

  const has: string[] = [
    lookalike.receivesMail
      ? `receives email${ownMailServer ? " (own mail server)" : mailProvider ? ` (${mailProvider.name})` : ""}`
      : "no email",
    lookalike.hasWebsite ? "website" : "no website",
  ];
  if (lookalike.freshCertificate) has.push("new certificate in the last 30 days");
  if (dns) has.push(`DNS at ${dns.name}`);

  let verdict = "";
  let likelySameOwner = false;
  if (origin) {
    const originDns = providerOf(origin.nameServers[0]);
    const originMail = providerOf(origin.mailHost);
    const sameServers =
      (lookalike.nameServers?.length ?? 0) > 0 &&
      normalizedSet(lookalike.nameServers) === normalizedSet(origin.nameServers);
    const sameDnsProvider =
      dns !== null && originDns !== null && dns.key === originDns.key;
    const sameMailProvider =
      mailProvider !== null && originMail !== null && mailProvider.key === originMail.key;

    if (sameServers) {
      likelySameOwner = true;
      verdict = ". Exactly the same name servers as yours: very likely yours";
    } else {
      const shared: string[] = [];
      if (sameDnsProvider)
        shared.push(`${dns!.name} for DNS, but different name servers`);
      if (sameMailProvider) shared.push(`${mailProvider!.name} for email`);
      const sharedNote =
        shared.length > 0
          ? `. Like you it uses ${shared.join(" and ")}, which many companies do`
          : "";
      const owner =
        lookalike.receivesMail || lookalike.hasWebsite
          ? ". Owner unknown: check who owns it"
          : ". No email or website, so low risk";
      verdict = sharedNote + owner;
    }
  }
  return {
    domain: lookalike.domain,
    likelySameOwner,
    description: `${lookalike.domain}: ${has.join(", ")}${verdict}`,
  };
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
    // One line per look-alike, most suspicious first, for people to read.
    explained:
      raw.registered
        .map((d) => describeLookalike(d, raw.origin))
        .sort(
          (x, y) =>
            Number(x.likelySameOwner) - Number(y.likelySameOwner) ||
            x.domain.localeCompare(y.domain),
        )
        .map((v) => v.description)
        .join("\n") || null,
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
