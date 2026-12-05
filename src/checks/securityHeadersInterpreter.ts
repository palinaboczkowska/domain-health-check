import type { CheckResult } from "./types.js";

/** Lower-cased header name -> value, exactly as the home page sent them. */
export type RawSecurityHeaders = Record<string, string>;

interface HeaderRule {
  header: string;
  label: string;
  /** What an attacker can do when it is missing, in one plain sentence. */
  risk: string;
  isPresent(headers: RawSecurityHeaders): boolean;
}

const RULES: HeaderRule[] = [
  {
    header: "content-security-policy",
    label: "Content-Security-Policy",
    risk: "injected scripts (XSS) are not restricted",
    isPresent: (h) => Boolean(h["content-security-policy"]),
  },
  {
    header: "x-frame-options",
    label: "Clickjacking protection",
    risk: "the site can be framed by another site (clickjacking)",
    // CSP frame-ancestors is the modern replacement for X-Frame-Options.
    isPresent: (h) =>
      Boolean(h["x-frame-options"]) ||
      /frame-ancestors/i.test(h["content-security-policy"] ?? ""),
  },
  {
    header: "x-content-type-options",
    label: "X-Content-Type-Options",
    risk: "browsers may guess file types (MIME sniffing)",
    isPresent: (h) => (h["x-content-type-options"] ?? "").toLowerCase() === "nosniff",
  },
  {
    header: "referrer-policy",
    label: "Referrer-Policy",
    risk: "full URLs can leak to other sites",
    isPresent: (h) => Boolean(h["referrer-policy"]),
  },
];

/**
 * A header that announces exact software versions (e.g. "Apache/2.4.29" or
 * "PHP/7.2.1") tells an attacker which known vulnerabilities to try. A bare
 * product name with no version ("cloudflare", "nginx") is not flagged.
 */
export function findVersionLeaks(headers: RawSecurityHeaders): string[] {
  const leaks: string[] = [];
  for (const name of [
    "server",
    "x-powered-by",
    "x-aspnet-version",
    "x-aspnetmvc-version",
  ]) {
    const value = headers[name];
    if (value && /\d+\.\d+/.test(value)) {
      leaks.push(`${name}: ${value}`);
    }
  }
  return leaks;
}

/**
 * Passive only: reads the response headers any browser already receives.
 * Nothing is probed, guessed or sent beyond a normal page request.
 */
export function interpretSecurityHeaders(
  headers: RawSecurityHeaders,
): Omit<CheckResult, "checkId" | "checkName" | "checkedAt"> {
  const missing = RULES.filter((rule) => !rule.isPresent(headers));
  const versionLeaks = findVersionLeaks(headers);
  const present = RULES.length - missing.length;

  const details = {
    headersPresent: `${present} of ${RULES.length}`,
    missing: missing.map((rule) => rule.label).join(", ") || null,
    risks: missing.map((rule) => rule.risk).join("; ") || null,
    versionLeaks: versionLeaks.join(", ") || null,
  };

  if (missing.length === 0 && versionLeaks.length === 0) {
    return {
      status: "ok",
      summary:
        "All four browser security headers are set, and no software versions are exposed",
      details,
    };
  }

  // Missing CSP alone is extremely common; it is a warning, never critical.
  // Exposed versions combined with several missing headers is the weakest posture.
  const status = versionLeaks.length > 0 && missing.length >= 2 ? "critical" : "warning";
  const parts: string[] = [];
  if (missing.length > 0)
    parts.push(`${missing.length} of ${RULES.length} security headers missing`);
  if (versionLeaks.length > 0) parts.push("exposes exact software versions");

  return { status, summary: capitalize(parts.join(" and ")), details };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
