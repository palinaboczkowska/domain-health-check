import { describe, expect, it } from "vitest";
import {
  findVersionLeaks,
  interpretSecurityHeaders,
} from "../../src/checks/securityHeadersInterpreter.js";

const ALL_SET = {
  "content-security-policy": "default-src 'self'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

describe("interpretSecurityHeaders", () => {
  it("is ok when all headers are set and no versions leak", () => {
    const result = interpretSecurityHeaders({ ...ALL_SET, server: "cloudflare" });
    expect(result.status).toBe("ok");
    expect(result.details.headersPresent).toBe("4 of 4");
  });

  it("accepts CSP frame-ancestors instead of X-Frame-Options", () => {
    const { "x-frame-options": _unused, ...rest } = ALL_SET;
    const result = interpretSecurityHeaders({
      ...rest,
      "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
    });
    expect(result.status).toBe("ok");
  });

  it("warns, never criticals, when only CSP is missing", () => {
    const { "content-security-policy": _unused, ...rest } = ALL_SET;
    const result = interpretSecurityHeaders(rest);
    expect(result.status).toBe("warning");
    expect(result.details.missing).toContain("Content-Security-Policy");
  });

  it("does not count X-Content-Type-Options unless it is nosniff", () => {
    const result = interpretSecurityHeaders({
      ...ALL_SET,
      "x-content-type-options": "yes",
    });
    expect(result.details.missing).toEqual(["X-Content-Type-Options"]);
  });

  it("warns, never critical, even when versions leak and several headers are missing", () => {
    const result = interpretSecurityHeaders({
      server: "Apache/2.4.29 (Ubuntu)",
      "x-powered-by": "PHP/7.2.1",
    });
    expect(result.status).toBe("warning");
    expect(result.summary).toContain("exposes exact software versions");
  });
});

describe("findVersionLeaks", () => {
  it("flags product names with a version number", () => {
    expect(findVersionLeaks({ server: "nginx/1.18.0" })).toEqual([
      "server: nginx/1.18.0",
    ]);
  });

  it("ignores a bare product name", () => {
    expect(findVersionLeaks({ server: "nginx", "x-powered-by": "Next.js" })).toEqual([]);
  });
});
