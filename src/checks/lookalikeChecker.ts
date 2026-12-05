import { Resolver } from "node:dns/promises";
import { fetchCertificates, type CtClientOptions } from "../ct/ctClient.js";
import { acceptsMail } from "./emailSpoofingChecker.js";
import { RECENT_DAYS } from "./ctInterpreter.js";
import {
  generateLookalikes,
  interpretLookalikes,
  type OriginProviders,
  type RegisteredLookalike,
} from "./lookalikeInterpreter.js";
import type { CheckResult, DomainChecker } from "./types.js";

/** Lower than it could be: 16 at once caused DNS timeouts in live tests. */
const DNS_CONCURRENCY = 8;
/** The certificate-log services are free and rate-limited; ask gently and only about a few. */
const CT_CONCURRENCY = 1;
const CT_MAX_LOOKUPS = 3;

/** Runs `worker` over `items` with at most `limit` in flight at once. */
export async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function lane(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

/** The three lookups the checker needs; injectable so tests can simulate DNS trouble. */
export type LookalikeResolver = Pick<Resolver, "resolveNs" | "resolve4" | "resolveMx">;

export interface LookalikeCheckerOptions {
  /** Set false to skip the certificate-log lookups (e.g. offline tests). */
  certificateLookups?: boolean;
  ct?: CtClientOptions;
  resolver?: LookalikeResolver;
  /** Pause before retrying a failed lookup. */
  retryDelayMs?: number;
  /**
   * Time budget for the optional certificate-log lookups. The free services
   * can be slow or rate-limited; without a budget they once pushed the whole
   * check past its timeout and the DNS results, done long before, were lost.
   */
  certificateBudgetMs?: number;
}

/** The only answers that really mean "this name is not registered". */
const NOT_REGISTERED = new Set(["ENOTFOUND", "ENODATA"]);

type NsAnswer =
  { status: "registered"; ns: string[] } | { status: "free" } | { status: "uncertain" };

async function nsStatus(
  resolver: LookalikeResolver,
  name: string,
  retryDelayMs: number,
): Promise<NsAnswer> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const ns = await resolver.resolveNs(name);
      return ns.length > 0 ? { status: "registered", ns } : { status: "free" };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (NOT_REGISTERED.has(code)) return { status: "free" };
      // Timeout, SERVFAIL, refused...: we do not know. Try once more.
      if (attempt === 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }
  return { status: "uncertain" };
}

/** DNS and certificate-log lookups only: nothing is ever sent to the look-alike domains themselves. */
export function createLookalikeChecker(
  options: LookalikeCheckerOptions = {},
): DomainChecker {
  return {
    checkId: "lookalikes",
    checkName: "Look-alike Domains",
    timeoutMs: 45_000,
    async run(domain: string): Promise<CheckResult> {
      const resolver = options.resolver ?? new Resolver({ timeout: 2_500, tries: 2 });
      const retryDelayMs = options.retryDelayMs ?? 300;
      const candidates = generateLookalikes(domain);
      const uncertain: string[] = [];

      // The checked domain's own providers, to tell "probably yours" from "unknown".
      const [originNs, originMx] = await Promise.all([
        resolver.resolveNs(domain).catch(() => [] as string[]),
        resolver.resolveMx(domain).catch(() => []),
      ]);
      const origin: OriginProviders = {
        nameServers: originNs,
        mailHost: acceptsMail(originMx) ? (originMx[0]?.exchange ?? null) : null,
      };

      const found = await mapWithLimit(candidates, DNS_CONCURRENCY, async (candidate) => {
        const answer = await nsStatus(resolver, candidate, retryDelayMs);
        if (answer.status === "uncertain") uncertain.push(candidate);
        if (answer.status !== "registered") return null;
        const ns = answer.ns;
        const [a, mx] = await Promise.all([
          resolver.resolve4(candidate).catch(() => []),
          resolver.resolveMx(candidate).catch(() => []),
        ]);
        const result: RegisteredLookalike = {
          domain: candidate,
          hasWebsite: a.length > 0,
          receivesMail: acceptsMail(mx),
          freshCertificate: null,
          nameServers: ns,
          mailHost: acceptsMail(mx) ? (mx[0]?.exchange ?? null) : null,
        };
        return result;
      });
      const registered = found.filter((d): d is RegisteredLookalike => d !== null);

      if (options.certificateLookups !== false) {
        // The most suspicious first: those that can receive mail, then those with a website.
        const toLookUp = [...registered]
          .sort(
            (x, y) =>
              Number(y.receivesMail) - Number(x.receivesMail) ||
              Number(y.hasWebsite) - Number(x.hasWebsite),
          )
          .slice(0, CT_MAX_LOOKUPS);
        const cutoff = Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000;
        const budgetMs = options.certificateBudgetMs ?? 12_000;
        const deadline = Date.now() + budgetMs;
        // Answers are collected here and applied once, so a lookup that
        // finishes after the budget can never change a result already returned.
        const answers = new Map<string, boolean>();
        const lookups = mapWithLimit(toLookUp, CT_CONCURRENCY, async (lookalike) => {
          const remaining = deadline - Date.now();
          if (remaining <= 500) return; // out of time: stays unknown
          try {
            const { entries } = await fetchCertificates(lookalike.domain, {
              timeoutMs: Math.min(8_000, remaining),
              ...options.ct,
            });
            answers.set(
              lookalike.domain,
              entries.some((e) => Date.parse(e.notBefore) >= cutoff),
            );
          } catch {
            // Logs down or slow: unknown, never a false "no".
          }
        });
        let budgetTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          lookups,
          new Promise<void>((resolve) => {
            budgetTimer = setTimeout(resolve, budgetMs);
          }),
        ]);
        clearTimeout(budgetTimer);
        for (const lookalike of registered) {
          lookalike.freshCertificate = answers.has(lookalike.domain)
            ? answers.get(lookalike.domain)!
            : null;
        }
      }

      return {
        checkId: "lookalikes",
        checkName: "Look-alike Domains",
        checkedAt: new Date().toISOString(),
        ...interpretLookalikes({
          checked: candidates.length,
          origin,
          registered,
          uncertain: uncertain.sort(),
        }),
      };
    },
  };
}
