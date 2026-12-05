import { describe, expect, it } from "vitest";
import {
  createLookalikeChecker,
  type LookalikeResolver,
} from "../../src/checks/lookalikeChecker.js";

function dnsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

/**
 * A fake DNS: `registered` names answer, `flaky` names time out the first
 * `failures` times they are asked, everything else is NXDOMAIN (ENOTFOUND).
 */
function fakeResolver(registered: string[], flaky: Record<string, number> = {}) {
  const asked: Record<string, number> = {};
  const resolver: LookalikeResolver = {
    async resolveNs(name: string) {
      asked[name] = (asked[name] ?? 0) + 1;
      if ((flaky[name] ?? 0) >= asked[name]) throw dnsError("ETIMEOUT");
      if (registered.includes(name)) return ["ns1.example.net"];
      throw dnsError("ENOTFOUND");
    },
    async resolve4(name: string) {
      if (registered.includes(name)) return ["192.0.2.1"];
      throw dnsError("ENODATA");
    },
    async resolveMx(name: string) {
      if (name.startsWith("mail")) return [{ exchange: "mx.example.net", priority: 10 }];
      throw dnsError("ENODATA");
    },
  } as unknown as LookalikeResolver;
  return { resolver, asked };
}

const offline = { certificateLookups: false, retryDelayMs: 0 };

describe("look-alike checker against a fake DNS", () => {
  it("finds registered variants and nothing else", async () => {
    const { resolver } = fakeResolver(["iana.com", "ian.org"]);
    const result = await createLookalikeChecker({ ...offline, resolver }).run("iana.org");
    expect(result.details.registered).toEqual(["iana.com", "ian.org"]);
    expect(result.details.couldNotCheck).toEqual([]);
  });

  it("retries a timeout once and then gets the real answer", async () => {
    const { resolver, asked } = fakeResolver(["iaa.org"], { "iaa.org": 1 });
    const result = await createLookalikeChecker({ ...offline, resolver }).run("iana.org");
    expect(asked["iaa.org"]).toBe(2);
    expect(result.details.registered).toEqual(["iaa.org"]);
  });

  it("marks a name that keeps timing out as 'could not check', never as free", async () => {
    // The bug: this used to be silently counted as "not registered".
    const { resolver } = fakeResolver(["iaa.org"], { "iaa.org": 99 });
    const result = await createLookalikeChecker({ ...offline, resolver }).run("iana.org");
    expect(result.details.registered).toEqual([]);
    expect(result.details.couldNotCheck).toEqual(["iaa.org"]);
    expect(result.summary).toContain("1 could not be checked");
  });

  it("does not retry a real 'does not exist' answer", async () => {
    const { resolver, asked } = fakeResolver([]);
    await createLookalikeChecker({ ...offline, resolver }).run("iana.org");
    expect(Object.values(asked).every((n) => n === 1)).toBe(true);
  });
});
