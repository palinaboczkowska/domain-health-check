#!/usr/bin/env node
import "dotenv/config";
import pc from "picocolors";
import { createDomainCheckers } from "./checks/checkRegistry.js";
import { createDomainHealthService } from "./server/domainHealthService.js";
import { parseDomain } from "./validation/domainSchema.js";
import { createWatchStore } from "./watch/store.js";
import { createWebhookNotifier, runWatch } from "./watch/watchService.js";

const USAGE = `Usage:
  npm run watch -- add <domain>      start watching a domain
  npm run watch -- remove <domain>   stop watching it
  npm run watch -- list              show watched domains
  npm run watch -- run               check all watched domains now (use from cron)
  npm run watch -- history <domain>  show earlier runs and what changed`;

async function main(): Promise<void> {
  const [command, arg] = process.argv.slice(2);
  const store = createWatchStore(process.env.WATCH_DB_PATH ?? "data/watch.db");
  try {
    switch (command) {
      case "add": {
        const domain = parseDomain(arg);
        console.log(
          store.addDomain(domain) ? `Watching ${domain}` : `${domain} is already watched`,
        );
        break;
      }
      case "remove": {
        const domain = parseDomain(arg);
        console.log(
          store.removeDomain(domain)
            ? `Stopped watching ${domain}`
            : `${domain} was not watched`,
        );
        break;
      }
      case "list": {
        const domains = store.listDomains();
        if (domains.length === 0) console.log("No domains watched yet.");
        for (const d of domains)
          console.log(`${d.domain}  ${pc.dim(`since ${d.addedAt.slice(0, 10)}`)}`);
        break;
      }
      case "run": {
        const webhook = process.env.ALERT_WEBHOOK_URL;
        const service = createDomainHealthService(createDomainCheckers());
        const results = await runWatch(store, service, {
          notify: webhook ? createWebhookNotifier(webhook) : undefined,
          log: (message) => console.error(pc.red(message)),
        });
        if (results.length === 0)
          console.log(
            "No domains watched yet. Add one with: npm run watch -- add <domain>",
          );
        let alerts = 0;
        for (const r of results) {
          if (r.baseline) {
            console.log(
              `${pc.cyan("BASELINE")} ${r.domain} ${pc.dim("(first run, nothing to compare with)")}`,
            );
          } else if (r.changes.length === 0) {
            console.log(`${pc.green("NO CHANGE")} ${r.domain}`);
          }
          for (const c of r.changes) {
            if (c.level === "alert") alerts += 1;
            console.log(
              `${c.level === "alert" ? pc.red("ALERT    ") : pc.blue("INFO     ")} ${r.domain}: ${c.message}`,
            );
          }
        }
        // Non-zero exit when something needs attention, so cron/CI can react.
        if (alerts > 0) process.exitCode = 2;
        break;
      }
      case "history": {
        const domain = parseDomain(arg);
        for (const run of store.history(domain)) {
          const statuses = run.report.checks
            .map((c) => `${c.checkId}:${c.status}`)
            .join(" ");
          console.log(`${pc.bold(run.checkedAt)}  ${pc.dim(statuses)}`);
          for (const c of run.changes)
            console.log(
              `   ${c.level === "alert" ? pc.red("ALERT") : pc.blue("INFO ")} ${c.message}`,
            );
        }
        break;
      }
      default:
        console.log(USAGE);
        if (command) process.exitCode = 1;
    }
  } finally {
    store.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
