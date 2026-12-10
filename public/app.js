const form = document.getElementById("check-form");
const input = document.getElementById("domain-input");
const button = document.getElementById("check-button");
const status = document.getElementById("status");
const grid = document.getElementById("check-grid");

function setStatus(text, variant) {
  status.textContent = text;
  status.className = variant ?? "";
}

function setLoading(isLoading) {
  button.disabled = isLoading;
  button.innerHTML = "";
  const label = document.createElement("span");
  label.className = "button-label";
  if (isLoading) {
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    label.textContent = "Checking...";
    button.append(spinner, label);
  } else {
    label.textContent = "Check";
    button.append(label);
  }
}

function showSkeleton() {
  grid.innerHTML = "";
  // First draw, before the job says how many checks there are.
  for (let i = 0; i < 9; i += 1) {
    const li = document.createElement("li");
    li.className = "loading-card";
    grid.appendChild(li);
  }
}

function renderCheckCard(check) {
  const li = document.createElement("li");
  li.className = "check-card";

  const header = document.createElement("div");
  header.className = "check-card__header";

  const name = document.createElement("span");
  name.className = "check-name";
  name.textContent = check.checkName;

  const pill = document.createElement("span");
  pill.className = `status-pill status-${check.status}`;
  pill.textContent = check.status;

  header.append(name, pill);

  const summary = document.createElement("p");
  summary.className = "check-summary";
  summary.textContent = check.summary;

  li.append(header, summary);

  if (check.checkId === "registration" && check.details.registrar) {
    const extra = document.createElement("p");
    extra.className = "check-extra";
    extra.textContent = `Registrar: ${check.details.registrar}`;
    li.append(extra);
  }

  // Security findings: show what is behind the summary, one line each.
  // Lists arrive as arrays; long ones are shortened for display only.
  const list = (value, max = 25) => {
    if (!Array.isArray(value)) return value;
    if (value.length === 0) return null;
    const shown = value.slice(0, max).join(", ");
    return value.length > max ? `${shown} (+${value.length - max} more)` : shown;
  };
  const d = check.details;
  const findings = {
    securityHeaders: [
      ["Missing", list(d.missing)],
      ["Risk", Array.isArray(d.risks) ? d.risks.join("; ") || null : d.risks],
      ["Exposed versions", list(d.versionLeaks)],
    ],
    certTransparency: [
      ["Subdomains", list(d.subdomains)],
      ["Issued by", list(d.issuers)],
    ],
    emailSpoofing: [
      ["DMARC", d.dmarcRecord],
      ["SPF", d.spfRecord],
    ],
    lookalikes: Array.isArray(d.explained) ? d.explained.map((line) => ["", line]) : [],
  }[check.checkId];
  const lines = [];
  for (const [label, value] of findings ?? []) {
    if (!value) continue;
    const line = document.createElement("p");
    line.className = "check-extra";
    line.textContent = label ? `${label}: ${value}` : value;
    lines.push(line);
  }
  // Long lists: show the first few lines and fold the rest behind a button.
  const visible = 3;
  lines.forEach((line, i) => {
    if (i >= visible) line.hidden = true;
    li.append(line);
  });
  if (lines.length > visible) {
    const hiddenCount = lines.length - visible;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "show-more";
    toggle.textContent = `+ Show ${hiddenCount} more`;
    toggle.addEventListener("click", () => {
      const expand = lines[visible].hidden;
      lines.slice(visible).forEach((line) => (line.hidden = !expand));
      toggle.textContent = expand ? "Show less" : `+ Show ${hiddenCount} more`;
    });
    li.append(toggle);
  }
  return li;
}

function renderWebsiteCard(check, registrar) {
  const li = renderCheckCard(check);
  li.classList.add("check-card--wide");
  if (check.status === "ok") {
    const name = li.querySelector(".check-name");
    name.textContent = check.details.siteName || check.details.title || "Website";
    const meta = document.createElement("p");
    meta.className = "check-extra";
    const parts = [];
    if (check.details.title && check.details.title !== name.textContent)
      parts.push(check.details.title);
    if (registrar) parts.push(`Registrar: ${registrar}`);
    if (check.details.language) parts.push(`Language: ${check.details.language}`);
    meta.textContent = parts.join(" · ");
    if (parts.length > 0) li.append(meta);
  }
  return li;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One fixed slot per check, in the same order every time (website first).
 * Polling only fills a slot the first time its check is done; nothing that
 * is already on screen is redrawn, so the page does not flicker or jump.
 */
let slots = null;

function prepareSlots(job) {
  grid.innerHTML = "";
  slots = new Map();
  // Website first (full width), look-alikes last: its list can grow when expanded.
  const rank = (id) => (id === "website" ? -1 : id === "lookalikes" ? 1 : 0);
  const order = [...job.checkOrder].sort((a, b) => rank(a) - rank(b));
  for (const checkId of order) {
    const li = document.createElement("li");
    li.className = checkId === "website" ? "loading-card check-card--wide" : "loading-card";
    grid.appendChild(li);
    slots.set(checkId, { li, filled: false });
  }
}

function fillSlots(job) {
  if (!slots) prepareSlots(job);
  const registrar = job.checks.find((c) => c.checkId === "registration")?.details
    ?.registrar;
  for (const check of job.checks) {
    const slot = slots.get(check.checkId);
    if (!slot || slot.filled) continue;
    const card =
      check.checkId === "website"
        ? renderWebsiteCard(check, registrar)
        : renderCheckCard(check);
    if (check.checkId === "website" && registrar) card.dataset.registrar = "1";
    slot.li.replaceWith(card);
    slots.set(check.checkId, { li: card, filled: true });
  }
  // The registrar arrives with its own check; add it to the website card once known.
  const website = slots.get("website");
  if (website?.filled && registrar && !website.li.dataset.registrar) {
    const websiteCheck = job.checks.find((c) => c.checkId === "website");
    const card = renderWebsiteCard(websiteCheck, registrar);
    card.dataset.registrar = "1";
    website.li.replaceWith(card);
    slots.set("website", { li: card, filled: true });
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const domain = input.value.trim();
  if (!domain) return;

  setLoading(true);
  setStatus(`Checking ${domain}...`);
  showSkeleton();
  slots = null;

  try {
    // Start the check in the background, then ask for progress: the slowest
    // check can take 45 seconds, and the page fills in as checks finish.
    const response = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain }),
    });
    const started = await response.json();
    if (!response.ok) {
      grid.innerHTML = "";
      setStatus(started.error ?? "Something went wrong.", "error");
      return;
    }

    for (;;) {
      await sleep(800);
      const poll = await fetch(`/api/jobs/${started.id}`);
      if (!poll.ok) throw new Error("job lost");
      const job = await poll.json();
      fillSlots(job);
      if (job.status === "done") {
        setStatus(`Checked ${job.domain}`);
        break;
      }
      setStatus(`Checking ${job.domain}... ${job.checks.length} of ${job.total} done`);
    }
  } catch {
    grid.innerHTML = "";
    setStatus("Network error. Please try again.", "error");
  } finally {
    setLoading(false);
  }
});

// ---- Watch list ----------------------------------------------------------

const watchForm = document.getElementById("watch-form");
const watchInput = document.getElementById("watch-input");
const watchList = document.getElementById("watch-list");
const watchStatus = document.getElementById("watch-status");
const watchRun = document.getElementById("watch-run");

function setWatchStatus(text, variant) {
  watchStatus.textContent = text;
  watchStatus.className = variant ?? "";
}

function worstStatus(statuses) {
  const order = ["critical", "warning", "ok"];
  for (const s of order) if (statuses.some((x) => x.status === s)) return s;
  return "unknown";
}

function renderChanges(container, changes) {
  for (const change of changes) {
    const p = document.createElement("p");
    p.className = `watch-change watch-change--${change.level}`;
    p.textContent = `${change.level === "alert" ? "Alert" : "Info"}: ${change.message}`;
    container.append(p);
  }
}

async function showHistory(domain, container) {
  container.textContent = "Loading history...";
  const response = await fetch(`/api/watch/${encodeURIComponent(domain)}/history`);
  const data = await response.json();
  container.textContent = "";
  if (data.runs.length === 0) {
    container.textContent = "Not checked yet. Press Run now.";
    return;
  }
  for (const run of data.runs) {
    const row = document.createElement("div");
    row.className = "watch-run";
    const when = document.createElement("p");
    when.className = "check-extra";
    const pill = worstStatus(run.statuses);
    when.textContent = `${new Date(run.checkedAt).toLocaleString()} · worst status: ${pill}`;
    row.append(when);
    if (run.changes.length === 0) {
      const none = document.createElement("p");
      none.className = "check-extra";
      none.textContent = "No changes";
      row.append(none);
    }
    renderChanges(row, run.changes);
    container.append(row);
  }
}

function renderWatchItem(item) {
  const li = document.createElement("li");
  li.className = "check-card watch-item";

  const header = document.createElement("div");
  header.className = "check-card__header";
  const name = document.createElement("span");
  name.className = "check-name";
  name.textContent = item.domain;
  const pill = document.createElement("span");
  const status = item.statuses.length ? worstStatus(item.statuses) : "unavailable";
  pill.className = `status-pill status-${status}`;
  pill.textContent = item.statuses.length ? status : "not run";
  header.append(name, pill);

  const meta = document.createElement("p");
  meta.className = "check-extra";
  meta.textContent = item.lastCheckedAt
    ? `Last checked ${new Date(item.lastCheckedAt).toLocaleString()}`
    : "Not checked yet";

  const actions = document.createElement("div");
  actions.className = "watch-actions";
  const historyButton = document.createElement("button");
  historyButton.type = "button";
  historyButton.className = "secondary";
  historyButton.textContent = "History";
  const removeButton = document.createElement("button");
  removeButton.type = "button";
  removeButton.className = "secondary";
  removeButton.textContent = "Stop watching";
  actions.append(historyButton, removeButton);

  const history = document.createElement("div");
  history.className = "watch-history";

  li.append(header, meta);

  // Say which checks are behind the overall status, worst first.
  const order = { critical: 0, warning: 1 };
  const flagged = item.statuses
    .filter((s) => s.status === "critical" || s.status === "warning")
    .sort((a, b) => order[a.status] - order[b.status]);
  for (const s of flagged) {
    const line = document.createElement("p");
    line.className = `watch-finding watch-finding--${s.status}`;
    line.textContent = `${s.checkName}: ${s.summary}`;
    li.append(line);
  }

  renderChanges(li, item.lastChanges);
  li.append(actions, history);

  historyButton.addEventListener("click", () => {
    if (history.childElementCount > 0 || history.textContent) {
      history.textContent = "";
      return;
    }
    showHistory(item.domain, history).catch(() => {
      history.textContent = "Could not load history.";
    });
  });
  removeButton.addEventListener("click", async () => {
    await fetch(`/api/watch/${encodeURIComponent(item.domain)}`, { method: "DELETE" });
    await loadWatchList();
  });
  return li;
}

async function loadWatchList() {
  const response = await fetch("/api/watch");
  if (!response.ok) return;
  const data = await response.json();
  watchList.innerHTML = "";
  if (data.domains.length === 0) {
    setWatchStatus("No domains watched yet.");
    return;
  }
  for (const item of data.domains) watchList.append(renderWatchItem(item));
}

watchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const domain = watchInput.value.trim();
  if (!domain) return;
  const response = await fetch("/api/watch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ domain }),
  });
  const data = await response.json();
  if (!response.ok) {
    setWatchStatus(data.error ?? "Could not add domain.", "error");
    return;
  }
  watchInput.value = "";
  setWatchStatus(
    data.added ? `Watching ${data.domain}` : `${data.domain} is already watched`,
  );
  await loadWatchList();
});

function describeRun(state) {
  if (state.error) return `Run failed: ${state.error}`;
  const results = state.results ?? [];
  const alerts = results.flatMap((r) => r.changes).filter((c) => c.level === "alert");
  const baselines = results.filter((r) => r.baseline).length;
  return (
    `Checked ${results.length} domain(s): ${alerts.length} alert(s)` +
    (baselines ? `, ${baselines} first run(s) saved as baseline` : "")
  );
}

/** A watch run takes minutes: start it in the background and follow it. */
async function followWatchRun() {
  watchRun.disabled = true;
  try {
    for (;;) {
      const state = await (await fetch("/api/watch/run")).json();
      if (!state.running) {
        setWatchStatus(describeRun(state), state.error ? "error" : undefined);
        await loadWatchList();
        return;
      }
      const since = Math.round((Date.now() - Date.parse(state.startedAt)) / 1000);
      setWatchStatus(`Checking all watched domains... ${since} s`);
      await sleep(2000);
    }
  } catch {
    setWatchStatus("Network error. Please try again.", "error");
  } finally {
    watchRun.disabled = false;
  }
}

watchRun.addEventListener("click", async () => {
  const response = await fetch("/api/watch/run", { method: "POST" });
  if (!response.ok && response.status !== 409) {
    setWatchStatus("Could not start the run.", "error");
    return;
  }
  await followWatchRun();
});

// If a run is already going (scheduler, another tab), show it.
fetch("/api/watch/run")
  .then((r) => r.json())
  .then((state) => (state.running ? followWatchRun() : undefined))
  .catch(() => {});

loadWatchList().catch(() => {});
