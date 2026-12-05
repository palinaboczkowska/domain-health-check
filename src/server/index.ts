import "dotenv/config";
import pc from "picocolors";
import { createApp } from "./app.js";
import { createDomainHealthService } from "./domainHealthService.js";
import { createDomainCheckers } from "../checks/checkRegistry.js";
import { createWatchStore } from "../watch/store.js";
import {
  createWebhookNotifier,
  runWatch,
  type DomainWatchResult,
} from "../watch/watchService.js";

const port = Number(process.env.PORT ?? 3000);
const timeoutMs = Number(process.env.CHECK_TIMEOUT_MS ?? 5_000);
const intervalHours = Number(process.env.WATCH_INTERVAL_HOURS ?? 0);
const webhook = process.env.ALERT_WEBHOOK_URL;

const service = createDomainHealthService(createDomainCheckers(), { timeoutMs });
const store = createWatchStore(process.env.WATCH_DB_PATH ?? "data/watch.db");

let running = false;
/** Returns null instead of starting a second, overlapping run. */
async function runNow(): Promise<DomainWatchResult[] | null> {
  if (running) return null;
  running = true;
  try {
    const results = await runWatch(store, service, {
      notify: webhook ? createWebhookNotifier(webhook) : undefined,
      log: (message) => console.error(pc.red(message)),
    });
    const alerts = results.flatMap((r) => r.changes).filter((c) => c.level === "alert");
    console.log(
      pc.dim(`watch run: ${results.length} domain(s), ${alerts.length} alert(s)`),
    );
    return results;
  } finally {
    running = false;
  }
}

const app = createApp(service, { store, runNow });

app.listen(port, () => {
  console.log(pc.green(`domain-health-check listening on http://localhost:${port}`));
  if (intervalHours > 0) {
    console.log(pc.dim(`watching every ${intervalHours} hour(s)`));
    setInterval(() => void runNow(), intervalHours * 60 * 60 * 1000);
  }
});
