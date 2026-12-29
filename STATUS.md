# Status: mcp-ship-check

Last updated: 2026-12-29. Update this file in the same pull request as any change.

## Live now
- **`main` is 0.11.0.** 150 tests pass. `dist/` is committed and matches a build of the source.
- **Release:** installed from GitHub; not on npm by choice. Merging to `main` is the release (`npx github:bot2botlabs/mcp-ship-check`, and the GitHub Action at `@main`).
- **Languages read:** JavaScript, TypeScript and Python.
- **Rule families:** `exec`, `fs`, `upload`, `ssrf`, `code`, `transport`, `readonly`, `authz`, `supply`. See `README.md` and `CHANGELOG.md`.

## Open
- **Other languages (Go, Rust, C#, Java/Kotlin):** not read. A Go pilot of two transport rules was measured outside this repo and was not accurate enough to ship. No Go code is here. Decision pending.
- **Priority tags, misses so far:** 1. A requested audit on 2026-12-08 confirmed a finding the tags had put in `review` (fixed in 0.10.4). `review` is not a skip list.
- **Priority tags, out-of-sample record so far:** one scan of 496 servers; 1 confirmed finding, tagged high; 12 high leads of 70, of which 11 were not findings. One finding is too few to judge the tags. All 14 `low` leads of that scan were read: none was a finding; one was mis-tagged (fixed in 0.10.2). Keep recording per batch.
- **orjson rule:** drop it once orjson publishes a fixed release (none as of 2026-12-29).
- **Backlog, not started:** a path guard credited by name although its check is wrong (prefix match with no separator); auth middleware registered on a path the MCP route does not use; more deserialization shapes; skills pushed by a server.

## Recently landed
- 2026-12-29 · 0.11.0 · Five approved rules (download-and-run scripts and Windows autostart, agent hooks, argument injection, orjson, look-alike SDK names) and five known gaps (SymPy, DuckDB external access, bind defaults, echoed Origin, auth behind an environment flag), plus template injection. On the 768-server set: 60 risky findings added, none removed, 395 to 398 servers flagged · Actions A-2026-1203-01, A-2026-1204-01, A-2026-1207-01, A-2026-1213-01, A-2026-1222-02 · Claude
- 2026-12-08 · 0.10.4 · Priority tags: a credential header the server writes to its own outgoing request no longer counts as a caller credential. Found on a confirmed finding that was tagged `review`, the first one seen outside `high`. On the 759-server set 2 servers move from review to high; no finding added or removed · Claude
- 2026-12-08 · 0.10.3 · Two false positives fixed, found by reading two widely used servers by hand: a token's issuer or type compared with `===` (`authz`), and a path wrapped in a named guard call at the call site (`fs`). On the 759-server set: 2 of 5,831 risky findings removed, none added, same 336 servers flagged · Claude
- 2026-12-08 · 0.10.2 · Priority tags see a secret declared in a pydantic settings class or a zod env schema. Found by reading every `low` lead of one scan: 13 of 14 were rightly low, 1 held a wallet key the scanner had not seen (not a finding)
- 2026-12-08 · 0.10.1 · Priority tags: a vendor's own hosted server (hosted `https://…/mcp` address in the README, no self-hosting steps) is tagged review instead of high; caller credentials read through a header helper are recognised. High group: 16 down to 12 of 70 on the first scan the tags were not designed on (its one confirmed finding stays high); 24 down to 17 of 141 on the scan they were designed on (all seven confirmed servers stay high). Most vendor-style servers also document self-hosting, so the check moves only a few
- 2026-12-08 · 0.10.0 · Triage aids: every risky `transport` finding is tagged with whose credential is at stake and a priority (high, review, low); the project's own security notes are quoted; per-caller-credential servers and tooling-path shapes become notes. On the calibration set: 6,095 risky findings down to 5,813, none added. The priority tags were designed on one scan's leads and are not yet tested on new servers
- 2026-12-08 · 0.9.10 · Three false-positive fixes from a 2,758-server scan: `listen(sock)` on a Unix socket, `yaml.load` on a ruamel.yaml instance, and a project loader named `…Safe…Loader`. No finding changed on the calibration set; the three source servers now scan clean for those shapes
- 2026-12-08 · 0.9.9 · Four false-positive fixes: auth found in an imported module (transport), Python apps only used in-process, pathlib `is_relative_to` guard (fs), list membership on redirect URIs (authz), prose SQL in descriptions (sql). On 759 cloned servers: 6,179 risky findings down to 6,126 (53 fewer across 44 servers, none added) · PR #16, measured in this release
- 2026-11-30 · 0.9.8 · A loopback-only Host/Origin check no longer excuses an all-interfaces bind (JS/TS). No finding changed on 759 cloned servers
- 2026-11-28 · 0.9.7 · Python transport rules tightened (any `"*"` in `allow_origins`; a 401 counts as auth only next to a credential check). No finding changed on 759 cloned servers · PR #11
- 2026-11-28 · 0.9.6 · Python transport rules: DNS-rebinding protection switched off, CORS open to every origin · PR #10
- 2026-11-26 · Recall tests for two published MCP CVE shapes; no scanner change
- 2026-11-25 · 0.9.3 to 0.9.5 · Host/Origin check must gate the response; `authz` family

## Options, not planned
- **Publish to npm.** It would give a shorter `npx mcp-ship-check` and download counts. It needs an npm account to own the name and a publish step after every release, or the two copies drift. Decided 2026-11-28: skip for now. Do not publish, and do not treat "not on npm" as pending work.

## How changes are made
One branch and one pull request per week. Measure a rule change on the calibration set before and after, and report how many findings changed. Version bump, `CHANGELOG.md`, `README.md` and a rebuilt `dist/` go in the same pull request.
