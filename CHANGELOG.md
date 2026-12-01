# Changelog

All notable changes to `mcp-ship-check` are recorded here. This project aims to
follow semantic versioning.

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
