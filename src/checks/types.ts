export type CheckStatus = "ok" | "warning" | "critical" | "unavailable" | "unknown";

/** Lists are real arrays (not comma-separated text), so code that compares runs can rely on them. */
export type DetailValue = string | number | boolean | null | string[];

export interface CheckResult {
  checkId: string;
  checkName: string;
  status: CheckStatus;
  summary: string;
  details: Record<string, DetailValue>;
  checkedAt: string;
  /** Present only for "unknown" — an unexpected failure, not a structural non-check. */
  error?: string;
}

export interface DomainHealthReport {
  domain: string;
  checkedAt: string;
  checks: CheckResult[];
}

/**
 * Something that can check one aspect of a domain's health. `run` is allowed
 * to throw for genuine, unexpected failures — the orchestrator
 * (domainHealthService.ts) is what maps those to "unknown", exactly once,
 * not each checker individually.
 */
export interface DomainChecker {
  readonly checkId: string;
  readonly checkName: string;
  /** Overrides the service's default per-check timeout (e.g. checks that make many DNS lookups). */
  readonly timeoutMs?: number;
  run(domain: string): Promise<CheckResult>;
}
