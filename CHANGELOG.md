# Changelog

All notable changes to `mcp-ship-check` are recorded here. This project aims to
follow semantic versioning.

## 0.11.0 - 2026-12-29
**Upgrading with `sinks --strict`:** the new checks can fail a build that passed on 0.10.4. Run `sinks`
without `--strict` first and read what is new, or stay on 0.10.4 until you have. Without `--strict` the
new findings are warnings and the command still exits `0`.

### Added
- **`supply`**, a new family: files that run or are resolved before the server starts.
  - An install, setup or start script (or a `package.json` lifecycle script) that **downloads a
    program and runs it**. A script that checks a hash or signature, or uses the usual address of a
    common developer tool, is a note. Help text and comments are not read as commands.
  - A script that **registers itself to start with Windows** (Run key, per-user COM/CLSID).
  - A **committed agent or editor hook** (`.claude`, `.gemini`, `.cursor`, `.codex`, a VS Code task that
    runs on folder open) that downloads and runs something, or runs an encoded payload.
  - A direct dependency on **orjson**, which has critical flaws and no fixed release (checked 2026-12-29).
  - A dependency **one or two letters off** `@modelcontextprotocol/*` or `chrome-devtools-mcp`.
- `exec`: **argument injection**. A bare tool argument in an argument list, with no `--` before it and no
  check for a leading `-`, can be read as an option by the program. A value that follows an option is a note.
- `code`: SymPy **`parse_expr` / `sympify`** on a tool argument, and a **template whose text** comes from a
  tool argument (Jinja2, lodash, EJS, Pug, Nunjucks, doT).
- `sql`: a caller's own query run on **DuckDB** when nothing in the project sets
  `enable_external_access = false`. A read-only connection does not stop a query from reading files.
- `transport`: a bind host that is all interfaces **by default** (`HOST || '0.0.0.0'`, a named constant,
  a parameter default, `--host` in argparse, a settings field), and hand-written CORS that **sends the
  caller's Origin back** without comparing it.
### Changed
- `transport`: authentication that only runs when an environment flag is set (`REQUIRE_AUTH === 'true'`)
  no longer counts as authentication.

### Measured
On a 768-server calibration set: 7,158 risky findings become 7,215. 57 are added, none is removed, and
398 servers are flagged instead of 395. 43 of the 57 are bind defaults and echoed origins. The other 14
were read by hand, and so was a sample of the 43. That reading found a false alarm, fixed before release:
a server's own loopback default now wins over another file's `0.0.0.0`. The scan takes the same time as
0.10.4. The look-alike-name, agent-hook, `orjson` and template rules had no risky hit on the set, so they
are covered by tests only.

## 0.10.4 - 2026-12-08
### Fixed
- `transport` priority tags: **a credential header the server writes to its own outgoing request
  is no longer read as a caller credential** (`config.headers['Authorization'] = \`Bearer ${token}\``).
  Before, such a server was tagged `review` ("a caller credential is read here, but the server
  also holds …") when it reads nothing from the caller; it is now `high`.

### Measured
Found on a confirmed finding that had been tagged `review`: the first confirmed finding seen
outside `high`. On a 759-server calibration set 2 servers move from `review` to `high`
(11 to 13 of 58 tagged), and no risky finding is added or removed.

## 0.10.3 - 2026-12-08
### Fixed
- `authz`: a comparison of a token's **issuer, type, URL, expiry or similar attribute** is no
  longer reported as a secret compared without constant time (`tokenIssuer !== config.issuer`).
  Comparing the secret itself still warns.
- `fs`: a path that is **passed through a guard call at the call site** is no longer reported
  (`readFile(safePath(args.path))`), also when the guard is imported from another file. The
  guard is judged by its name only (`safe…Path`, `safe_join`, `assertWithinRoot`,
  `validatePath` and similar), and the finding says so. `resolvePath(x)` is not a guard.

### Measured
Both came from reading two widely used servers by hand. On a 759-server calibration set, 2 of
5,831 risky findings are removed (both `authz`, both a token-version comparison), none is added,
and the same 336 servers have a risky finding.

## 0.10.2 - 2026-12-08
### Fixed
- `transport` priority tags: a secret **declared in a settings class or env schema** now counts
  as a server-held credential: a pydantic `BaseSettings` field such as `agent_private_key: str`,
  or a zod entry such as `MODEL_API_KEY: z.string()`. Before, only a secret read from the
  environment by name was seen, so such a server could be tagged `low` ("no credential seen").

### Measured
Found by reading all 14 `low` leads of a 496-server scan: 13 were public-data servers with no
secret, and 1 held a wallet key through a settings class. It was not a finding, but the tag
was wrong; it is now `high`. On the scan the tags were designed on, the high group goes from
17 to 19 of 141 and all seven confirmed servers stay high.

## 0.10.1 - 2026-12-08
### Changed
- `transport` priority tags: **a vendor's own hosted server is tagged `review`, not `high`.** When
  the server holds a secret and reads no per-caller credential, but the README gives a hosted
  `https://…/mcp` address and no steps for running HTTP mode yourself (no `--http` flag,
  `TRANSPORT=http`, `start:http` script, docker command, "self-host" section, or a Dockerfile
  that starts it), the tag says so and names the address. `claude mcp add --transport http …`
  is a client instruction and does not count as a self-hosting step. A README that documents
  both a hosted address and self-hosting keeps `high`.
- A caller credential read through a helper (`header('authorization')`,
  `getHeader(req, 'x-api-key')`) is now recognised.

### Measured
- First scan the tags were not designed on (496 servers, 70 with a risky transport finding,
  every high lead read by hand): 0.10.0 tagged 16 high; 0.10.1 tags 12, and the one confirmed
  finding of that scan stays high.
- On the scan the tags were designed on (141 servers): the high group goes from 24 to 17, and
  all seven servers behind its five confirmed findings stay high.
- Calibration set: two more findings become per-caller notes; nothing is added.
- **What did not work as hoped:** most servers that looked like "the vendor's own service" also
  document self-hosting, so this check moves only a few of them. Those need reading.

## 0.10.0 - 2026-12-08
Triage aids, from reading every lead of a 2,758-server scan. Nothing new is detected; the
same findings are ranked and annotated so the ones that matter are read first.

### Added
- `transport`: **whose credential is at stake.** Every risky transport finding now ends with a
  tag that says what an anonymous caller would be acting with, and a priority:
  - `priority: high`: the server holds a secret (an environment variable such as `ACME_API_KEY`,
    or a credential from its command line or options table) and no per-caller credential is
    read; or a caller's header is used with a fallback to the server's own secret
    (`req.headers['x-key'] || process.env.API_KEY`); or a generated serve file falls back to
    command-line credentials unless `--disable-static-auth` is passed.
  - `priority: review`: a caller credential is read somewhere in the project and the server
    also holds a secret; or no credential is seen but the tools reach the local machine or a
    database.
  - `priority: low`: no credential is seen and no tool runs commands, touches files or queries
    a database (the shape of a public-data server).
  Gate and signing secrets (`MCP_AUTH_TOKEN`, `JWT_SECRET`, `ADMIN_…`) do not count as a
  server-held credential. The level of the finding does not change with the priority.
- `transport`: **the project's own security notes.** When a risky transport finding exists, the
  scan reads `SECURITY.md` and `README.md` at the root and quotes up to three lines that talk
  about the endpoint being unauthenticated, local-only or for a trusted network. Read them
  before treating the finding as undisclosed.

### Changed
- `transport`: a finding in a file that reads **each caller's own credential** from the request
  (`Authorization`, `x-…-key`), with no server-side fallback and no optional-token gate, and in
  a project that holds no server secret, is reported as a note instead of a risky finding. This
  is the hosted, multi-tenant shape.
- `exec`, `code`, `sql`, `fs`, `upload`, `ssrf`: a risky shape in a **tooling path** (`cli/`,
  `bin/`, `setup/`, `venv/`, `site-packages/`, `samples/`, `demo/`, `devtools/`, `testdata/`,
  `infra/`, `migrations/`, and files named `cli`, `setup`, `install`, `upgrade`, `build`,
  `seed`, or `*.config.*`) is reported as a note, unless the file defines a tool or is imported
  by a file that does. `tools/` is not a tooling path: servers keep their tool handlers there.

### Measured
- On the 141 servers of the 2,758-server scan that had a risky transport finding, with every
  lead already read by hand: 24 are tagged high, 103 review, 12 low, and 2 become notes. All
  seven servers behind the five confirmed findings are in the high group. **The tags were
  designed on this set, so this shows they fit it, not how they do on new servers.**
- On the 759-server calibration set (758 compared): risky findings go from 6,095 to 5,813.
  280 move to tooling-path notes (185 `sql`, 84 `exec`, 11 `fs`) and 2 `transport` findings
  become per-caller notes; none is added. Of the seven servers there with a confirmed finding
  and a risky transport finding, 2 are tagged high and 5 review; none is low. Review is
  therefore not a skip list: only low is.

## 0.9.10 - 2026-12-08
### Fixed
Three false positives found while reading the results of a 2,758-server scan.
- `transport`: **`listen(sock)` on a Unix socket.** A `listen` call whose first argument is a
  variable or call named for a socket or pipe path (`sock`, `socketPath()`, `SOCKET_PATH`,
  `pipeName`, …) is a Unix socket or named pipe, not a network bind. It was reported as
  "no bind host, all interfaces". Literal paths and `{ path }` were already handled. A name
  that could be a port (`socketPort`) is still treated as a network bind.
- `code`: **ruamel.yaml.** In a file that builds `yaml = YAML()` from `ruamel.yaml`,
  `yaml.load(...)` is the round-trip loader and is safe. It is still reported when the
  instance is built with `typ="unsafe"`.
- `code`: **a project's own safe loader.** `yaml.load(x, Loader=_ModelSafeLoader)` and other
  loaders named `…Safe…Loader` are treated like `SafeLoader`. A name containing `Unsafe` is not.

### Measured
On the 759-server calibration set (758 compared; one timed out in both runs' harness), risky
findings are unchanged at 6,106: none removed, none added. The three servers the false
positives came from now report no risky `code` or `transport` finding.

## 0.9.9 - 2026-12-08
### Fixed
Four false-positive shapes, all confirmed by hand in a scan of 201 servers.
- `transport` family: **auth that lives in another module.** For the file that builds the
  MCP transport or calls `listen()`, the scanner now follows local relative imports (depth
  1 to 2). It credits authentication when a guard rejects a request that has no credential
  and is wired onto the MCP route. Rejecting means a 401/403 or a raise next to a
  credential read. Wired means mounted with `app.use` / `add_middleware`, used as a
  decorator or `Depends`, or called with the request. An SDK auth provider or verifier also
  counts (`AuthSettings`, `token_verifier=`, `auth_server_provider=`, `FastMCP(auth=...)`,
  `requireBearerAuth`). The finding becomes `ok` and names where the auth was found
  (`file:line`). This covers open CORS, a missing DNS-rebinding flag, and all-interfaces
  binds (`listen` / `uvicorn.run(host="0.0.0.0")` / `FastMCP(host="0.0.0.0")`). Shapes
  recognised: an Express app built by an imported `buildApp()` that mounts the guard; a
  same-file verifier such as `verifyToken(req)` followed by a 401; a Starlette middleware
  class imported from another module; FastMCP configured with an auth provider in an
  imported settings module; an imported decorator that raises on a missing key.
  Not credited: middleware that only logs, a guard behind an env flag
  (`if (process.env.X) app.use(guard)`), a guard that waves the request through when no
  credential is configured, and a guard mounted on a different route than the MCP endpoint
  (`app.use('/admin', guard)`).
- `transport` family, Python: an MCP app that is only used in-process is reported as a
  note, not a network exposure. In-process means no `uvicorn` / `serve()` /
  `run(transport=...)` listener in its own file, in a module that imports it (depth 1 to
  2), or in a deploy file (`Procfile`, `Dockerfile`, `*.toml`, `*.sh`, ...) that names
  the module.
- `fs` family, Python: `target.is_relative_to(base)` after `.resolve()`, and
  `.resolve(strict=True)`, now count as a resolve-and-containment guard.
- `authz` family: `client.redirectUris.includes(uri)` checks membership in a list
  (an exact match), so it is no longer reported as a prefix or substring check. A
  receiver named as a collection, or declared as an array or `Set`, counts as a list
  when the method is `includes` / `indexOf`. String tests still warn
  (`redirectUri.startsWith(allowed)`, `redirectUri.includes("example.com")`). A string
  allowlist that "includes" the redirect URI is now also flagged.
- `sql` family: concatenated prose that mentions SQL words is no longer reported as a
  query. This covers the value of a `description` / `title` / `summary` / `help` key or
  of a zod `.describe(...)`, and a bare keyword list (`"SELECT / FROM / WHERE"`).
  Concatenated and f-string queries still warn.
- Not yet measured on the calibration set.

### Measured
On the 759-server calibration set, risky findings went from 6,179 (0.9.8) to 6,126: 53 fewer (25 `transport`, 23 `authz`, 3 `sql`, 2 `fs`) across 44 servers, and none added. 24 of the 25 `transport` changes are now reported as `ok` with the place the auth was found.

## [0.9.8] - 2026-11-30
### Fixed
- `transport` family, JS/TS: a Host or Origin check that only accepts loopback names
  (`localhost`, `127.0.0.1`) no longer excuses a listener on every interface. Those
  headers are set by the caller, so a remote machine can send `Host: localhost` and
  pass. The check still earns its credit against browser DNS rebinding. An
  operator-configured allowlist, or authentication, keeps the earlier behaviour.
  Recognised forms: a comparison with a loopback literal, an inline list, a named
  list made only of loopback names, and `allowedHosts` / `allowedOrigins` set to them.
- Recall fixtures for this class in TypeScript and Python (the Python shape was
  already flagged through its `0.0.0.0` bind).
- Measured before and after on 759 cloned servers: 6,608 findings both times, none
  added or removed. Four servers there bind every interface and are credited for a
  Host check; each was read by hand and none is this class (all authenticate or use
  a configured allowlist).

## [0.9.7] - 2026-11-28
### Fixed
- `transport` family, Python (review of the 0.9.6 rules; no change to JS/TS):
  - A `"*"` entry anywhere in an `allow_origins` list or tuple now counts as open
    CORS (`["https://app.example.com", "*"]`). Before, only a list that was exactly
    `["*"]` matched.
  - A 401 reply counts as authentication only within ~200 characters of a
    credential read (`authorization`, `x-api-key`, `api_key`, `token`, `bearer`,
    `secret`, …). A bare `status_code=401` elsewhere in the file, such as an
    upstream error passed through, no longer silences an open-CORS finding.
  - Source comment mislabelled the 0.9.6 rules "v2.8", which already names the
    0.6.0 rule set; corrected.
- Measured before and after on 759 cloned servers: 6,608 findings both times, no
  finding added or removed.

## [0.9.6] - 2026-11-28
### Added
- `transport` family, Python: the two browser-reachability rules the JS/TS side
  already had. (1) `TransportSecuritySettings(enable_dns_rebinding_protection=False)`
  on an MCP HTTP server — a page on any site the user visits can reach the server
  through DNS rebinding. (2) `CORSMiddleware` with `allow_origins=["*"]` (or an
  `allow_origin_regex` of `.*`) — any website can call the server and read its
  replies. Both are gated to Python files that stand up an MCP HTTP transport, and
  both drop to a hardening note / no finding when the file authenticates every
  request. Protection set to `True` is reported as ok.

## [0.9.5] - 2026-11-25
### Added
- `authz` family (follow-on to v0.9.4): (4) an OAuth **scope literal set to a
  wildcard** (`scope: '*'`, `scopes: ['read','*']`); (5) a **secret/token
  compared with a non-constant-time `===`/`==`** against a secret store or
  expected value (e.g. `apiKey === process.env.X`, `token == os.environ[...]`) —
  suggests `crypto.timingSafeEqual` / `hmac.compare_digest`. Suppressed when the
  file already uses a constant-time compare; presence checks (`=== undefined`/
  `null`) and specific scopes do not flag.

## [0.9.4] - 2026-11-25
### Added
- `authz` family (credential hygiene, low severity — review signals tied to the
  token-abuse threat): (1) a token minted with no expiry (`jwt.sign`/`SignJWT`/
  `jwt.encode` with no `expiresIn`/`exp`/`setExpirationTime` in the file),
  (2) a `redirect_uri` validated by prefix/substring (`startsWith`/`includes`)
  instead of an exact allowlist, (3) a wildcard (`'*'`) entry in an
  allowed-origins/redirects list literal. Suppressed when an expiry is set or the
  redirect is matched against an exact allowlist.

## [0.9.3] - 2026-11-25
### Fixed
- `sinks` transport: a Host/Origin check is now credited only when it actually
  **gates** the response — a strong guard token (`enableDnsRebindingProtection`,
  `validate/checkHost()`, `allowedHosts`/`allowedOrigins`) or a host/origin value
  within ~120 chars of a 401/403/forbidden denial. A bare `req.headers.host` read
  that only selects a value (e.g. `host.includes('localhost') ? urlA : urlB`) no
  longer downgrades a `0.0.0.0`-bind finding (false negative found on
  letoribo/mcp-graphql-enhanced; a 404 does not count as a gate).

## [0.9.2] - 2026-11-24
### Fixed
- `sinks` transport: credit auth middleware applied to a route
  (`app.post("/mcp", authenticateToken, …)`) and common auth libraries
  (`passport.authenticate`, `express-jwt`, `jwtVerify`, Clerk) in the
  `authenticates()` check. An authenticated MCP route now reports a
  DNS-rebinding exposure as an "ok, dead-ends at auth" note instead of a false
  warning. Kept narrow: a server with no such middleware still warns, and an
  all-interfaces (`0.0.0.0`) bind still warns even when auth is present, since
  authentication does not undo LAN exposure.

## [0.9.1] - 2026-11-24
### Fixed
- Reduced false positives in the `upload` (file-upload / web-shell) and
  WebSocket transport checks, with added scope fixtures.

## [0.9.0] - 2026-11-23
### Added
- `upload` family: unrestricted file upload / web shell (ATT&CK T1505.003) — a
  write sink whose name/extension comes from tool input with no allowlist.
- `transport` WebSocket check: a WebSocket MCP transport that accepts upgrades
  with no Host/Origin validation (cross-site WebSocket hijacking;
  cf. CVE-2026-59950).
### Included from 0.8.0 / 0.7.1
- `0.8.0`: the `upload` family groundwork.
- `0.7.1`: correct reading of object-form `listen({ host, port })` and Unix
  socket bind shapes.
