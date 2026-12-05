import "dotenv/config";
import pc from "picocolors";
import { createApp } from "./app.js";
import { createDomainHealthService } from "./domainHealthService.js";
import { createJobRunner } from "./jobs.js";
import { createDomainCheckers } from "../checks/checkRegistry.js";
import { createWatchStore } from "../watch/store.js";
import { createWatchRunner } from "../watch/watchRunner.js";
import { createWebhookNotifier } from "../watch/watchService.js";

const port = Number(process.env.PORT ?? 3000);
const timeoutMs = Number(process.env.CHECK_TIMEOUT_MS ?? 5_000);
const intervalHours = Number(process.env.WATCH_INTERVAL_HOURS ?? 0);
const webhook = process.env.ALERT_WEBHOOK_URL;

// Composition root: the only place that knows every concrete piece.
const checkers = createDomainCheckers();
const service = createDomainHealthService(checkers, { timeoutMs });
const store = createWatchStore(process.env.WATCH_DB_PATH ?? "data/watch.db");
const jobs = createJobRunner(service, { checkOrder: checkers.map((c) => c.checkId) });
const runner = createWatchRunner(store, service, {
  notify: webhook ? createWebhookNotifier(webhook) : undefined,
  log: (message) => console.error(pc.red(message)),
});

const app = createApp(service, { store, runner }, jobs);

app.listen(port, () => {
  console.log(pc.green(`domain-health-check listening on http://localhost:${port}`));
  if (intervalHours > 0) {
    console.log(pc.dim(`watching every ${intervalHours} hour(s)`));
    setInterval(() => runner.start(), intervalHours * 60 * 60 * 1000);
  }
});
