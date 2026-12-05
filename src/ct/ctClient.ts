/**
 * Certificate Transparency lookups. Every publicly trusted TLS certificate
 * must be published in public CT logs, so they show which names a domain (or
 * a look-alike) has had certificates for: passive, no contact with the domain.
 *
 * Two free sources, no API keys:
 *   1. Cert Spotter (SSLMate) – fast, but allows only a few anonymous queries.
 *   2. crt.sh – no strict quota, but often slow or answering 502/429.
 * Live tests showed crt.sh failing for every domain for long stretches, so
 * Cert Spotter is asked first and crt.sh is the fallback. When both fail the
 * caller gets a CtUnavailableError and shows "unavailable", never a guess.
 */

export interface CtEntry {
  issuerName: string;
  /** All DNS names on the certificate, lowercased. */
  names: string[];
  /** ISO 8601 with time zone. */
  notBefore: string;
  notAfter: string;
}

export type CtSource = "certspotter" | "crt.sh";

export interface CtLookup {
  entries: CtEntry[];
  source: CtSource;
}

export class CtUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CtUnavailableError";
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface CtClientOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** Shared queue; defaults to one per process so all checks share the services politely. */
  throttle?: Throttle;
  /** Wait before the single retry after HTTP 429 from crt.sh. */
  retryAfterMs?: number;
  /** Used to drop expired certificates from sources that return them. */
  now?: Date;
}

/**
 * Runs tasks one at a time with a minimum gap between them. crt.sh answered
 * HTTP 429 (too many requests) in live tests when the certificate check and
 * the look-alike check asked at the same time, so every caller goes through
 * one queue.
 */
export class Throttle {
  private tail: Promise<unknown> = Promise.resolve();
  private lastStart = 0;

  constructor(private readonly gapMs: number) {}

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      const wait = this.lastStart + this.gapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastStart = Date.now();
      return task();
    });
    // Keep the queue going even when a task fails.
    this.tail = result.catch(() => undefined);
    return result;
  }
}

const sharedThrottle = new Throttle(1_000);
const RETRY_AFTER_429_MS = 5_000;

/** crt.sh writes UTC timestamps without a zone ("2026-09-30T23:29:20"). */
function asUtcIso(timestamp: string): string {
  return /[zZ]|[+-]\d\d:?\d\d$/.test(timestamp) ? timestamp : `${timestamp}Z`;
}

function cleanNames(names: string[]): string[] {
  return names.map((name) => name.trim().toLowerCase()).filter(Boolean);
}

/** Validates and normalizes crt.sh's JSON. Pure, so it is tested against saved real responses. */
export function parseCrtShResponse(body: unknown): CtEntry[] {
  if (!Array.isArray(body)) {
    throw new CtUnavailableError("crt.sh returned something other than a list");
  }
  const entries: CtEntry[] = [];
  for (const raw of body as Record<string, unknown>[]) {
    if (typeof raw !== "object" || raw === null) continue;
    const names = cleanNames(
      typeof raw.name_value === "string" ? raw.name_value.split("\n") : [],
    );
    if (names.length === 0 || typeof raw.not_before !== "string") continue;
    entries.push({
      issuerName: typeof raw.issuer_name === "string" ? raw.issuer_name : "",
      names,
      notBefore: asUtcIso(raw.not_before),
      notAfter: typeof raw.not_after === "string" ? asUtcIso(raw.not_after) : "",
    });
  }
  return entries;
}

/** Validates and normalizes Cert Spotter's JSON, dropping expired certificates. */
export function parseCertSpotterResponse(
  body: unknown,
  now: Date = new Date(),
): CtEntry[] {
  if (!Array.isArray(body)) {
    throw new CtUnavailableError("Cert Spotter returned something other than a list");
  }
  const entries: CtEntry[] = [];
  for (const raw of body as Record<string, unknown>[]) {
    if (typeof raw !== "object" || raw === null) continue;
    const names = cleanNames(
      Array.isArray(raw.dns_names)
        ? raw.dns_names.filter((n): n is string => typeof n === "string")
        : [],
    );
    if (names.length === 0 || typeof raw.not_before !== "string") continue;
    const notAfter = typeof raw.not_after === "string" ? raw.not_after : "";
    if (notAfter && Date.parse(notAfter) < now.getTime()) continue;
    const issuer = raw.issuer as { name?: unknown } | undefined;
    entries.push({
      issuerName: typeof issuer?.name === "string" ? issuer.name : "",
      names,
      notBefore: raw.not_before,
      notAfter,
    });
  }
  return entries;
}

async function getJson(
  source: string,
  url: string,
  options: CtClientOptions,
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { "User-Agent": "domain-health-check (passive CT lookup)" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 12_000),
    });
  } catch (error) {
    const reason =
      error instanceof Error && error.name === "TimeoutError"
        ? "timed out"
        : "unreachable";
    throw new CtUnavailableError(`${source} ${reason}`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new CtUnavailableError(`${source} answered HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new CtUnavailableError(`${source} answered with something that is not JSON`);
  }
}

export async function fetchFromCertSpotter(
  domain: string,
  options: CtClientOptions = {},
): Promise<CtEntry[]> {
  const url =
    `https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(domain)}` +
    "&include_subdomains=true&expand=dns_names&expand=issuer";
  const body = await getJson("Cert Spotter", url, options);
  return parseCertSpotterResponse(body, options.now);
}

export async function fetchFromCrtSh(
  query: string,
  options: CtClientOptions = {},
): Promise<CtEntry[]> {
  const url = `https://crt.sh/?q=${encodeURIComponent(query)}&output=json&exclude=expired`;
  return parseCrtShResponse(await getJson("crt.sh", url, options));
}

/** Unexpired certificates for `domain` and its subdomains, from the first source that answers. */
export async function fetchCertificates(
  domain: string,
  options: CtClientOptions = {},
): Promise<CtLookup> {
  const throttle = options.throttle ?? sharedThrottle;
  const failures: string[] = [];

  try {
    const entries = await throttle.run(() => fetchFromCertSpotter(domain, options));
    return { entries, source: "certspotter" };
  } catch (error) {
    if (!(error instanceof CtUnavailableError)) throw error;
    failures.push(error.message);
  }

  try {
    const entries = await throttle.run(() => fetchFromCrtSh(domain, options));
    return { entries, source: "crt.sh" };
  } catch (error) {
    if (!(error instanceof CtUnavailableError)) throw error;
    if (!error.message.endsWith("HTTP 429")) {
      throw new CtUnavailableError([...failures, error.message].join("; "));
    }
  }

  // One polite retry when crt.sh says "slow down".
  await new Promise((r) => setTimeout(r, options.retryAfterMs ?? RETRY_AFTER_429_MS));
  try {
    const entries = await throttle.run(() => fetchFromCrtSh(domain, options));
    return { entries, source: "crt.sh" };
  } catch (error) {
    if (!(error instanceof CtUnavailableError)) throw error;
    throw new CtUnavailableError([...failures, error.message].join("; "));
  }
}
