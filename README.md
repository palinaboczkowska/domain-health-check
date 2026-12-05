# domain-health-check

Type in a domain, get an open-data sanity check before doing business with
that company: domain registration/expiry, TLS certificate health, DNS
presence, basic HTTP security posture, browser security headers, email
spoofing protection (SPF/DMARC), registered look-alike domains, and a short summary of the website
itself (its own title, description and language). **No API keys, ever.**

## Why this exists

I built it for myself. My former freelance web clients still write to ask
when their domain needs renewing and paying for next year. Instead of
logging in at the registrar and looking up credentials, I run this locally,
type the domain and see the expiry date, the registrar, the certificate and
the site's own description in one view.

More generally, checking whether a domain is about to expire, whether its certificate is
healthy, or whether it even resolves is a real, quick due-diligence step
before trusting a company you haven't worked with before. This tool
automates that check using nothing but open data and protocol-level checks —
no signup, no key, no cost.

## How it works

```mermaid
flowchart TD
    UI[Browser] -->|POST /api/check {domain}| API[Express route]
    API --> VAL[domainSchema: validate/normalize]
    VAL --> SVC[domainHealthService]
    SVC --> BATCH[Promise.allSettled over 4 checkers]
    BATCH --> REG[registrationChecker: IANA bootstrap + RDAP, WHOIS for .se/.nu]
    BATCH --> CERT[certificateChecker: tls.connect]
    BATCH --> DNS[dnsChecker: dns/promises]
    BATCH --> HTTP[httpSecurityChecker: fetch]
    REG & CERT & DNS & HTTP --> RESULT[CheckResult x4]
    RESULT --> SVC --> API --> UI
```

Full write-up: [`docs/architecture.md`](./docs/architecture.md) ·
[`docs/graceful-degradation-design.md`](./docs/graceful-degradation-design.md)

## Security checks (passive only)

Three checks look at a domain the way an attacker would start: from the outside,
using only what is already public. Nothing is probed, guessed or attacked.
Active vulnerability scanning of someone else's site needs the owner's
permission, so this tool deliberately stays passive.

| Check                          | What it reads                                                                                                   | What it answers                                                                                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Security Headers**           | The response headers of one normal page request                                                                 | Are Content-Security-Policy, clickjacking protection, `X-Content-Type-Options: nosniff` and Referrer-Policy set? Does `Server` or `X-Powered-By` announce exact software versions an attacker could look up? |
| **Email Spoofing (SPF/DMARC)** | Public DNS TXT records                                                                                          | Can someone send email that looks like it comes from this domain? `p=none` is reported as monitoring only, and a domain without mail gets a softer warning.                                                  |
| **Look-alike Domains**         | DNS lookups of ~40–80 generated variants (`0` for `o`, missing or doubled letters, swapped letters, other TLDs) | Which typo domains are registered, and which of them can receive email, the thing phishing and invoice fraud need.                                                                                           |

A registered look-alike is not proof of an attack: companies often register
their own typos, so the tool only warns and says "check who owns them",
instead of raising a false alarm.

## Architecture in one paragraph

A functional core with adapters around it. Each check is split into a
checker that fetches data (DNS, TLS, HTTP, certificate logs) and a pure
interpreter that decides what it means, tested against saved real responses.
All checks implement one `DomainChecker` interface, so a new check is a new
file plus one line in `checkRegistry.ts`. The service runs them in parallel
with a timeout each and never throws: one failing check becomes `unknown`
without affecting the others. Result details are typed (`src/checks/details.ts`)
and shared with the watch diff. The web page starts checks as background jobs
(`POST /api/jobs`) and fills in the cards as they finish.

## Watch mode: domain monitoring over time

A one-off check is a snapshot. Watch mode checks a list of domains on a
schedule, stores every run in SQLite (Node's built-in `node:sqlite`, no native
dependency) and compares each run with the previous one. **You only hear about
changes**, and only real ones:

- a new look-alike domain is registered, can now receive email, or just got a certificate
- DMARC is weakened (e.g. `reject` -> `none`)
- a security header disappears, or the server starts exposing a software version
- a certificate is issued by a CA never seen before for the domain
- any check gets worse (e.g. certificate `ok` -> `warning` 30 days before expiry)

Built not to cry wolf:

- The first run is a **baseline**: no alerts.
- `unavailable`/`unknown` mean "could not look", so they are never compared.
- A look-alike whose DNS lookup timed out last time is "confirmed", not "new".
- Certificate-log results are only compared when the **same source** answered.
- Improvements and new subdomains are `info`; only `alert`s are sent to the webhook.

```bash
npm run watch -- add example.com
npm run watch -- run          # exit code 2 when there are alerts (for cron/CI)
npm run watch -- history example.com
```

Or in the dashboard's **Watch list**. Schedule it with cron
(`0 7 * * * cd /path && npm run watch -- run`), or set `WATCH_INTERVAL_HOURS`
while the server runs. Set `ALERT_WEBHOOK_URL` to post alerts to a Slack or
Teams incoming webhook.

### Certificate Transparency

Every publicly trusted certificate is published in public CT logs. The
**Certificate Logs** check lists a domain's public subdomains and which CAs
issue its certificates, and the look-alike check flags look-alikes that got a
certificate in the last 30 days (often just before a phishing site goes live).
Sources, both free and keyless: **Cert Spotter** first (fast, ~10 anonymous
queries), **crt.sh** as fallback (no strict quota, but often 502/429/timeouts).
All requests go through one polite queue; when both fail the card says
`unavailable`.

Limitations: Cert Spotter's anonymous API returns the first page only, so it
can list fewer subdomains than crt.sh; that is why the two are never compared
with each other.

See [`docs/testing-and-debugging.md`](./docs/testing-and-debugging.md) for how
this is tested and the eight real bugs live testing found.

## The honest limitation, front and center

**Domain registration data isn't available for every TLD.** Sweden's own
`.se` isn't in IANA's official RDAP registry — checked live before writing
any code, not assumed. For `.se` and `.nu` the tool falls back to the Swedish
Internet Foundation's own WHOIS server (port 43) and reads the `expires:`
line. For other unlisted TLDs, like `.io`, it doesn't guess at an unofficial
endpoint: the registration card shows a plain, neutral "unavailable", while
the other three checks (certificate, DNS, HTTP security) still work. See
[`docs/graceful-degradation-design.md`](./docs/graceful-degradation-design.md)
for the full reasoning.

## Status

- [x] Session 1 — normalized model, four pure interpreters (tested against
      real captured API responses), resilient orchestration service
- [x] Session 2 — real checkers, CLI, Express API, frontend. Verified live
      end to end, including the `.se` graceful-degradation case
- [x] Session 3 — docs, CI (including a daily live check against real domains),
      and this GitHub repo

## Quickstart

Genuinely free, always:

```bash
npm install
npm test                 # 175 tests, fully offline, no network needed
npm run cli -- nike.com    # real, live checks printed to the terminal
npm run cli -- <a .se domain>   # registration via the .se WHOIS fallback
npm run cli -- <a .io domain>   # see the graceful "unavailable" case live
npm run dev                # starts the real dashboard on :3000
```

## Development

```bash
npm run lint
npm run typecheck
npm run build
npm test
```

CI (`.github/workflows/ci.yml`) runs a deterministic `lint-typecheck-test` job
on every push/PR, plus a `live-check` job against real domains (one `.com`,
one `.se` via WHOIS, one `.io`) — genuinely free, so it runs on every push, daily on schedule, and
on manual dispatch. Unlike a job that depends on one vendor's uptime, this
one depends on general internet infrastructure (DNS, TLS, IANA's bootstrap
file), so it's safe to run often.

## Known limitations

- Domain registration data is only available for TLDs listed in IANA's
  official RDAP bootstrap, plus `.se` and `.nu` via WHOIS. Others, like
  `.io`, show "unavailable". See
  [`docs/graceful-degradation-design.md`](./docs/graceful-degradation-design.md).
- HTTP security and certificate checks only look at the bare apex domain, not
  `www.<domain>` — a site serving HTTPS only on `www` will show as
  unreachable at the apex.
- Node's DNS module can't distinguish "domain doesn't exist" from "domain
  exists but has no records of this type" — NS resolution is used as the
  "does this domain exist" signal to work around that ambiguity.
- `npm audit` reports a few transitive advisories from `vitest`'s dev
  toolchain (`vite`, `esbuild`) — dev-only, not shipped, not reachable here.

## License

MIT — see [LICENSE](./LICENSE).
