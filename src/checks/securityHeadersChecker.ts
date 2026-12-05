import {
  interpretSecurityHeaders,
  type RawSecurityHeaders,
} from "./securityHeadersInterpreter.js";
import type { CheckResult, DomainChecker } from "./types.js";

/** One normal GET of the home page (following redirects, e.g. to www); only headers are read. */
export function createSecurityHeadersChecker(): DomainChecker {
  return {
    checkId: "securityHeaders",
    checkName: "Security Headers",
    async run(domain: string): Promise<CheckResult> {
      let response: Response;
      try {
        response = await fetch(`https://${domain}`, {
          headers: { "User-Agent": "Mozilla/5.0 (domain-health-check)" },
        });
      } catch (error) {
        // No website at all (no address, or nothing listening on 443) is a
        // normal answer for e.g. a mail-only domain, not a failed check.
        const code = (error as { cause?: { code?: string } }).cause?.code;
        if (code === "ENOTFOUND" || code === "ECONNREFUSED") {
          return {
            checkId: "securityHeaders",
            checkName: "Security Headers",
            status: "unavailable",
            summary:
              "No website answers on this domain, so there are no headers to check",
            details: { reason: code },
            checkedAt: new Date().toISOString(),
          };
        }
        throw error;
      }
      // The body is not needed; cancel it so the connection is released.
      await response.body?.cancel();

      const headers: RawSecurityHeaders = {};
      response.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value;
      });

      return {
        checkId: "securityHeaders",
        checkName: "Security Headers",
        checkedAt: new Date().toISOString(),
        ...interpretSecurityHeaders(headers),
      };
    },
  };
}
