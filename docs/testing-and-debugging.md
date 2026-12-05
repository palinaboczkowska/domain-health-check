# Testing and debugging

## How it is tested

| Layer                           | What                                                                                                                                                                                                     | Why                                                                                          |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Pure interpreters**           | Every check is split into a part that fetches data and a pure function that interprets it. The interpreters are tested against saved **real** responses (RDAP, WHOIS, crt.sh, Cert Spotter, home pages). | Repeatable and offline. A test can't fail because a website changed today.                   |
| **Fakes for the outside world** | A fake DNS resolver (timeouts, NXDOMAIN, flaky names), a fake network for the certificate logs (502, 429, HTML instead of JSON, timeouts), a fake domain-health service for watch runs, a fake webhook.  | The hard cases (services down, rate limits, slow DNS) can be produced on demand, every time. |
| **Database**                    | The SQLite store runs in memory, plus one test with a real file that is closed and reopened.                                                                                                             | Proves history survives a restart.                                                           |
| **HTTP API**                    | The real Express app on a random port, called with `fetch`.                                                                                                                                              | Status codes and validation as a client sees them (201/200/204/400/404/409).                 |
| **Change detection**            | Table-style tests per rule, including "never alarm on unavailable/unknown".                                                                                                                              | False alarms are the main risk of a monitor.                                                 |
| **Live check in CI**            | Daily GitHub Actions run against real domains.                                                                                                                                                           | Catches the world changing (an API moving, a TLD changing format).                           |
| **Manual live tests**           | `npm run watch -- run` several times in a row against real domains, and the dashboard in a browser.                                                                                                      | Found all four bugs below. Unit tests alone found none of them.                              |

Rules followed: dates in tests are fixed (`now` is passed in), so tests don't
start failing as time passes; no test needs the network; each bug fixed got a
test that reproduces it first.

## Bugs found by live testing

### 1. Long-registered look-alikes reported as "newly registered"

- **Symptom:** second watch run for iana.org alerted "New look-alike domain registered: iaa.org, iaan.org".
- **Investigation:** `dig` showed both had been registered for a long time. Stored run 1 lacked them. Asking DNS one at a time always worked.
- **Cause:** 16 parallel lookups with one try caused DNS timeouts, and the code treated _every_ error as "not registered" (`.catch(() => [])`).
- **Fix:** only `ENOTFOUND`/`ENODATA` mean "not registered"; other errors are retried once, then recorded as "could not check". The diff turns "could not check -> registered" into info, not an alert. Concurrency lowered to 8.
- **Tests:** a fake resolver that times out (once, and always); diff tests with `couldNotCheck`.

### 2. crt.sh answering 429 Too Many Requests

- **Symptom:** certificate cards `unavailable` with "HTTP 429".
- **Cause:** the certificate check and the look-alike check asked crt.sh at the same time, up to 7 requests per domain.
- **Fix:** one shared queue (one request at a time, with a gap), a single polite retry after 429, fewer look-alike lookups.
- **Tests:** `Throttle` runs tasks one at a time with a gap and survives failures; 429 is retried exactly once; 502 is not retried.

### 3. crt.sh down for long stretches

- **Symptom:** 502s and timeouts for every domain, even when asking politely.
- **Fix:** Cert Spotter as the first source and crt.sh as fallback. The card still says `unavailable`, never a guess, when both fail, and records which source answered.
- **Tests:** fallback order, error messages naming both failures.

### 4. Alerts caused by switching source

- **Symptom:** svt.se alerted "CA not seen before" and listed 22 "new" subdomains.
- **Cause:** run 1 came from Cert Spotter (147 subdomains, first page only), run 2 from crt.sh (421), and they were compared as if they were the same. Also, only the 25 names shown on the card were compared, not the full list.
- **Fix:** compare only when the same source answered both times; store and compare the full list; summarize many new names in one line.
- **Tests:** source switch gives one info line; full list compared; 12 new names give one line.

### Also found while building

- **Vite and `node:sqlite`:** every test file using the store failed to load ("Failed to load url sqlite"). `node:sqlite` only exists with the `node:` prefix and Vite strips it. Loaded through Node's own `require` instead.
- **A test cleaning up twice:** webhook tests created no database, but the shared `afterEach` closed the previous test's database again ("database is not open"). The bug was in the test, not the code.
- **A wrong assumption in a test:** "drops expired certificates" failed because Cert Spotter only returns unexpired ones. The test now uses a fixed later date.
- **A domain without a website** showed `unknown` (an error) in Security Headers. Now `unavailable`, which is the truth.

### 5. A look-alike's old certificate reported as "new"
- **Symptom:** "Look-alike domain got a new certificate: iana.io" on the second run, but iana.io's certificate was already there before.
- **Cause:** in the first run the certificate logs did not answer for the look-alikes (quota used up), so "no answer" was stored the same way as "no fresh certificate". Same class of bug as #1: unknown treated as "no".
- **Fix:** each run stores which look-alikes' certificates were actually read (`certificatesChecked`). A fresh certificate is an alert only if the previous run read that look-alike and found nothing fresh, or the look-alike is newly registered. Otherwise it is info.
- **Tests:** unknown before gives info; checked before gives an alert; a newly registered look-alike with a certificate still alerts.

### 6. "May be yours" because both use Cloudflare
- **Symptom:** when look-alikes were first explained per domain, defenty.com was labelled "may be yours" for defentry.com, because both use Cloudflare for DNS. A manual check showed different Cloudflare name servers (`ali`/`doug` vs `cesar`/`hadlee`) and different mail (Google vs GoDaddy).
- **Cause:** "same provider" was treated as evidence of the same owner. Cloudflare, Google and AWS are used by millions of companies. A second bug: AWS name servers span several TLDs (`awsdns-38.com`, `awsdns-26.net`), so the provider changed depending on which server DNS listed first.
- **Fix:** only identical name servers count as "very likely yours" (Cloudflare gives each account its own pair). A shared big provider is mentioned, with "which many companies do". Providers are compared by name without TLD or shard number and shown readably (Cloudflare, Amazon Route 53, GoDaddy).
- **Tests:** the defentry.com/defenty.com case, identical name servers in any order, shared mail provider, own mail server, AWS across TLDs.

## Design change: typed result details
Lists used to be stored as comma-separated text in `details` and split again by the watch diff. That coupling caused bug #4's second half (only the 25 subdomains shown on the card were compared). Lists are now real arrays, and the four checks that are compared over time have their own detail types in `src/checks/details.ts`, used by both the interpreters and `src/watch/diff.ts`. Changing a field is a compile error in both places. Runs stored as text before the change are still read (`listOf`), and a run against a copy of the real watch database gave no false alarms between old and new runs.

## Design change: background jobs
A check used to run while the HTTP request waited, up to 45 seconds for the slowest check (look-alike domains). Now `POST /api/jobs` answers `202` in about 0.06 s with a job id, the service reports each check as soon as it finishes (`onResult`), and the page asks `GET /api/jobs/:id` about once a second and fills in the cards one by one. At most 5 jobs run at once (`429` otherwise, to protect DNS and the free certificate-log services); finished jobs are kept in memory for 10 minutes. `POST /api/check` still answers synchronously for the CLI and the CI live check.

Watch runs work the same way: `POST /api/watch/run` starts a run in the background (`202`, or `409` if one is already running) and `GET /api/watch/run` reports progress and the last results. The interval scheduler and the button share one `WatchRunner`, so they can never overlap.

Tests: progress callback order, a broken callback not losing results, partial and finished job states, the running-jobs limit, job expiry with a fake clock, the HTTP status codes (202/400/404/429), and the watch run's 202/409/finished states, all with checks that finish only when the test says so.

### 7. The page flickered while checks were running
- **Symptom:** with background jobs, the whole result grid blinked about once a second until all cards were done, and cards jumped around.
- **Cause:** every poll cleared the grid and redrew all cards, in the order checks happened to finish.
- **Fix:** each job carries `checkOrder`; the page creates one fixed slot per check and fills a slot only the first time its check is done. Nothing already on screen is redrawn.
- **Verified in the browser:** a MutationObserver during a full svt.se check counted 0 finished cards removed, and a card marked early was still the same element at the end.

### 8. Look-alike card "unknown" when the certificate logs were slow
- **Symptom:** checking defentry.com in the browser, the Look-alike Domains card said "Could not complete this check", although the same check worked a minute later.
- **Cause:** the optional certificate lookups for look-alikes went through the free certificate services. When those were slow or rate-limited, the lookups (with fallback and a polite retry) could take longer than the whole card's 45-second timeout, and the DNS results, finished long before, were thrown away with it.
- **Fix:** the certificate lookups get their own 12-second budget. Whatever has not answered by then stays unknown (never a false "no"), and answers are collected and applied once, so a late answer cannot change a result already returned.
- **Tests:** a certificate service that never answers still gives the DNS results in under 2 seconds; answers within the budget are used. Live: defentry.com three times in a row, 17–25 seconds, card shown every time.
