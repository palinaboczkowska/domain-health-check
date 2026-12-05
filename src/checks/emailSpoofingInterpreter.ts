import type { EmailSpoofingDetails } from "./details.js";
import type { CheckResult } from "./types.js";

export interface RawEmailAuthInfo {
  /** All TXT strings at the apex (each record's chunks already joined). */
  apexTxt: string[];
  /** All TXT strings at _dmarc.<domain>. */
  dmarcTxt: string[];
  /** Whether the domain has MX records, i.e. whether it receives mail at all. */
  hasMx: boolean;
}

type SpfVerdict = "missing" | "strict" | "soft" | "neutral" | "open" | "multiple";
type DmarcVerdict = "missing" | "none" | "quarantine" | "reject" | "invalid";

export function readSpf(apexTxt: string[]): {
  verdict: SpfVerdict;
  record: string | null;
} {
  const spf = apexTxt.filter((txt) => /^v=spf1(\s|$)/i.test(txt.trim()));
  if (spf.length === 0) return { verdict: "missing", record: null };
  // RFC 7208: more than one SPF record is a permanent error, i.e. no protection.
  if (spf.length > 1) return { verdict: "multiple", record: spf.join(" | ") };
  const record = spf[0]!.trim();
  const all = /([-~?+]?)all\b/i.exec(record);
  const qualifier = all ? all[1] || "+" : "?";
  const verdict: SpfVerdict =
    qualifier === "-"
      ? "strict"
      : qualifier === "~"
        ? "soft"
        : qualifier === "?"
          ? "neutral"
          : "open";
  return { verdict, record };
}

export function readDmarc(dmarcTxt: string[]): {
  verdict: DmarcVerdict;
  record: string | null;
} {
  const dmarc = dmarcTxt.filter((txt) => /^v=DMARC1/i.test(txt.trim()));
  if (dmarc.length === 0) return { verdict: "missing", record: null };
  const record = dmarc[0]!.trim();
  const policy = /(?:^|;)\s*p\s*=\s*(\w+)/i.exec(record)?.[1]?.toLowerCase();
  if (policy === "none" || policy === "quarantine" || policy === "reject") {
    return { verdict: policy, record };
  }
  return { verdict: "invalid", record };
}

/**
 * Can someone send email that looks like it comes from this domain?
 * SPF says which servers may send for the domain; DMARC tells receiving mail
 * servers what to do with mail that fails: nothing (none), spam folder
 * (quarantine) or refuse it (reject). Only public DNS is read.
 */
export function interpretEmailSpoofing(
  raw: RawEmailAuthInfo,
): Omit<CheckResult, "checkId" | "checkName" | "checkedAt"> {
  const spf = readSpf(raw.apexTxt);
  const dmarc = readDmarc(raw.dmarcTxt);
  const details: EmailSpoofingDetails = {
    spf: spf.verdict,
    spfRecord: spf.record,
    dmarcPolicy: dmarc.verdict,
    dmarcRecord: dmarc.record,
    receivesMail: raw.hasMx,
  };

  const dmarcEnforced = dmarc.verdict === "reject" || dmarc.verdict === "quarantine";
  const spfWorks = spf.verdict === "strict" || spf.verdict === "soft";

  if (dmarcEnforced && spfWorks) {
    return {
      status: "ok",
      summary: `Protected against email spoofing (DMARC p=${dmarc.verdict}, SPF set)`,
      details,
    };
  }

  if (
    dmarc.verdict === "missing" ||
    dmarc.verdict === "invalid" ||
    spf.verdict === "open"
  ) {
    const reasons: string[] = [];
    if (dmarc.verdict === "missing") reasons.push("no DMARC policy");
    if (dmarc.verdict === "invalid") reasons.push("DMARC record has no valid policy");
    if (spf.verdict === "missing") reasons.push("no SPF record");
    if (spf.verdict === "open") reasons.push("SPF allows any server (+all)");
    if (spf.verdict === "multiple") reasons.push("more than one SPF record (invalid)");
    return {
      // Critical only when spoofing is wide open on purpose (+all). A missing
      // record is a hardening gap that most small domains have: a warning that
      // still says plainly what is missing.
      status: spf.verdict === "open" ? "critical" : "warning",
      summary: `Anyone can send email in this domain's name: ${reasons.join(", ")}`,
      details,
    };
  }

  const reasons: string[] = [];
  if (dmarc.verdict === "none")
    reasons.push("DMARC only monitors (p=none), spoofed mail is still delivered");
  if (!spfWorks) reasons.push(`SPF is ${spf.verdict}`);
  return {
    status: "warning",
    summary: `Partly protected: ${reasons.join("; ")}`,
    details,
  };
}
