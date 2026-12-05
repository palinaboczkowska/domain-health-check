import { promises as dns } from "node:dns";
import { interpretEmailSpoofing } from "./emailSpoofingInterpreter.js";
import type { CheckResult, DomainChecker } from "./types.js";

/** "No such record" is a normal answer here, not an error. */
async function txtOrEmpty(name: string): Promise<string[]> {
  try {
    const records = await dns.resolveTxt(name);
    return records.map((chunks) => chunks.join(""));
  } catch {
    return [];
  }
}

/** True unless there are no MX records or only a null MX ("MX 0 ."). */
export function acceptsMail(mx: { exchange: string; priority: number }[]): boolean {
  return mx.some((record) => record.exchange !== "" && record.exchange !== ".");
}

export function createEmailSpoofingChecker(): DomainChecker {
  return {
    checkId: "emailSpoofing",
    checkName: "Email Spoofing (SPF/DMARC)",
    async run(domain: string): Promise<CheckResult> {
      const [apexTxt, dmarcTxt, mx] = await Promise.all([
        txtOrEmpty(domain),
        txtOrEmpty(`_dmarc.${domain}`),
        dns.resolveMx(domain).catch(() => []),
      ]);

      return {
        checkId: "emailSpoofing",
        checkName: "Email Spoofing (SPF/DMARC)",
        checkedAt: new Date().toISOString(),
        // "MX 0 ." (null MX, RFC 7505) means "this domain accepts no mail".
        ...interpretEmailSpoofing({ apexTxt, dmarcTxt, hasMx: acceptsMail(mx) }),
      };
    },
  };
}
