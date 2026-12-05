import { describe, expect, it } from "vitest";
import {
  interpretEmailSpoofing,
  readDmarc,
  readSpf,
} from "../../src/checks/emailSpoofingInterpreter.js";

describe("readSpf", () => {
  it("reads the qualifier on all", () => {
    expect(readSpf(["v=spf1 include:_spf.google.com -all"]).verdict).toBe("strict");
    expect(readSpf(["v=spf1 include:_spf.google.com ~all"]).verdict).toBe("soft");
    expect(readSpf(["v=spf1 ?all"]).verdict).toBe("neutral");
    expect(readSpf(["v=spf1 +all"]).verdict).toBe("open");
    expect(readSpf(["v=spf1 a mx all"]).verdict).toBe("open");
  });

  it("ignores unrelated TXT records", () => {
    expect(readSpf(["google-site-verification=abc"]).verdict).toBe("missing");
  });

  it("treats two SPF records as invalid", () => {
    expect(readSpf(["v=spf1 -all", "v=spf1 ~all"]).verdict).toBe("multiple");
  });
});

describe("readDmarc", () => {
  it("reads the policy", () => {
    expect(readDmarc(["v=DMARC1; p=reject; rua=mailto:x@example.com"]).verdict).toBe(
      "reject",
    );
    expect(readDmarc(["v=DMARC1;p=none"]).verdict).toBe("none");
  });

  it("does not confuse sp= with p=", () => {
    expect(readDmarc(["v=DMARC1; sp=reject"]).verdict).toBe("invalid");
  });
});

describe("interpretEmailSpoofing", () => {
  it("is ok with enforced DMARC and a working SPF", () => {
    const result = interpretEmailSpoofing({
      apexTxt: ["v=spf1 include:_spf.google.com ~all"],
      dmarcTxt: ["v=DMARC1; p=quarantine"],
      hasMx: true,
    });
    expect(result.status).toBe("ok");
  });

  it("warns, but does not call it critical, when a domain that receives mail has no DMARC", () => {
    const result = interpretEmailSpoofing({
      apexTxt: ["v=spf1 -all"],
      dmarcTxt: [],
      hasMx: true,
    });
    expect(result.status).toBe("warning");
    expect(result.summary).toContain("no DMARC policy");
  });

  it("only warns when the domain has no mail at all", () => {
    const result = interpretEmailSpoofing({ apexTxt: [], dmarcTxt: [], hasMx: false });
    expect(result.status).toBe("warning");
  });

  it("warns that p=none only monitors", () => {
    const result = interpretEmailSpoofing({
      apexTxt: ["v=spf1 -all"],
      dmarcTxt: ["v=DMARC1; p=none"],
      hasMx: true,
    });
    expect(result.status).toBe("warning");
    expect(result.summary).toContain("p=none");
  });
});

describe("severity", () => {
  it("is critical when SPF deliberately allows every server (+all)", () => {
    const result = interpretEmailSpoofing({
      apexTxt: ["v=spf1 +all"],
      dmarcTxt: [],
      hasMx: true,
    });
    expect(result.status).toBe("critical");
  });
});
