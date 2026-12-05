import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CtUnavailableError,
  Throttle,
  fetchCertificates as fetchWithSharedQueue,
  parseCertSpotterResponse,
  parseCrtShResponse,
  type CtClientOptions,
  type FetchLike,
} from "../../src/ct/ctClient.js";
import { createCertificateTransparencyChecker } from "../../src/checks/ctChecker.js";

const LOOKALIKE = readFileSync("tests/fixtures/crtsh-lookalike-response.json", "utf8");

// Tests get their own queue without gaps, so they stay fast and independent.
const fetchCertificates = (domain: string, options: CtClientOptions = {}) =>
  fetchWithSharedQueue(domain, {
    throttle: new Throttle(0),
    retryAfterMs: 0,
    ...options,
  });

/** A fake network: answers per host, in order, and records every URL asked. */
function fakeNet(
  answers: Record<"certspotter" | "crtsh", (() => Response | Promise<Response>)[]>,
) {
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    urls.push(url);
    const queue = url.includes("certspotter") ? answers.certspotter : answers.crtsh;
    const next = queue.shift();
    if (!next) throw new Error(`unexpected request to ${url}`);
    if (init?.signal?.aborted) throw init.signal.reason;
    return next();
  };
  return { fetchImpl, urls };
}

const json = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status });
const text = (status: number, body: string) => () => new Response(body, { status });
const CERT = {
  dns_names: ["api.example.com"],
  not_before: "2026-11-01T00:00:00Z",
  not_after: "2099-01-01T00:00:00Z",
  issuer: { name: "C=US, O=Let's Encrypt, CN=R3" },
};
const CRT = {
  name_value: "api.example.com",
  not_before: "2026-11-01T00:00:00",
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
};

describe("parseCrtShResponse", () => {
  it("parses a real response and adds the missing UTC zone", () => {
    const entries = parseCrtShResponse(JSON.parse(LOOKALIKE));
    expect(entries).toHaveLength(2);
    expect(entries[0]!.names).toEqual(["www.defenty.com"]);
    expect(entries[0]!.notBefore).toBe("2026-09-07T10:29:57Z");
  });

  it("splits multi-name certificates and lowercases them", () => {
    const [entry] = parseCrtShResponse([
      { name_value: "A.example.com\nb.example.com\n", not_before: "2026-01-01T00:00:00" },
    ]);
    expect(entry!.names).toEqual(["a.example.com", "b.example.com"]);
  });

  it("skips broken entries instead of failing the whole answer", () => {
    const entries = parseCrtShResponse([
      null,
      42,
      { name_value: "" },
      { name_value: "x.com" },
      { name_value: "ok.com", not_before: "2026-01-01T00:00:00" },
    ]);
    expect(entries.map((e) => e.names[0])).toEqual(["ok.com"]);
  });

  it("rejects an answer that is not a list", () => {
    expect(() => parseCrtShResponse({ error: "busy" })).toThrow(CtUnavailableError);
  });
});

describe("parseCertSpotterResponse", () => {
  it("skips broken entries and rejects non-lists", () => {
    expect(
      parseCertSpotterResponse([null, { dns_names: "x" }, CERT]).map((e) => e.names[0]),
    ).toEqual(["api.example.com"]);
    expect(() => parseCertSpotterResponse({ code: "rate_limited" })).toThrow(
      CtUnavailableError,
    );
  });
});

describe("fetchCertificates: two sources", () => {
  it("uses Cert Spotter when it answers, without asking crt.sh", async () => {
    const net = fakeNet({ certspotter: [json(200, [CERT])], crtsh: [] });
    const lookup = await fetchCertificates("example.com", { fetchImpl: net.fetchImpl });
    expect(lookup.source).toBe("certspotter");
    expect(lookup.entries[0]!.names).toEqual(["api.example.com"]);
    expect(net.urls).toEqual([
      "https://api.certspotter.com/v1/issuances?domain=example.com&include_subdomains=true&expand=dns_names&expand=issuer",
    ]);
  });

  it("falls back to crt.sh when Cert Spotter's quota is used up", async () => {
    const net = fakeNet({
      certspotter: [json(429, { code: "rate_limited" })],
      crtsh: [json(200, [CRT])],
    });
    const lookup = await fetchCertificates("example.com", { fetchImpl: net.fetchImpl });
    expect(lookup.source).toBe("crt.sh");
    expect(net.urls[1]).toBe("https://crt.sh/?q=example.com&output=json&exclude=expired");
  });

  it("retries crt.sh once after 429, then succeeds", async () => {
    const net = fakeNet({
      certspotter: [text(503, "down")],
      crtsh: [text(429, "slow down"), json(200, [CRT])],
    });
    const lookup = await fetchCertificates("example.com", { fetchImpl: net.fetchImpl });
    expect(lookup.source).toBe("crt.sh");
    expect(net.urls).toHaveLength(3);
  });

  it("gives up after a second 429 and explains both failures", async () => {
    const net = fakeNet({
      certspotter: [text(429, "")],
      crtsh: [text(429, ""), text(429, "")],
    });
    await expect(
      fetchCertificates("example.com", { fetchImpl: net.fetchImpl }),
    ).rejects.toThrow("Cert Spotter answered HTTP 429; crt.sh answered HTTP 429");
  });

  it.each([
    ["HTTP 502", text(502, "<html>502 Bad Gateway</html>"), "crt.sh answered HTTP 502"],
    [
      "HTML with status 200",
      text(200, "<html>busy</html>"),
      "crt.sh answered with something that is not JSON",
    ],
  ])("does not retry crt.sh on %s", async (_label, crtAnswer, message) => {
    const net = fakeNet({ certspotter: [text(500, "")], crtsh: [crtAnswer] });
    await expect(
      fetchCertificates("example.com", { fetchImpl: net.fetchImpl }),
    ).rejects.toThrow(message);
    expect(net.urls).toHaveLength(2);
  });

  it("treats network failures and timeouts as unavailable", async () => {
    const failing: FetchLike = async (url, init) => {
      if (url.includes("certspotter")) throw new TypeError("fetch failed");
      return new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
      );
    };
    await expect(
      fetchCertificates("example.com", { fetchImpl: failing, timeoutMs: 20 }),
    ).rejects.toThrow("Cert Spotter unreachable; crt.sh timed out");
  });

  it("encodes the domain in both URLs", async () => {
    const net = fakeNet({ certspotter: [text(500, "")], crtsh: [json(200, [])] });
    await fetchCertificates("a&b.com", { fetchImpl: net.fetchImpl });
    expect(net.urls[0]).toContain("domain=a%26b.com&");
    expect(net.urls[1]).toContain("q=a%26b.com&");
  });
});

describe("certificate log checker", () => {
  it("reports unavailable, not an error, when both sources are down", async () => {
    const net = fakeNet({ certspotter: [text(502, "")], crtsh: [text(502, "")] });
    const result = await createCertificateTransparencyChecker({
      fetchImpl: net.fetchImpl,
      throttle: new Throttle(0),
    }).run("example.com");
    expect(result.status).toBe("unavailable");
    expect(result.details.reason).toBe(
      "Cert Spotter answered HTTP 502; crt.sh answered HTTP 502",
    );
  });

  it("summarizes a working answer and says which source answered", async () => {
    const net = fakeNet({ certspotter: [json(200, [CERT])], crtsh: [] });
    const result = await createCertificateTransparencyChecker({
      fetchImpl: net.fetchImpl,
      throttle: new Throttle(0),
    }).run("example.com");
    expect(result.status).toBe("ok");
    expect(result.details.subdomains).toEqual(["api.example.com"]);
    expect(result.details.issuers).toEqual(["Let's Encrypt"]);
    expect(result.details.source).toBe("certspotter");
  });
});

describe("Throttle", () => {
  it("runs one task at a time, in order, with a gap between starts", async () => {
    const throttle = new Throttle(30);
    const starts: number[] = [];
    let running = 0;
    let maxRunning = 0;
    const task = (id: number) => async () => {
      starts.push(Date.now());
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
      return id;
    };
    const results = await Promise.all([1, 2, 3].map((id) => throttle.run(task(id))));
    expect(results).toEqual([1, 2, 3]);
    expect(maxRunning).toBe(1);
    // A few ms of slack for timers.
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(25);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(25);
  });

  it("keeps going after a task fails", async () => {
    const throttle = new Throttle(0);
    await expect(
      throttle.run(async () => Promise.reject(new Error("x"))),
    ).rejects.toThrow("x");
    await expect(throttle.run(async () => "next")).resolves.toBe("next");
  });
});
