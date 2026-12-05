import type { DomainHealthService } from "../server/domainHealthService.js";
import { compareReports, type Change } from "./diff.js";
import type { WatchStore } from "./store.js";

export interface DomainWatchResult {
  domain: string;
  /** True on the very first run: a baseline, so no changes are reported. */
  baseline: boolean;
  changes: Change[];
}

export type Notifier = (domain: string, alerts: Change[]) => Promise<void>;

export interface WatchServiceOptions {
  notify?: Notifier;
  log?: (message: string) => void;
}

/**
 * Checks every watched domain, compares with its previous run, stores the
 * run and notifies about alerts only. Domains are checked one after another
 * so a long watch list does not hammer DNS or crt.sh.
 */
export async function runWatch(
  store: WatchStore,
  service: DomainHealthService,
  options: WatchServiceOptions = {},
): Promise<DomainWatchResult[]> {
  const results: DomainWatchResult[] = [];
  for (const { domain } of store.listDomains()) {
    const previous = store.lastReport(domain);
    const report = await service.checkDomain(domain);
    const changes = compareReports(previous, report);
    store.saveRun(report, changes);
    results.push({ domain, baseline: previous === null, changes });

    const alerts = changes.filter((change) => change.level === "alert");
    if (alerts.length > 0 && options.notify) {
      try {
        await options.notify(domain, alerts);
      } catch (error) {
        // A broken webhook must not stop the other domains being checked.
        options.log?.(
          `Could not send alert for ${domain}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  return results;
}

/**
 * Posts alerts to a webhook as {"text": "..."}, the format Slack and Teams
 * incoming webhooks accept. Only alerts are sent, never "info".
 */
export function createWebhookNotifier(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Notifier {
  return async (domain, alerts) => {
    const text = [`domain-health-check: ${alerts.length} change(s) on ${domain}`]
      .concat(alerts.map((alert) => `- ${alert.message}`))
      .join("\n");
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`webhook answered HTTP ${response.status}`);
  };
}
