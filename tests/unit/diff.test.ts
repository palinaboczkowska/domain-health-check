import { describe, expect, it } from "vitest";
import type {
  CheckResult,
  CheckStatus,
  DomainHealthReport,
} from "../../src/checks/types.js";
import { compareReports, splitList } from "../../src/watch/diff.js";

function check(
  checkId: string,
  status: CheckStatus,
  details: CheckResult["details"] = {},
): CheckResult {
  return {
    checkId,
    checkName: checkId,
    status,
    summary: `${checkId} is ${status}`,
    details,
    checkedAt: "2026-12-05T00:00:00Z",
  };
}

function report(...checks: CheckResult[]): DomainHealthReport {
  return { domain: "example.com", checkedAt: "2026-12-05T00:00:00Z", checks };
}

describe("splitList", () => {
  it("splits comma lists and drops the '(+N more)' tail", () => {
    expect(splitList("a.com, b.com (+3 more)")).toEqual(["a.com", "b.com"]);
    expect(splitList(null)).toEqual([]);
    expect(splitList("")).toEqual([]);
  });
});

describe("compareReports", () => {
  it("treats the first run as a baseline with no changes", () => {
    expect(compareReports(null, report(check("dns", "critical")))).toEqual([]);
  });

  it("reports nothing when nothing changed", () => {
    const r = report(
      check("dns", "ok"),
      check("lookalikes", "warning", { registered: "a.com" }),
    );
    expect(compareReports(r, structuredClone(r))).toEqual([]);
  });

  it("alerts when a check gets worse, and says so in plain words", () => {
    const [change] = compareReports(
      report(check("certificate", "ok")),
      report(check("certificate", "warning")),
    );
    expect(change).toMatchObject({ checkId: "certificate", level: "alert" });
    expect(change!.message).toContain("ok -> warning");
  });

  it("reports an improvement as info, not alert", () => {
    const [change] = compareReports(
      report(check("dns", "critical")),
      report(check("dns", "ok")),
    );
    expect(change!.level).toBe("info");
  });

  it.each([
    ["unavailable", "ok"],
    ["ok", "unavailable"],
    ["unknown", "critical"],
    ["warning", "unknown"],
  ] as [CheckStatus, CheckStatus][])(
    "never alarms on %s -> %s (we could not look)",
    (from, to) => {
      expect(
        compareReports(
          report(check("certTransparency", from)),
          report(check("certTransparency", to)),
        ),
      ).toEqual([]);
    },
  );

  it("ignores a check that did not exist in the previous run", () => {
    expect(
      compareReports(report(), report(check("certTransparency", "warning"))),
    ).toEqual([]);
  });

  it("names each newly registered look-alike", () => {
    const changes = compareReports(
      report(
        check("lookalikes", "warning", { registered: "a.com", canReceiveMail: "a.com" }),
      ),
      report(
        check("lookalikes", "warning", {
          registered: "a.com, b.com",
          canReceiveMail: "a.com, b.com",
          freshCertificates: "b.com",
        }),
      ),
    );
    expect(changes.map((c) => c.message)).toEqual([
      "New look-alike domain registered: b.com",
      "Look-alike domain can now receive email: b.com",
      "Look-alike domain got a new certificate (site may be going live): b.com",
    ]);
    expect(changes.every((c) => c.level === "alert")).toBe(true);
  });

  it("does not alarm when a look-alike disappears", () => {
    expect(
      compareReports(
        report(check("lookalikes", "warning", { registered: "a.com" })),
        report(check("lookalikes", "ok", { registered: null })),
      ),
    ).toEqual([expect.objectContaining({ level: "info" })]);
  });

  it("alerts when DMARC is weakened and informs when it is strengthened", () => {
    const weaker = compareReports(
      report(check("emailSpoofing", "ok", { dmarcPolicy: "reject" })),
      report(check("emailSpoofing", "warning", { dmarcPolicy: "none" })),
    );
    expect(weaker).toEqual([
      {
        checkId: "emailSpoofing",
        level: "alert",
        message: "DMARC weakened from reject to none",
      },
    ]);

    const stronger = compareReports(
      report(check("emailSpoofing", "warning", { dmarcPolicy: "none" })),
      report(check("emailSpoofing", "ok", { dmarcPolicy: "quarantine" })),
    );
    expect(stronger[0]!.level).toBe("info");
  });

  it("alerts on a removed security header and a new version leak", () => {
    const changes = compareReports(
      report(check("securityHeaders", "ok", { missing: null, versionLeaks: null })),
      report(
        check("securityHeaders", "critical", {
          missing: "Referrer-Policy",
          versionLeaks: "server: nginx/1.18.0",
        }),
      ),
    );
    expect(changes.map((c) => c.message)).toEqual([
      "Security header no longer sent: Referrer-Policy",
      "Server now exposes a software version: server: nginx/1.18.0",
    ]);
  });

  it("alerts on a CA never seen before but only informs about new subdomains", () => {
    const changes = compareReports(
      report(
        check("certTransparency", "ok", {
          issuers: "Let's Encrypt",
          subdomains: "api.example.com",
        }),
      ),
      report(
        check("certTransparency", "ok", {
          issuers: "Let's Encrypt, Unknown CA",
          subdomains: "api.example.com, vpn.example.com",
        }),
      ),
    );
    expect(changes).toEqual([
      {
        checkId: "certTransparency",
        level: "alert",
        message: "Certificate issued by a CA not seen before for this domain: Unknown CA",
      },
      {
        checkId: "certTransparency",
        level: "info",
        message: "New certificate for subdomain: vpn.example.com",
      },
    ]);
  });

  it("puts alerts before info", () => {
    const changes = compareReports(
      report(check("dns", "critical"), check("certificate", "ok")),
      report(check("dns", "ok"), check("certificate", "critical")),
    );
    expect(changes.map((c) => c.level)).toEqual(["alert", "info"]);
  });
});

describe("compareReports: DNS trouble in the previous run (found in a live test)", () => {
  it("only informs when a look-alike we could not check before turns out to be registered", () => {
    const changes = compareReports(
      report(
        check("lookalikes", "warning", {
          registered: "a.com",
          couldNotCheck: "iaa.org, iaan.org",
        }),
      ),
      report(
        check("lookalikes", "warning", {
          registered: "a.com, iaa.org, iaan.org",
          canReceiveMail: "iaan.org",
        }),
      ),
    );
    expect(changes.every((c) => c.level === "info")).toBe(true);
    expect(changes[0]!.message).toBe(
      "Look-alike domain confirmed registered: iaa.org (could not be checked in the previous run)",
    );
  });

  it("still alerts for a truly new look-alike in the same run", () => {
    const changes = compareReports(
      report(
        check("lookalikes", "warning", { registered: "a.com", couldNotCheck: "iaa.org" }),
      ),
      report(check("lookalikes", "warning", { registered: "a.com, iaa.org, evil.com" })),
    );
    expect(changes.find((c) => c.message.includes("evil.com"))!.level).toBe("alert");
  });
});

describe("compareReports: certificate logs from different sources (found in a live test)", () => {
  it("does not compare a Cert Spotter run with a crt.sh run", () => {
    const changes = compareReports(
      report(
        check("certTransparency", "ok", {
          source: "certspotter",
          issuers: "Amazon",
          allSubdomains: "a.svt.se",
        }),
      ),
      report(
        check("certTransparency", "ok", {
          source: "crt.sh",
          issuers: "Amazon, Google Trust Services",
          allSubdomains: "a.svt.se, b.svt.se",
        }),
      ),
    );
    expect(changes).toEqual([
      expect.objectContaining({
        level: "info",
        message: expect.stringContaining("different source (certspotter -> crt.sh)"),
      }),
    ]);
  });

  it("compares the full subdomain list, not the shortened display list", () => {
    const changes = compareReports(
      report(
        check("certTransparency", "ok", {
          source: "crt.sh",
          subdomains: "a.x.com (+1 more)",
          allSubdomains: "a.x.com, z.x.com",
        }),
      ),
      report(
        check("certTransparency", "ok", {
          source: "crt.sh",
          subdomains: "a.x.com (+2 more)",
          allSubdomains: "a.x.com, y.x.com, z.x.com",
        }),
      ),
    );
    expect(changes.map((c) => c.message)).toEqual([
      "New certificate for subdomain: y.x.com",
    ]);
  });

  it("summarizes many new subdomains in one line", () => {
    const many = Array.from({ length: 12 }, (_, i) => `s${i}.x.com`).join(", ");
    const changes = compareReports(
      report(check("certTransparency", "ok", { source: "crt.sh", allSubdomains: null })),
      report(check("certTransparency", "ok", { source: "crt.sh", allSubdomains: many })),
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]!.message).toMatch(
      /^12 new subdomains in certificate logs, e\.g\. s0\.x\.com/,
    );
  });
});

describe("compareReports: certificate status of a look-alike was unknown before (found in a live test)", () => {
  it("only informs when the previous run could not read the logs for that look-alike", () => {
    const changes = compareReports(
      report(
        check("lookalikes", "warning", {
          registered: "iana.io",
          freshCertificates: null,
          certificatesChecked: null,
        }),
      ),
      report(
        check("lookalikes", "warning", {
          registered: "iana.io",
          freshCertificates: "iana.io",
          certificatesChecked: "iana.io",
        }),
      ),
    );
    expect(changes).toEqual([
      {
        checkId: "lookalikes",
        level: "info",
        message:
          "Look-alike domain has a recent certificate (not known in the previous run): iana.io",
      },
    ]);
  });

  it("alerts when the previous run read the logs and found nothing fresh", () => {
    const changes = compareReports(
      report(
        check("lookalikes", "warning", {
          registered: "iana.io",
          freshCertificates: null,
          certificatesChecked: "iana.io",
        }),
      ),
      report(
        check("lookalikes", "warning", {
          registered: "iana.io",
          freshCertificates: "iana.io",
          certificatesChecked: "iana.io",
        }),
      ),
    );
    expect(changes[0]!.level).toBe("alert");
  });
});

describe("compareReports with typed lists (and runs stored as text before the change)", () => {
  it("compares real arrays", () => {
    const changes = compareReports(
      report(
        check("lookalikes", "warning", { registered: ["a.com"], couldNotCheck: [] }),
      ),
      report(
        check("lookalikes", "warning", {
          registered: ["a.com", "b.com"],
          couldNotCheck: [],
        }),
      ),
    );
    expect(changes.map((c) => c.message)).toEqual([
      "New look-alike domain registered: b.com",
    ]);
  });

  it("compares an old text run with a new array run without false alarms", () => {
    // History in existing databases is text; the next run is arrays.
    const changes = compareReports(
      report(
        check("lookalikes", "warning", {
          registered: "a.com, b.com",
          canReceiveMail: "b.com",
        }),
      ),
      report(
        check("lookalikes", "warning", {
          registered: ["a.com", "b.com"],
          canReceiveMail: ["b.com"],
        }),
      ),
    );
    expect(changes).toEqual([]);
  });

  it("uses the old full subdomain list from text runs, not the shortened one", () => {
    const changes = compareReports(
      report(
        check("certTransparency", "ok", {
          source: "crt.sh",
          subdomains: "a.x.com (+1 more)",
          allSubdomains: "a.x.com, z.x.com",
        }),
      ),
      report(
        check("certTransparency", "ok", {
          source: "crt.sh",
          subdomains: ["a.x.com", "z.x.com"],
        }),
      ),
    );
    expect(changes).toEqual([]);
  });

  it("reads security header lists from arrays", () => {
    const changes = compareReports(
      report(check("securityHeaders", "ok", { missing: [], versionLeaks: [] })),
      report(
        check("securityHeaders", "warning", {
          missing: ["Referrer-Policy"],
          versionLeaks: [],
        }),
      ),
    );
    expect(changes.map((c) => c.message)).toEqual([
      "Security header no longer sent: Referrer-Policy",
    ]);
  });
});
