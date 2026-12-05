import { describe, expect, it } from "vitest";
import {
  MAX_CANDIDATES,
  generateLookalikes,
  interpretLookalikes,
} from "../../src/checks/lookalikeInterpreter.js";

describe("generateLookalikes", () => {
  const variants = generateLookalikes("google.se");

  it("includes the classic phishing variants", () => {
    expect(variants).toContain("g00gle.se".replace("00", "0o")); // one swapped o
    expect(variants).toContain("gogle.se"); // missing letter
    expect(variants).toContain("gooogle.se"); // doubled letter
    expect(variants).toContain("goolge.se"); // swapped neighbours
    expect(variants).toContain("goog1e.se"); // l -> 1
    expect(variants).toContain("google.com"); // other TLD
  });

  it("never includes the domain itself", () => {
    expect(variants).not.toContain("google.se");
  });

  it("handles multi-character swaps", () => {
    expect(generateLookalikes("modern.se")).toContain("rnodern.se");
  });

  it("only produces valid hostnames and stays within the limit", () => {
    for (const v of generateLookalikes("defentry.se")) {
      expect(v).toMatch(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.[a-z]+$/);
    }
    expect(
      generateLookalikes("averyveryverylongdomainname.com").length,
    ).toBeLessThanOrEqual(MAX_CANDIDATES);
  });

  it("is deterministic", () => {
    expect(generateLookalikes("defentry.se")).toEqual(generateLookalikes("defentry.se"));
  });
});

describe("interpretLookalikes", () => {
  it("is ok when nothing is registered", () => {
    expect(interpretLookalikes({ checked: 40, registered: [] }).status).toBe("ok");
  });

  it("stays ok when registered look-alikes cannot receive email", () => {
    const result = interpretLookalikes({
      checked: 40,
      registered: [{ domain: "example.net", hasWebsite: true, receivesMail: false }],
    });
    expect(result.status).toBe("ok");
  });

  it("warns, but does not cry wolf, when a look-alike can receive email", () => {
    const result = interpretLookalikes({
      checked: 40,
      registered: [{ domain: "examp1e.com", hasWebsite: false, receivesMail: true }],
    });
    expect(result.status).toBe("warning");
    expect(result.details.canReceiveMail).toBe("examp1e.com");
  });
});
