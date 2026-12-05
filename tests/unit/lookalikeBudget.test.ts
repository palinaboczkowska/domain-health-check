import { describe, expect, it } from "vitest";
import {
  createLookalikeChecker,
  type LookalikeResolver,
} from "../../src/checks/lookalikeChecker.js";
import { Throttle, type FetchLike } from "../../src/ct/ctClient.js";

function dnsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

/** iana.com is registered and receives mail; everything else does not exist. */
const resolver = {
  async resolveNs(name: string) {
    if (name === "iana.com") return ["ns1.example.net"];
    throw dnsError("ENOTFOUND");
  },
  async resolve4() {
    return ["192.0.2.1"];
  },
  async resolveMx(name: string) {
    if (name === "iana.com") return [{ exchange: "mx.example.net", priority: 10 }];
    throw dnsError("ENODATA");
  },
} as unknown as LookalikeResolver;

describe("look-alike check with slow certificate logs (found live: whole card became unknown)", () => {
  it("still returns the DNS results when the certificate logs never answer", async () => {
    const hanging: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
      );
    const started = Date.now();
    const result = await createLookalikeChecker({
      resolver,
      retryDelayMs: 0,
      certificateBudgetMs: 200,
      ct: { fetchImpl: hanging, throttle: new Throttle(0), retryAfterMs: 0 },
    }).run("iana.org");

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(result.details.registered).toEqual(["iana.com"]);
    expect(result.details.canReceiveMail).toEqual(["iana.com"]);
    // Unknown, not a false "no fresh certificate".
    expect(result.details.certificatesChecked).toEqual([]);
    expect(result.details.freshCertificates).toEqual([]);
  });

  it("uses certificate answers that arrive within the budget", async () => {
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const answering: FetchLike = async () =>
      new Response(
        JSON.stringify([
          {
            dns_names: ["iana.com"],
            not_before: recent,
            not_after: "2099-01-01T00:00:00Z",
            issuer: { name: "O=X" },
          },
        ]),
        { status: 200 },
      );
    const result = await createLookalikeChecker({
      resolver,
      retryDelayMs: 0,
      certificateBudgetMs: 2_000,
      ct: { fetchImpl: answering, throttle: new Throttle(0), retryAfterMs: 0 },
    }).run("iana.org");
    expect(result.details.freshCertificates).toEqual(["iana.com"]);
    expect(result.details.certificatesChecked).toEqual(["iana.com"]);
  });
});
