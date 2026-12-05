import {
  CtUnavailableError,
  fetchCertificates,
  type CtClientOptions,
} from "../ct/ctClient.js";
import {
  interpretCertificateTransparency,
  summarizeCertificates,
} from "./ctInterpreter.js";
import type { CheckResult, DomainChecker } from "./types.js";

const CHECK_ID = "certTransparency";
const CHECK_NAME = "Certificate Logs";

export function createCertificateTransparencyChecker(
  options: CtClientOptions = {},
): DomainChecker {
  return {
    checkId: CHECK_ID,
    checkName: CHECK_NAME,
    timeoutMs: 35_000,
    async run(domain: string): Promise<CheckResult> {
      const checkedAt = new Date().toISOString();
      try {
        const lookup = await fetchCertificates(domain, {
          timeoutMs: 15_000,
          ...options,
        });
        return {
          checkId: CHECK_ID,
          checkName: CHECK_NAME,
          checkedAt,
          ...interpretCertificateTransparency({
            ...summarizeCertificates(lookup.entries, domain, new Date()),
            source: lookup.source,
          }),
        };
      } catch (error) {
        if (!(error instanceof CtUnavailableError)) throw error;
        // A free outside service being down is not a finding about the domain.
        return {
          checkId: CHECK_ID,
          checkName: CHECK_NAME,
          checkedAt,
          status: "unavailable",
          summary:
            "The public certificate logs (Cert Spotter, crt.sh) did not answer. Try again later",
          details: { reason: error.message },
        };
      }
    },
  };
}
