import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCertSpotterResponse, parseCrtShResponse } from "../../src/ct/ctClient.js";
import {
  interpretCertificateTransparency,
  shortIssuer,
  summarizeCertificates,
} from "../../src/checks/ctInterpreter.js";

// A real crt.sh answer for iana.org, saved 2026-12-05.
const IANA = JSON.parse(
  readFileSync("tests/fixtures/crtsh-iana-org.json", "utf8"),
) as unknown;
const NOW = new Date("2026-10-15T00:00:00Z");

describe("shortIssuer", () => {
  it("uses the organisation name", () => {
    expect(shortIssuer("C=US, O=Let's Encrypt, CN=YR1")).toBe("Let's Encrypt");
    expect(shortIssuer("C=US, O=Google Trust Services, CN=WE1")).toBe(
      "Google Trust Services",
    );
  });

  it("handles quoted organisations containing commas", () => {
    expect(shortIssuer('C=US, O="DigiCert, Inc.", CN=DigiCert TLS')).toBe(
      "DigiCert, Inc.",
    );
  });

  it("falls back to the common name, then the raw text", () => {
    expect(shortIssuer("CN=Some CA")).toBe("Some CA");
    expect(shortIssuer("weird")).toBe("weird");
  });
});

describe("summarizeCertificates (real crt.sh response)", () => {
  const summary = summarizeCertificates(parseCrtShResponse(IANA), "iana.org", NOW);

  it("lists subdomains but not the domain itself", () => {
    expect(summary.subdomains).toContain("data.iana.org");
    expect(summary.subdomains).toContain("*.iana.org");
    expect(summary.subdomains).not.toContain("iana.org");
  });

  it("deduplicates and sorts", () => {
    expect(summary.subdomains).toEqual([...new Set(summary.subdomains)].sort());
  });

  it("names each issuing CA once", () => {
    expect(summary.issuers).toEqual([
      "Google Trust Services",
      "Let's Encrypt",
      "Sectigo Limited",
    ]);
  });

  it("counts certificates from the last 30 days only", () => {
    // 2026-09-30 and 2026-09-24 are within 30 days of 2026-10-15; the 2025 ones are not.
    expect(summary.recentCertificates).toBe(2);
  });

  it("ignores names that only contain the domain as text", () => {
    const s = summarizeCertificates(
      [
        {
          issuerName: "O=X",

          names: ["notiana.org", "iana.org.evil.com"],
          notBefore: "2026-10-01T00:00:00Z",
          notAfter: "",
        },
      ],
      "iana.org",
      NOW,
    );
    expect(s.subdomains).toEqual([]);
    expect(s.issuers).toEqual([]);
  });
});

describe("interpretCertificateTransparency", () => {
  it("is informational (ok) and lists what it found", () => {
    const result = interpretCertificateTransparency({
      certificates: 3,
      subdomains: ["api.example.com", "staging.example.com"],
      issuers: ["Let's Encrypt"],
      recentCertificates: 1,
    });
    expect(result.status).toBe("ok");
    expect(result.details.subdomains).toEqual(["api.example.com", "staging.example.com"]);
  });

  it("keeps the full subdomain list, however long (the page shortens it)", () => {
    const many = Array.from({ length: 30 }, (_, i) => `s${i}.example.com`);
    const result = interpretCertificateTransparency({
      certificates: 30,
      subdomains: many,
      issuers: [],
      recentCertificates: 0,
    });
    expect(result.details.subdomains).toEqual(many);
    expect(result.details.subdomainCount).toBe(30);
  });
});

describe("summarizeCertificates (real Cert Spotter response)", () => {
  const body = JSON.parse(
    readFileSync("tests/fixtures/certspotter-iana-org.json", "utf8"),
  ) as unknown;

  it("finds the same kind of subdomains as crt.sh", () => {
    const summary = summarizeCertificates(
      parseCertSpotterResponse(body, new Date("2026-12-05T00:00:00Z")),
      "iana.org",
      NOW,
    );
    expect(summary.subdomains).toContain("*.int.iana.org");
    expect(summary.subdomains).not.toContain("iana.org");
    expect(summary.issuers.length).toBeGreaterThan(0);
  });

  it("drops certificates that have expired", () => {
    // Cert Spotter only sends unexpired certificates, so the saved answer is
    // all valid on the day it was saved. A fixed later date makes some of
    // them expired, without the test starting to fail as time passes.
    const onSaveDay = parseCertSpotterResponse(body, new Date("2026-12-05T00:00:00Z"));
    const later = parseCertSpotterResponse(body, new Date("2027-01-01T00:00:00Z"));
    expect(onSaveDay).toHaveLength(31);
    expect(later.length).toBeLessThan(onSaveDay.length);
    expect(
      later.every((e) => Date.parse(e.notAfter) >= Date.parse("2027-01-01T00:00:00Z")),
    ).toBe(true);
  });
});
