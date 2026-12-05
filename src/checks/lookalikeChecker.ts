import { Resolver } from "node:dns/promises";
import {
  generateLookalikes,
  interpretLookalikes,
  type RegisteredLookalike,
} from "./lookalikeInterpreter.js";
import type { CheckResult, DomainChecker } from "./types.js";

const CONCURRENCY = 16;

/** Runs `worker` over `items` with at most `limit` in flight at once. */
async function mapWithLimit<T, R>(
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

/** DNS lookups only: nothing is ever sent to the look-alike domains themselves. */
export function createLookalikeChecker(): DomainChecker {
  return {
    checkId: "lookalikes",
    checkName: "Look-alike Domains",
    timeoutMs: 15_000,
    async run(domain: string): Promise<CheckResult> {
      const resolver = new Resolver({ timeout: 2_000, tries: 1 });
      const candidates = generateLookalikes(domain);

      const found = await mapWithLimit(candidates, CONCURRENCY, async (candidate) => {
        const ns = await resolver.resolveNs(candidate).catch(() => []);
        if (ns.length === 0) return null;
        const [a, mx] = await Promise.all([
          resolver.resolve4(candidate).catch(() => []),
          resolver.resolveMx(candidate).catch(() => []),
        ]);
        const result: RegisteredLookalike = {
          domain: candidate,
          hasWebsite: a.length > 0,
          receivesMail: mx.length > 0,
        };
        return result;
      });

      return {
        checkId: "lookalikes",
        checkName: "Look-alike Domains",
        checkedAt: new Date().toISOString(),
        ...interpretLookalikes({
          checked: candidates.length,
          registered: found.filter((d): d is RegisteredLookalike => d !== null),
        }),
      };
    },
  };
}
