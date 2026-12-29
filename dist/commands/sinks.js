import { readdir, readFile } from 'node:fs/promises';
import { join, relative, extname, sep, posix } from 'node:path';
import { message } from '../project.js';
import { finish, unavailable } from '../report.js';
import { supply } from './supply.js';
// node_modules/build output plus non-runtime trees (scripts, docs, examples,
// browser extensions, benchmarks) that are not the shipped MCP tool handlers.
const SKIP_DIRS = new Set([
    'node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', '__pycache__', '.git',
    'scripts', 'script', 'docs', 'doc', 'examples', 'example', 'extension', 'e2e',
    'benchmark', 'benchmarks', 'bench', 'fixtures', 'research', 'eval', 'evals', 'ingest', 'tooling',
]);
const JS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']);
const PY = new Set(['.py']);
const MAX_FILES = 4000;
const MAX_BYTES = 512 * 1024;
const BOUND = 4000;
const isTest = (p) => /(^|[\\/])tests?[\\/]|\.test\.|\.spec\.|(^|[\\/])test_[^\\/]*\.py$|_test\.py$/.test(p);
/**
 * Static "Safe Sinks" scan of a server's own source. Deterministic, offline,
 * never executes anything. It flags the SHAPE of a risky sink (an argument
 * flowing into process execution, the filesystem, or a SQL string in an unsafe
 * form) so a human can review it — a targeting aid, never a vulnerability
 * verdict. Default severity is `warn`; `--strict` promotes risky shapes to
 * `error`.
 *
 * v2 precision: `exec` only matches functions actually bound to child_process
 * (never RegExp `.exec`); `sql` requires a SQL *statement shape* with
 * interpolation (not a lone keyword or `.join(`); non-runtime trees are
 * skipped; `fs` flags only externally-derived paths (not homedir/env/const
 * config reads).
 *
 * v2.6: adds a 4th sink family, `transport` — flags an MCP HTTP server that
 * stands up `StreamableHTTPServerTransport` without `enableDnsRebindingProtection:
 * true`, or binds its listener to all interfaces (no host / callback-as-host /
 * `0.0.0.0`), or passes `host="0.0.0.0"` to `uvicorn.run`/`mcp.run` in Python.
 * Gated to files that actually construct an MCP HTTP transport, for near-zero
 * false positives.
 *
 * v2.8 (0.6.0), measured on 627 cloned servers before release:
 * (1) "The file authenticates callers" now needs evidence of a check on the
 * INCOMING request (reading the Authorization / x-api-key request header, an
 * SDK auth middleware, a 401 reply). A mention of "authorization" or "bearer"
 * no longer counts: most API-wrapper servers only send such a header upstream.
 * This tightens the wildcard-CORS rule shipped in 0.5.0, which missed servers
 * for that reason.
 * (2) With that evidence in the same file, a StreamableHTTPServerTransport
 * built without enableDnsRebindingProtection is a hardening note, not a risky
 * finding: a rebinding page cannot present the credential. Optional auth
 * (a token that is only checked when configured) is not detected; the note
 * says to confirm every route is behind the check.
 * (3) sql: a read-only SELECT whose interpolations are all table names
 * (after FROM/JOIN) or in the column list is a note, not a risky finding.
 * Interpolation in a value or predicate position, and any interpolation in a
 * statement that writes or changes schema, stays risky.
 *
 * v2.9 (0.7.0): a 5th family, `ssrf` — an outbound HTTP request whose URL is
 * taken from the tool call or request, with no allowlist or private-address
 * check in the file. Fixed-base URLs are not flagged.
 *
 * v2.7: (1) `exec` matching already excludes a member-access call (`db.exec(`,
 * `regex.exec(`) via a `(?<![.\w$])` lookbehind, so a child_process binding in
 * scope no longer turns a DuckDB/RegExp `.exec` into a finding; the namespace
 * form (`cp.exec(`) is still flagged by its own matcher. (2) the Python
 * `transport` check now also inspects `FastMCP(host=...)` and recognises a host
 * bound to `0.0.0.0`/`::` via an `os.getenv(..., "0.0.0.0")` default fallback,
 * not just a direct literal.
 */
// ── 0.10.0: triage aids learned from a 2,758-server scan ────────────────────
// (1) Tooling paths. A shell call in a build script, CLI, installer, virtualenv or sample is
// not something an MCP caller can reach. Those shapes are reported as notes, unless the file
// itself defines a tool or is imported by one.
const TOOLING_PATH = /(?:^|\/)(?:cli|bin|cicd|ci|setup|venv|\.venv|site-packages|video|demo|demos|samples?|devtools|testdata|testkit|experiments?|tutorials?|__mocks__|mocks?|infra|migrations?|seeds?|plugins?\/raycast)(?:\/)|(?:^|\/)(?:cli|setup|install|postinstall|preinstall|upgrade|self-upgrade|build|seed|register-desktop)(?:[-.][\w-]+)?\.(?:[cm]?[jt]s|py)$|\.config\.[cm]?[jt]s$/i;
const TOOLING_FAMILIES = new Set(['exec', 'code', 'sql', 'fs', 'upload', 'ssrf']);
const NO_CRED_TAG = ' [credential: none seen in the source]';
// Families that touch the machine or a database the server runs next to.
const LOCAL_REACH = new Set(['exec', 'code', 'fs', 'upload', 'sql', 'readonly']);
// (2) Whose credential? An open HTTP endpoint matters most when every caller acts with a
// secret the SERVER holds. It matters least when each caller must send their own.
const SERVER_SECRET = /\bprocess\s*\.\s*env\s*(?:\.\s*|\[\s*['"`])([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CONNECTION_STRING|DATABASE_URL|DB_URL|DSN|CREDENTIALS?)[A-Z0-9_]*)|\b(?:os\s*\.\s*)?(?:environ(?:\s*\.\s*get)?\s*[\[(]|getenv\s*\()\s*['"]([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CONNECTION_STRING|DATABASE_URL|DB_URL|DSN|CREDENTIALS?)[A-Z0-9_]*)['"]/;
// Names that are about the server's own gate or signing, not a credential spent on the caller's behalf.
const GATE_SECRET_NAME = /(?:^|_)(?:MCP|HTTP|AUTH|ADMIN|INTERNAL|SESSION|SIGNING|WEBHOOK|JWT|OAUTH|STATS|REGISTER|ORIGIN|CSRF|COOKIE)_|_(?:ENFORCEMENT|PUBLIC_KEY)$|^(?:AUTH|MCP)_/;
// A credential the operator passes on the command line or in an options table (`--api-key`,
// `pass: { type: 'string' }`, `add_argument("--token")`), which never shows up as an env read.
const CLI_SECRET = /(?:\.option\s*\(\s*|add_argument\s*\(\s*|click\s*\.\s*option\s*\(\s*)['"`]-{0,2}([\w-]*(?:pass(?:word)?|token|secret|api-?key|apikey|credential)[\w-]*)['"`]|(?:^|[\s,{])['"`]?((?:[\w-]*[-_])?(?:pass(?:word)?|token|secret|api[-_]?[kK]ey|apikey))['"`]?\s*:\s*\{\s*(?:type|kind|describe|description|alias|brief)\s*:/;
const GATE_CLI_NAME = /^(?:mcp|http|auth|bearer|admin|session|webhook)[-_]|^secret$/i;
const CALLER_CRED = /\b(?:req(?:uest)?|ctx|c)\s*\.\s*(?:headers\s*(?:\.\s*(?:authorization|get\s*\(\s*['"`](?:authorization|x-[\w-]*(?:key|token)|api-key)['"`])|\[\s*['"`](?:authorization|x-[\w-]*(?:key|token)|api-key)['"`]\s*\])|(?:header|get)\s*\(\s*['"`](?:authorization|x-[\w-]*(?:key|token)|api-key)['"`]\s*\))|\bheaders\s*(?:\.\s*get(?:list)?\s*\(|\[)\s*b?['"`](?:authorization|x-[\w-]*(?:key|token)|api-key)['"`]|\b(?:get)?[hH]eader\w*\s*\(\s*(?:req\w*\s*,\s*)?['"`](?:authorization|x-[\w-]*(?:key|token)|api-key)['"`]/i;
// header value, then fall back to the server's own secret: `req.headers['x-key'] || process.env.API_KEY`.
// A header that is being WRITTEN is the server's own outgoing credential, not one read from the
// caller: `config.headers['Authorization'] = \`Bearer ${token}\``. Only a read counts.
const readsCallerCred = (code) => {
    for (const m of code.matchAll(new RegExp(CALLER_CRED.source, 'gi'))) {
        const rest = code.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 12);
        if (/^\s*\]?\s*=(?!=)/.test(rest))
            continue;
        return true;
    }
    return false;
};
const CRED_FALLBACK = /(?:headers?\b[^\n;]{0,120}?|\b(?:api_?key|apiKey|token|key)\s*)(?:\|\||\?\?|\bor\b)\s*(?:process\s*\.\s*env\s*(?:\.\s*|\[\s*['"`])|os\s*\.\s*(?:environ|getenv))[\w'"`\].(\s]*?(?:KEY|TOKEN|SECRET|PASSWORD)/i;
// (3) What the project already says. Before a transport finding is treated as news, read the
// project's own security notes: a documented "no authentication, run on a trusted network"
// is a design choice, not an undisclosed flaw.
const DOC_WARNING = /\b(?:no(?:\s+built-in)?(?:\s+caller)?\s+auth(?:entication)?|unauthenticated|without\s+auth(?:entication)?|nobody\s+is\s+authenticated|trusted\s+network|do\s+not\s+expose|never\s+expose|not\s+expose\s+(?:it|this)|behind\s+an?\s+(?:authenticating\s+)?(?:reverse\s+)?proxy|localhost[- ]only|local[- ]only)\b/i;
// (4) 0.10.1: a vendor's own hosted server. In code it looks like a self-hosted server that holds
// the operator's key, but the key is the vendor's and serving anonymous callers is the product.
// The tell is in the docs: a hosted https://…/mcp address, and no steps for running the HTTP
// mode yourself (no --http flag, TRANSPORT=http, start:http script, docker command or
// "self-host" section, and no Dockerfile that starts it). `--transport http` alone is not such a
// step: it is how a CLIENT is pointed at a remote server (`claude mcp add --transport http …`).
const HOSTED_MCP_URL = /https:\/\/(?!localhost\b|127\.|0\.0\.0\.0|your[-.]|example\.|<)[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[\w\-.~%]+)*\/mcp(?=[\s"'`)\]>?#,]|$)/im;
const SELF_HOST_HTTP = /--http\b|\b(?:MCP_)?TRANSPORT\s*[=:]\s*["']?(?:http|sse|streamable)|\bstart:http\b|\bdocker\s+(?:run|compose)\b|\bdocker-compose\b|\bself[- ]host/i;
async function vendorHostedUrl(dir) {
    let names = [];
    try {
        names = await readdir(dir);
    }
    catch {
        return '';
    }
    const readme = names.find((n) => /^README(?:\.md)?$/i.test(n));
    if (!readme)
        return '';
    const text = await readFile(join(dir, readme), 'utf8').catch(() => '');
    if (!text || text.length > MAX_BYTES)
        return '';
    const url = HOSTED_MCP_URL.exec(text)?.[0];
    if (!url || SELF_HOST_HTTP.test(text))
        return '';
    for (const n of names.filter((x) => /^(?:Dockerfile.*|Procfile|docker-compose\.ya?ml|compose\.ya?ml)$/i.test(x))) {
        const t = await readFile(join(dir, n), 'utf8').catch(() => '');
        if (/--http\b|TRANSPORT\s*[=:]?\s*["']?(?:http|sse|streamable)|start:http/i.test(t))
            return '';
    }
    return url;
}
async function securityDocNotes(dir) {
    const out = [];
    let names = [];
    try {
        names = (await readdir(dir)).filter((n) => /^(?:SECURITY|README)(?:\.[\w-]+)?\.md$/i.test(n));
    }
    catch {
        return out;
    }
    names.sort((a, b) => (/^SECURITY/i.test(a) ? 0 : 1) - (/^SECURITY/i.test(b) ? 0 : 1));
    for (const name of names) {
        const text = await readFile(join(dir, name), 'utf8').catch(() => '');
        if (!text || text.length > MAX_BYTES)
            continue;
        const lines = text.split('\n');
        for (let i = 0; i < lines.length && out.length < 3; i++) {
            // Only lines that talk about the server's own endpoint, not about an upstream API.
            if (!DOC_WARNING.test(lines[i]) || !/\b(?:http|endpoint|transport|server|port|sse|mcp|container|network|proxy)\b/i.test(lines[i]))
                continue;
            const quote = lines[i].replace(/[*_`>#|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
            out.push({ id: 'transport', level: 'ok', message: `${name}:${i + 1} — the project's own docs say: "${quote}" — read this before treating a transport finding as undisclosed` });
        }
        if (out.length)
            break;
    }
    return out;
}
export async function sinks(dir = '.', options = {}) {
    try {
        const strict = !!options.strict;
        const sources = await collect(dir);
        const results = [];
        let risky = 0, safe = 0, scanned = 0;
        // Express apps usually mount the MCP SDK's Host-validation middleware in one
        // file and construct the transport in another, so look for it project-wide.
        let sdkHostGuard = false;
        let projectMcpHttp = false;
        // Modules imported by a file that defines a tool handler: one hop of
        // reachability, so a helper such as ./search-content.ts that a tool file
        // calls is still treated as tool-reachable by the fs rule.
        const toolImports = new Set();
        const stem = (p) => (p.split(/[\\/]/).pop() ?? '').replace(/\.(?:[cm]?[jt]sx?|py)$/, '');
        // Every readable source, by POSIX-style relative path, for following local imports.
        const project = new Map();
        for (const f of sources) {
            const raw = await readFile(f.path, 'utf8').catch(() => null);
            if (raw === null || raw.length > MAX_BYTES)
                continue;
            const code = stripComments(raw, f.py);
            project.set(posixRel(f.rel), { code, py: f.py, rel: f.rel });
            if (!f.py && SDK_HOST_GUARD.test(code))
                sdkHostGuard = true;
            if (!f.py && MCP_HTTP_TRANSPORT.test(code))
                projectMcpHttp = true;
            if (!(f.py ? TOOL_FILE_PY : TOOL_FILE_JS).test(code))
                continue;
            const re = f.py ? /^\s*(?:from\s+([\w.]+)\s+import\s+([\w, ]+)|import\s+([\w.]+))/gm : /(?:from\s+|require\s*\(\s*|import\s*\(\s*)['"`](\.{1,2}\/[^'"`]+)['"`]/g;
            for (const m of code.matchAll(re)) {
                if (!f.py) {
                    toolImports.add(stem(m[1]));
                    continue;
                }
                const mod = (m[1] ?? m[3] ?? '').split('.').filter(Boolean).pop();
                if (mod)
                    toolImports.add(mod);
                if (m[1] && /^\.+$/.test(m[1]) && m[2])
                    for (const n of m[2].split(','))
                        toolImports.add(n.trim());
            }
        }
        const graph = importGraph(project);
        const hostedUrl = await vendorHostedUrl(dir);
        // Generated servers (Speakeasy template): a request header wins, else the credential given on the
        // command line is used for every caller, unless --disable-static-auth is passed.
        let staticAuthFallback = false;
        for (const { code } of project.values())
            if (/\bresolveHeader\s*\(/.test(code) && /disableStaticAuth|disable-static-auth/.test(code) && /cliFlags?\s*\[/.test(code)) {
                staticAuthFallback = true;
                break;
            }
        let callerCredInProject = false;
        for (const { code } of project.values())
            if (readsCallerCred(code)) {
                callerCredInProject = true;
                break;
            }
        // The first secret the server itself reads from its environment (not a gate or signing secret).
        let serverSecret = '';
        for (const { code } of project.values()) {
            for (const m of code.matchAll(new RegExp(SERVER_SECRET.source, 'g'))) {
                const name = m[1] ?? m[2];
                if (name && !GATE_SECRET_NAME.test(name)) {
                    serverSecret = name;
                    break;
                }
            }
            if (serverSecret)
                break;
        }
        // 0.10.2: a secret declared in a settings class or an env schema instead of read from the
        // environment by name: pydantic `class Settings(BaseSettings): agent_private_key: str`, or a
        // zod env schema `MODEL_API_KEY: z.string()`.
        if (!serverSecret) {
            for (const { code, py } of project.values()) {
                const m = py
                    ? (/\bBaseSettings\b/.test(code) ? /^[ \t]+(\w*(?:private_key|api_key|apikey|secret|token|password)\w*)\s*:\s*(?:str|SecretStr|Optional|Annotated)/m.exec(code) : null)
                    : /(?:^|[\s,{])([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*)\s*:\s*z\s*\.\s*(?:string|coerce)/.exec(code);
                const name = m?.[1];
                if (name && !GATE_SECRET_NAME.test(name.toUpperCase()) && !GATE_CLI_NAME.test(name)) {
                    serverSecret = `${name} (declared in its settings)`;
                    break;
                }
            }
        }
        if (!serverSecret) {
            for (const { code } of project.values()) {
                for (const m of code.matchAll(new RegExp(CLI_SECRET.source, 'g'))) {
                    const name = m[1] ?? m[2];
                    if (name && !GATE_CLI_NAME.test(name)) {
                        serverSecret = `a credential from its command line or options (${name})`;
                        break;
                    }
                }
                if (serverSecret)
                    break;
            }
        }
        // 0.11.0: a DuckDB connection anywhere in the project, with nothing that turns file and network
        // access off; the query often runs in another file than the one that connects.
        let duckOpen = false, duckLocked = false;
        for (const { code } of project.values()) {
            if (/\bduckdb\s*\.\s*connect\s*\(|\bnew\s+(?:duckdb\s*\.\s*)?Database\s*\(|\bDuckDBInstance\s*\.\s*create\s*\(/.test(code) && /duckdb/i.test(code))
                duckOpen = true;
            if (/enable_external_access['"`]?\s*(?:=|:|,|\bTO\b)\s*['"`]?\s*(?:false|False|0|off)\b/i.test(code))
                duckLocked = true;
        }
        const facts = { duckOpen: duckOpen && !duckLocked, hosts: allInterfaceHosts(project) };
        const deployText = await collectDeployText(dir);
        for (const f of sources) {
            const entry = project.get(posixRel(f.rel));
            if (!entry)
                continue;
            scanned++;
            const code = entry.code;
            const ctx = fileContext(posixRel(f.rel), project, graph, deployText);
            const relPosix = posixRel(f.rel);
            const definesTool = (f.py ? TOOL_FILE_PY : TOOL_FILE_JS).test(code) || toolImports.has(stem(f.rel));
            const tooling = TOOLING_PATH.test(relPosix) && !definesTool;
            // A caller credential read in this file, or anywhere in the project (hosted servers usually read it in an auth module).
            const callerCred = readsCallerCred(code) || callerCredInProject;
            const fallback = CRED_FALLBACK.test(code);
            // A header that is only compared with a token the server may not have set is a gate that can be off, not a per-caller credential.
            const optionalGate = OPTIONAL_AUTH.test(code);
            for (const h of scanFile(code, f.py, f.rel, strict, sdkHostGuard, projectMcpHttp, toolImports.has(stem(f.rel)), ctx, facts)) {
                const isRisky = h.level === 'error' || h.level === 'warn';
                if (isRisky && tooling && TOOLING_FAMILIES.has(h.id)) {
                    h.level = 'ok';
                    h.message += ' [tooling path: a build, CLI, install or sample file that defines no tool — reported as a note]';
                }
                else if (isRisky && h.id === 'transport') {
                    if (staticAuthFallback) {
                        h.message += ' [credential: a request header, else the credential given on the command line (static auth is on unless --disable-static-auth); a caller who sends none acts with the operator\'s — priority: high]';
                    }
                    else if (fallback) {
                        h.message += ' [credential: the caller\'s header, else the SERVER\'s own secret; a caller who sends none acts with the operator\'s — priority: high]';
                    }
                    else if (callerCred && serverSecret) {
                        h.message += ` [credential: a caller credential is read here, but the server also holds ${serverSecret}; check which one the tools act with — priority: review]`;
                    }
                    else if (readsCallerCred(code) && !optionalGate) {
                        h.level = 'ok';
                        h.message += ' [credential: each caller sends their own and no server-side fallback was found (hosted, multi-tenant shape) — reported as a note; confirm every tool requires it]';
                    }
                    else if (serverSecret && hostedUrl) {
                        h.message += ` [credential: the server holds ${serverSecret} and no per-caller credential is read here, but the README points to a hosted endpoint (${hostedUrl}) and gives no steps for running HTTP mode yourself: the shape of the vendor's own service — priority: review]`;
                    }
                    else if (serverSecret) {
                        h.message += ` [credential: the server holds ${serverSecret} and no per-caller credential is read here; every caller may act with the operator's — priority: high]`;
                    }
                    else {
                        h.message += NO_CRED_TAG;
                    }
                }
                if (h.level === 'error' || h.level === 'warn')
                    risky++;
                else if (h.level === 'ok')
                    safe++;
                results.push(h);
            }
        }
        // Rank, do not hide: an open endpoint with no credential behind it and no tool that touches
        // the machine is the shape of a public-data server. It stays a finding; the tag says where
        // to look last.
        const localReach = results.some((r) => LOCAL_REACH.has(r.id) && r.level !== 'skip');
        for (const r of results) {
            if (r.id !== 'transport' || !r.message.endsWith(NO_CRED_TAG))
                continue;
            r.message = r.message.slice(0, -1) + (localReach
                ? '; its tools reach the local machine or a database — priority: review]'
                : '; no tool here runs commands, touches files or queries a database (public-data shape) — priority: low]');
        }
        if (results.some((r) => r.id === 'transport' && (r.level === 'warn' || r.level === 'error'))) {
            for (const note of await securityDocNotes(dir)) {
                results.push(note);
                safe++;
            }
        }
        for (const r of await supply(dir, strict)) {
            if (r.level === 'warn' || r.level === 'error')
                risky++;
            else if (r.level === 'ok')
                safe++;
            results.push(r);
        }
        if (scanned === 0 && !results.length) {
            results.push({ id: 'sinks', level: 'skip', message: 'no runtime JS/TS or Python source found to scan (hosted relay, compiled-only, or non-runtime only?)' });
            return finish('sinks', results);
        }
        results.unshift({
            id: 'sinks',
            level: risky ? (strict ? 'error' : 'warn') : 'ok',
            message: `${scanned} source file(s); ${risky} risky sink shape(s), ${safe} safe sink(s)` + (risky ? (strict ? ' — --strict: risky = error' : ' — review; a shape is not a vulnerability finding') : ''),
        });
        return finish('sinks', results);
    }
    catch (e) {
        return unavailable('sinks', message(e));
    }
}
// ── file discovery ──────────────────────────────────────────────────────────
export async function collect(dir) {
    const out = [];
    async function walk(d) {
        if (out.length >= MAX_FILES)
            return;
        let entries;
        try {
            entries = await readdir(d, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of entries) {
            const full = join(d, e.name);
            if (e.isDirectory()) {
                if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.'))
                    await walk(full);
                continue;
            }
            if (!e.isFile())
                continue;
            const rel = relative(dir, full);
            if (isTest(rel))
                continue;
            const ext = extname(e.name);
            if (JS.has(ext))
                out.push({ path: full, rel, py: false });
            else if (PY.has(ext))
                out.push({ path: full, rel, py: true });
        }
    }
    await walk(dir);
    return out;
}
// ── cross-file context (unreleased: hosted servers whose auth lives in another module) ──
// A hosted MCP server often constructs its transport or calls listen() in one file and
// authenticates in another (`const app = buildApp()` where buildApp mounts the auth
// middleware, or `app.add_middleware(BearerTokenMiddleware)` imported from ./auth).
// The per-file rules used to report those as unauthenticated. We follow local imports
// (depth 1-2) and credit auth only where a guard demonstrably rejects a request that
// carries no credential (a 401/403 or a raise next to a credential read), or an SDK auth
// provider/verifier is configured, and that guard is wired in (mounted, decorated,
// called with the request) on the MCP route, not behind an env flag.
const posixRel = (rel) => rel.split(sep).join('/');
const JS_EXTS = ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'];
function resolveImports(key, file, project) {
    const out = new Set();
    const dir = posix.dirname(key);
    const tryAdd = (cands) => { for (const c of cands) {
        const k = posix.normalize(c);
        if (project.has(k)) {
            out.add(k);
            return;
        }
    } };
    if (!file.py) {
        for (const m of file.code.matchAll(/(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s+)['"`](\.{1,2}\/[^'"`]+)['"`]/g)) {
            const p = posix.join(dir, m[1]);
            const bare = p.replace(/\.(?:[cm]?[jt]s)$/, '');
            tryAdd([p, ...JS_EXTS.map((e) => bare + e), ...JS_EXTS.map((e) => posix.join(p, 'index' + e))]);
        }
    }
    else {
        const modCands = (base, mod) => { const p = mod ? posix.join(base, ...mod.split('.')) : base; return [p + '.py', posix.join(p, '__init__.py')]; };
        for (const m of file.code.matchAll(/^[ \t]*from\s+(\.*)([\w.]*)\s+import\s+(?:\(([^)]*)\)|([\w, \t]+))/gm)) {
            const [, dots, mod] = m;
            const names = m[3] ?? m[4] ?? '';
            const bases = dots ? [posix.join(dir, ...Array(Math.max(0, dots.length - 1)).fill('..'))] : [dir, '.', 'src'];
            for (const base of bases) {
                if (mod)
                    tryAdd(modCands(base, mod));
                for (const n of names.split(',').map((x) => x.trim().split(/\s+/)[0]).filter(Boolean))
                    tryAdd(modCands(base, mod ? mod + '.' + n : n).slice(0, 1));
            }
        }
        for (const m of file.code.matchAll(/^[ \t]*import\s+([\w.]+)/gm))
            for (const base of [dir, '.', 'src'])
                tryAdd(modCands(base, m[1]));
    }
    out.delete(key);
    return [...out];
}
export function importGraph(project) {
    const g = new Map();
    for (const [k, f] of project)
        g.set(k, resolveImports(k, f, project));
    return g;
}
// Deployment files that may start an ASGI server for a Python app (uvicorn pkg.server:app).
async function collectDeployText(dir) {
    const parts = [];
    let files = 0;
    const skip = new Set(['node_modules', '.git', 'dist', 'build', 'vendor', '__pycache__', '.venv', 'venv']);
    async function walk(d, depth) {
        if (depth > 4 || files > 200)
            return;
        let entries;
        try {
            entries = await readdir(d, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of entries) {
            const full = join(d, e.name);
            if (e.isDirectory()) {
                if (!skip.has(e.name))
                    await walk(full, depth + 1);
                continue;
            }
            if (!e.isFile() || !/^(?:Dockerfile.*|Containerfile|Procfile|Makefile|.*\.(?:toml|ya?ml|sh|ini|cfg|json))$/i.test(e.name))
                continue;
            const t = await readFile(full, 'utf8').catch(() => '');
            if (t.length < MAX_BYTES) {
                parts.push(t);
                files++;
            }
        }
    }
    await walk(dir, 0);
    return parts.join('\n');
}
// Evidence that a module rejects a request with no credential. JS: a credential read
// (Authorization / x-api-key header, a bearer token, or a verifier called with the
// request) within ~300 characters of a 401/403 reply. Python: the same next to a 401/403
// response or a raise. Host/Origin reads are not credentials (that is the Host check).
const JS_CRED = /\bauthorization\b|x-api-key|\bapi[_-]?key\b|\bbearer\b|\btoken\b|\bjwt\b|\bcredentials?\b|\b(?:verify|validate|check|authenticate|authorize)\w*\s*\(\s*(?:req|request|ctx|c|event)\b/i;
const JS_DENY = /\bstatus\s*\(\s*40[13]\s*\)|\bwriteHead\s*\(\s*40[13]\b|\bstatusCode\s*=\s*40[13]\b|\bsendStatus\s*\(\s*40[13]\s*\)|\bstatus\s*:\s*40[13]\b|\bunauthori[sz]ed\s*\(|\bforbidden\s*\(|\bthrow\s+new\s+\w*(?:Unauthori[sz]ed|Forbidden|Auth\w*)\w*\s*\(/gi;
const JS_SDK_AUTH = /\brequireBearerAuth\s*\(|\bpassport\s*\.\s*authenticate\s*\(|\bexpress[Jj]wt\s*\(|\bexpressjwt\s*\(/g;
const PY_CRED_RE = /\bauthorization\b|x-api-key|\bapi[_-]?key\b|\bbearer\b|\btoken\b|\bjwt\b|\bcredentials?\b/i;
// Broad form (any raise) is used only for an imported guard that is also wired in
// (decorator, Depends, middleware); a raise in the transport file itself must name an
// auth failure.
const PY_DENY = /\bstatus_code\s*=\s*40[13]\b|\bHTTP_40[13]_\w+|\braise\s+(?:[\w.]+\.)?\w*(?:Error|Exception|Unauthori[sz]ed\w*|Forbidden\w*|Denied)\b/g;
const PY_DENY_STRICT = /\bstatus_code\s*=\s*40[13]\b|\bHTTP_40[13]_\w+|\braise\s+(?:[\w.]+\.)?(?:\w*Unauthori[sz]ed\w*|\w*Forbidden\w*|PermissionError|PermissionDenied|\w*Auth(?:entication|orization)?Error)\b/g;
// SDK auth on the Python side: the server object carries it wherever it is served.
const PY_SDK_AUTH = /\bAuthSettings\s*\(|\bauth_server_provider\s*=\s*(?!None\b)\w|\btoken_verifier\s*=\s*(?!None\b)\w|\bFastMCP\s*\((?:[^()]|\([^()]*\))*\bauth\s*=\s*(?!None\b)\w|\bRequireAuthMiddleware\b|\bBearerAuthBackend\s*\(/g;
// A guard that waves the request through when no credential is configured, in the
// guard's own body: `if (!TOKEN) return next()` / `if not settings.key: return await call_next(request)`.
const SKIP_WHEN_UNSET = /\bif\s*\(\s*!\s*[\w.?$]+\s*\)\s*(?:\{\s*)?return\s+(?:await\s+)?next\s*\(|\bif\s+not\s+[\w.]+\s*:\s*\n?\s*return\s+(?:await\s+)?call_next\b/;
function authHits(code, py, strictDeny = false) {
    const out = [];
    if (OPTIONAL_AUTH.test(code))
        return out;
    for (const m of code.matchAll(py ? (strictDeny ? PY_DENY_STRICT : PY_DENY) : JS_DENY)) {
        const i = m.index ?? 0;
        const near = code.slice(Math.max(0, i - 300), i + 120);
        if ((py ? PY_CRED_RE : JS_CRED).test(near))
            out.push({ idx: i, sdk: false });
    }
    for (const m of code.matchAll(py ? PY_SDK_AUTH : JS_SDK_AUTH))
        out.push({ idx: m.index ?? 0, sdk: true });
    return out;
}
// Names a guard can be wired by: the enclosing function / arrow const / class.
function enclosingNames(code, idx, py) {
    const before = code.slice(0, idx);
    const names = new Set();
    const last = (re) => { let n; for (const m of before.matchAll(re))
        n = m[1] ?? m[2] ?? m[3]; if (n)
        names.add(n); };
    if (py) {
        last(/^[ \t]*(?:async\s+)?def\s+(\w+)/gm);
        last(/^(?:async\s+)?def\s+(\w+)/gm);
        last(/^class\s+(\w+)/gm);
    }
    else {
        last(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]{0,80})?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]{0,80})?=>|[A-Za-z_$][\w$]*\s*=>)|\bclass\s+([A-Za-z_$][\w$]*)/g);
    }
    return [...names];
}
const ENV_GATED = /\bif\b[^\n]*(?:process\.env|os\s*\.\s*(?:getenv|environ)|\benv\s*[.[]|settings\s*\.|config\s*\.)/i;
const envGated = (code, idx) => {
    const lineStart = code.lastIndexOf('\n', idx - 1) + 1;
    const prevStart = code.lastIndexOf('\n', Math.max(0, lineStart - 2)) + 1;
    return ENV_GATED.test(code.slice(prevStart, code.indexOf('\n', idx) < 0 ? code.length : code.indexOf('\n', idx)));
};
// A guard mounted on a literal path is credited only on the MCP endpoint (or `/`).
const MCP_PATH = /['"`](\/[\w\/.-]*(?:mcp|sse|messages?)\b[\w\/.-]*)['"`]/gi;
function routeOk(first, mcpPaths) {
    const lit = /^['"`]([^'"`]*)['"`]$/.exec(first.trim());
    if (!lit)
        return true;
    const p = lit[1];
    return p === '/' || p === '*' || p === '/*' || /mcp|sse|message/i.test(p) || mcpPaths.some((x) => x.startsWith(p));
}
const ROUTE_CALL = /\.\s*(?:use|get|post|put|patch|delete|all|route)\s*\(/g;
// The innermost JS mount/route call whose argument list contains `idx`, with its first
// argument (a path literal or the handler). Python routes are decorators; not read here.
function enclosingRoute(code, idx, py) {
    if (py)
        return null;
    const from = Math.max(0, idx - 3000);
    let best = null;
    for (const m of code.slice(from, idx).matchAll(ROUTE_CALL)) {
        const open = from + (m.index ?? 0) + m[0].length - 1;
        const arg = callArg(code, open);
        if (open + arg.length + 1 >= idx && arg.length < 3000) {
            const args = argList(arg);
            best = { open, first: args.length > 1 ? args[0] : '' };
        }
    }
    return best;
}
// Is the guard at `hit` in `file` wired in, judged over the files in `scope`?
function wired(file, hit, scope, mcpPaths) {
    const { code, py } = file;
    if (envGated(code, hit.idx))
        return false;
    if (py && hit.sdk)
        return true; // the server object carries SDK auth wherever it is served
    // Lexically inside a mount/route call in its own module: app.use((req, res, next) => { ... 401 ... }).
    const route = enclosingRoute(code, hit.idx, py);
    if (route)
        return !envGated(code, route.open) && routeOk(route.first, mcpPaths);
    const names = enclosingNames(code, hit.idx, py);
    // Body of the guard up to the hit: a guard that waves the request through when no
    // credential is configured is optional auth.
    if (SKIP_WHEN_UNSET.test(code.slice(Math.max(0, hit.idx - 600), hit.idx)))
        return false;
    // Aliases (`import { requireAuth as guard }`, `import guard from './auth'` for a default export).
    const all = new Set(names);
    for (const n of names)
        for (const f of scope)
            for (const m of f.code.matchAll(new RegExp('\\b' + esc(n) + '\\s+as\\s+([A-Za-z_$][\\w$]*)', 'g')))
                all.add(m[1]);
    if (!py && /export\s+default\s+(?:async\s+)?(?:function|\()/.test(code.slice(Math.max(0, hit.idx - 3000), hit.idx))) {
        const st = file.rel.split(/[\\/]/).pop()?.replace(/\.\w+$/, '') ?? '';
        for (const f of scope)
            for (const m of f.code.matchAll(new RegExp(`import\\s+([A-Za-z_$][\\w$]*)\\s+from\\s*['"\`]\\.[^'"\`]*\\b${esc(st)}(?:\\.\\w+)?['"\`]`, 'g')))
                all.add(m[1]);
    }
    for (const n of all) {
        const N = esc(n);
        for (const f of scope) {
            const c = f.code;
            if (f.py) {
                for (const m of c.matchAll(new RegExp(`\\badd_middleware\\s*\\(\\s*${N}\\b|\\bMiddleware\\s*\\(\\s*${N}\\b|^[ \\t]*@${N}\\b|\\bDepends\\s*\\(\\s*${N}\\b|(?<!\\bdef\\s+)\\b${N}\\s*\\(\\s*(?:request|req|ctx|headers|scope|app)\\b|@\\w+\\s*\\.\\s*middleware\\s*\\([^)]*\\)\\s*\\n\\s*(?:async\\s+)?def\\s+${N}\\b|\\bmiddleware\\s*=\\s*\\[[^\\]]*\\b${N}\\b`, 'gm'))) {
                    if (!envGated(c, m.index ?? 0))
                        return true;
                }
            }
            else {
                for (const m of c.matchAll(ROUTE_CALL)) {
                    const open = (m.index ?? 0) + m[0].length - 1;
                    const arg = callArg(c, open);
                    if (!new RegExp(`(?<![.\\w$])${N}\\b`).test(arg))
                        continue;
                    const args = argList(arg);
                    // `app.post('/mcp', handler)`: the guard is a handler on that route. Our name
                    // must not be the route string itself.
                    if (!envGated(c, m.index ?? 0) && routeOk(args.length > 1 ? args[0] : '', mcpPaths))
                        return true;
                }
                for (const m of c.matchAll(new RegExp(`(?<![.\\w$])(?<!\\bfunction\\s*\\*?\\s*)${N}\\s*\\(\\s*(?:req|request|ctx|c|event)\\b`, 'g'))) {
                    if (!envGated(c, m.index ?? 0))
                        return true;
                }
            }
        }
    }
    return false;
}
// Python processes that serve an ASGI/HTTP app (not stdio).
const PY_LISTENER = /\buvicorn\s*\.\s*(?:run|Server)\s*\(|\bhypercorn\b|\bgranian\b|\bweb\s*\.\s*run_app\s*\(|(?<![.\w])serve\s*\(\s*\w|\.run\s*\([^)]*\btransport\s*=\s*(?!['"]stdio['"])|\.run_(?:streamable_http|sse|http)_async\s*\(|\.run\s*\([^)]*\b(?:host|port)\s*=|\bmake_server\s*\(|\bgunicorn\b/;
export function fileContext(key, project, graph, deployText) {
    const self = project.get(key);
    if (!self)
        return {};
    const gate = self.py ? /\bFastMCP\b|streamable[_-]?http|mcp\.server|StreamableHTTP|SSEServerTransport|CORSMiddleware/i : /StreamableHTTPServerTransport|SSEServerTransport|\bMcpServer\b|\.listen\s*\(|\bcors\b/;
    if (!gate.test(self.code))
        return {};
    // Import closure, depth 1-2.
    const d1 = graph.get(key) ?? [];
    const closure = new Set(d1);
    for (const k of d1)
        for (const k2 of graph.get(k) ?? [])
            if (k2 !== key)
                closure.add(k2);
    const scopeKeys = [key, ...closure];
    const scope = scopeKeys.map((k) => project.get(k)).filter(Boolean);
    const mcpPaths = scope.flatMap((f) => [...f.code.matchAll(MCP_PATH)].map((m) => m[1]));
    const lineOf = (f, idx) => `${f.rel}:${f.code.slice(0, idx).split('\n').length}`;
    let authAt = null, importedAuthAt = null;
    for (const k of scopeKeys) {
        const f = project.get(k);
        if (!f)
            continue;
        for (const hit of authHits(f.code, f.py, k === key)) {
            // In the transport file itself the guard needs no further wiring, but it must not sit
            // behind an env flag, wave unset credentials through, or guard a different route.
            const route = k === key ? enclosingRoute(f.code, hit.idx, f.py) : null;
            const ok = k === key
                ? !envGated(f.code, hit.idx) && !SKIP_WHEN_UNSET.test(f.code.slice(Math.max(0, hit.idx - 600), hit.idx)) && (!route || routeOk(route.first, mcpPaths))
                : wired(f, hit, scope, mcpPaths);
            if (!ok)
                continue;
            if (k === key) {
                authAt ??= lineOf(f, hit.idx);
            }
            else {
                importedAuthAt ??= lineOf(f, hit.idx);
            }
        }
    }
    authAt ??= importedAuthAt;
    let pyNoListener = false;
    if (self.py) {
        // Reverse closure: files that import this one, depth 1-2.
        const importers = (t) => [...graph].filter(([, deps]) => deps.includes(t)).map(([k]) => k);
        const r1 = importers(key);
        const rev = new Set([key, ...r1]);
        for (const k of r1)
            for (const k2 of importers(k))
                rev.add(k2);
        const listened = [...rev].some((k) => PY_LISTENER.test(project.get(k)?.code ?? ''));
        const modPath = key.replace(/\.py$/, '').replace(/\/__init__$/, '');
        const names = [...new Set([modPath.split('/').pop() ?? '', modPath.replace(/\//g, '.')])].filter(Boolean);
        const deployed = [...rev].some((k) => {
            const mp = k.replace(/\.py$/, '').replace(/\/__init__$/, '');
            return [mp.split('/').pop() ?? '', mp.replace(/\//g, '.'), ...names].some((n) => n && new RegExp(`(?:uvicorn|hypercorn|gunicorn|granian|daphne|fastmcp\\s+run|mcp\\s+run)\\b[^\\n]*\\b${esc(n)}\\b`).test(deployText));
        });
        pyNoListener = !listened && !deployed;
    }
    return { authAt, importedAuthAt, pyNoListener };
}
// ── comment stripping (keeps string literals and newlines; drops comments and
//    Python statement-position docstrings so commented-out code can't trigger) ─
export function stripComments(src, py) {
    const out = [];
    let i = 0;
    const n = src.length;
    let prevNonSpace = '\n';
    while (i < n) {
        const c = src[i], c2 = src[i + 1];
        if (!py && c === '/' && c2 === '/') {
            while (i < n && src[i] !== '\n') {
                out.push(' ');
                i++;
            }
            continue;
        }
        if (!py && c === '/' && c2 === '*') {
            out.push('  ');
            i += 2;
            while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
                out.push(src[i] === '\n' ? '\n' : ' ');
                i++;
            }
            if (i < n) {
                out.push('  ');
                i += 2;
            }
            continue;
        }
        if (py && c === '#') {
            while (i < n && src[i] !== '\n') {
                out.push(' ');
                i++;
            }
            continue;
        }
        if (c === '"' || c === "'") {
            const triple = src[i + 1] === c && src[i + 2] === c;
            if (py && triple && (prevNonSpace === '\n' || prevNonSpace === ':')) {
                out.push('   ');
                i += 3;
                while (i < n && !(src[i] === c && src[i + 1] === c && src[i + 2] === c)) {
                    out.push(src[i] === '\n' ? '\n' : ' ');
                    i++;
                }
                if (i < n) {
                    out.push('   ');
                    i += 3;
                }
                prevNonSpace = ' ';
                continue;
            }
            out.push(c);
            i++;
            if (triple) {
                out.push(c + c);
                i += 2;
            }
            while (i < n) {
                if (src[i] === '\\') {
                    out.push(src[i]);
                    if (i + 1 < n)
                        out.push(src[i + 1]);
                    i += 2;
                    continue;
                }
                if (triple) {
                    if (src[i] === c && src[i + 1] === c && src[i + 2] === c) {
                        out.push(c + c + c);
                        i += 3;
                        break;
                    }
                    out.push(src[i]);
                    i++;
                    continue;
                }
                if (src[i] === c) {
                    out.push(c);
                    i++;
                    break;
                }
                out.push(src[i]);
                i++;
            }
            prevNonSpace = c;
            continue;
        }
        if (!py && c === '`') {
            out.push('`');
            i++;
            while (i < n) {
                if (src[i] === '\\') {
                    out.push(src[i]);
                    if (i + 1 < n)
                        out.push(src[i + 1]);
                    i += 2;
                    continue;
                }
                if (src[i] === '`') {
                    out.push('`');
                    i++;
                    break;
                }
                out.push(src[i]);
                i++;
            }
            prevNonSpace = '`';
            continue;
        }
        out.push(c);
        if (!/\s/.test(c))
            prevNonSpace = c;
        i++;
    }
    return out.join('');
}
// ── helpers ─────────────────────────────────────────────────────────────────
function lineIndexer(code) {
    const nl = [];
    for (let i = 0; i < code.length; i++)
        if (code[i] === '\n')
            nl.push(i);
    return (idx) => { let lo = 0, hi = nl.length; while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (nl[mid] < idx)
            lo = mid + 1;
        else
            hi = mid;
    } return lo + 1; };
}
function callArg(code, openIdx) {
    let depth = 0;
    const cap = Math.min(code.length, openIdx + 800);
    let i = openIdx;
    for (; i < cap; i++) {
        const c = code[i];
        if (c === '(')
            depth++;
        else if (c === ')') {
            depth--;
            if (depth === 0)
                return code.slice(openIdx + 1, i);
        }
    }
    return code.slice(openIdx + 1, cap);
}
// The first top-level argument of a call, so a static command isn't judged
// dynamic because a later options argument (e.g. `{ input: a + b }`) contains
// a `+`. Skips string literals and nested brackets.
function firstArg(args) {
    let depth = 0;
    for (let i = 0; i < args.length; i++) {
        const c = args[i];
        if (c === '"' || c === "'" || c === '`') {
            const q = c;
            i++;
            while (i < args.length && args[i] !== q) {
                if (args[i] === '\\')
                    i++;
                i++;
            }
            continue;
        }
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}')
            depth--;
        else if (c === ',' && depth === 0)
            return args.slice(0, i);
    }
    return args;
}
// Split a call's argument string into top-level args (commas inside strings,
// parens, brackets and braces do not split). Used by the transport detector to
// read a listener's second positional argument (the bind host).
function argList(args) {
    const out = [];
    let depth = 0, start = 0;
    for (let i = 0; i < args.length; i++) {
        const c = args[i];
        if (c === '"' || c === "'" || c === '`') {
            const q = c;
            i++;
            while (i < args.length && args[i] !== q) {
                if (args[i] === '\\')
                    i++;
                i++;
            }
            continue;
        }
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}')
            depth--;
        else if (c === ',' && depth === 0) {
            out.push(args.slice(start, i).trim());
            start = i + 1;
        }
    }
    out.push(args.slice(start).trim());
    return out;
}
function unwrapPurePath(expr) {
    const m = /^(?:pathlib\s*\.\s*)?(?:Pure)?Path\s*\(/.exec(expr);
    if (!m)
        return null;
    const open = m[0].length - 1;
    const inner = callArg(expr, open);
    return open + inner.length + 2 === expr.length ? inner.trim() : null;
}
// The receiver of a method call, for sinks whose path is the object rather than
// an argument: `Path(f"public/{name}").write_text(data)` writes to the Path,
// not to `data`. Walks back over a member/call chain from the `.` before the
// method name. A standalone `Path(...)` / `PurePath(...)` wrapper is unwrapped
// when all its arguments are literals (so `Path("a", "b")` stays literal while
// `Path("public", filename)` stays dynamic).
function receiverExpr(code, dot) {
    const stop = Math.max(0, dot - 400);
    let j = dot - 1;
    for (;;) {
        while (j >= stop && /\s/.test(code[j]))
            j--;
        if (j < stop)
            break;
        const c = code[j];
        if (c === ')' || c === ']') {
            let depth = 0;
            for (; j >= stop; j--) {
                const d = code[j];
                if (d === ')' || d === ']')
                    depth++;
                else if ((d === '(' || d === '[') && --depth === 0)
                    break;
            }
            j--;
            while (j >= stop && /[\w$]/.test(code[j]))
                j--;
        }
        else if (/[\w$]/.test(c)) {
            while (j >= stop && /[\w$]/.test(code[j]))
                j--;
        }
        else if (c === '"' || c === "'") {
            j--;
            while (j >= stop && code[j] !== c)
                j--;
            j--;
            while (j >= stop && /[rfbu]/i.test(code[j]))
                j--;
        }
        else
            break;
        let k = j;
        while (k >= stop && /\s/.test(code[k]))
            k--;
        if (k >= stop && code[k] === '.') {
            j = k - 1;
            continue;
        }
        break;
    }
    const recv = code.slice(j + 1, dot).trim();
    const inner = unwrapPurePath(recv);
    if (inner !== null && argList(inner).every((p) => !argIsDynamic(p, true)))
        return inner;
    return recv;
}
function splitTopLevelSlash(expr) {
    const out = [];
    let depth = 0, start = 0;
    for (let i = 0; i < expr.length; i++) {
        const c = expr[i];
        if (c === '"' || c === "'" || c === '`') {
            const q = c;
            i++;
            while (i < expr.length && expr[i] !== q) {
                if (expr[i] === '\\')
                    i++;
                i++;
            }
            continue;
        }
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}')
            depth--;
        else if (c === '/' && depth === 0) {
            out.push(expr.slice(start, i).trim());
            start = i + 1;
        }
    }
    out.push(expr.slice(start).trim());
    return out;
}
function argIsDynamic(arg, py) {
    const a = arg.trim();
    if (/\$\{/.test(a))
        return true;
    if (/\+/.test(a))
        return true;
    if (py && /\bf['"]/.test(a))
        return true;
    if (py && (/%\s*[(\w"']/.test(a) || /\.format\s*\(/.test(a)))
        return true;
    if (py && a.startsWith('(') && a.endsWith(')') && callArg(a, 0).length + 2 === a.length) {
        const inner = a.slice(1, -1).trim();
        const parts = splitTopLevelSlash(inner);
        if (parts.length > 1) {
            return parts.some((part) => {
                const unwrapped = unwrapPurePath(part);
                return unwrapped !== null ? argList(unwrapped).some((p) => argIsDynamic(p, true)) : argIsDynamic(part, true);
            });
        }
        return argIsDynamic(inner, true);
    }
    if (/^[A-Za-z_$]/.test(a))
        return true;
    return false;
}
const EXEC_FUNCS = new Set(['exec', 'execSync', 'spawn', 'spawnSync', 'fork', 'execFile', 'execFileSync']);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Which local names in this JS/TS file are bound to child_process (so `exec`
// means the shell call, not RegExp.prototype.exec or any other `.exec`).
function jsCpBindings(code) {
    const ns = new Set();
    const fns = new Map();
    const clause = (c) => {
        c = c.trim();
        // Extract the named-imports block first so its inner commas aren't split on.
        const brace = /\{([\s\S]*?)\}/.exec(c);
        if (brace) {
            inner(brace[1]);
            c = c.slice(0, brace.index) + c.slice(brace.index + brace[0].length);
        }
        for (let part of c.split(',')) {
            part = part.trim();
            if (!part)
                continue;
            let m;
            if ((m = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part))) {
                ns.add(m[1]);
                continue;
            }
            if ((m = /^([A-Za-z_$][\w$]*)$/.exec(part)))
                ns.add(m[1]); // default/namespace import
        }
    };
    const inner = (c) => {
        for (let part of c.split(',')) {
            part = part.trim();
            if (!part)
                continue;
            const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(part);
            if (m && EXEC_FUNCS.has(m[1]))
                fns.set(m[2] || m[1], m[1]);
        }
    };
    // Each static import is matched on its own: [^;'"] cannot cross a previous
    // import's source string, so child_process need not be the first import in
    // the file (the earlier [\s\S]+? spanned statements and read the wrong one).
    for (const m of code.matchAll(/import\s+([^;'"]+?)\s+from\s*['"](?:node:)?child_process['"]/g))
        clause(m[1]);
    // CJS require() and dynamic import() assigned to a binding, e.g.
    // `const cp = await import('node:child_process')` or `const { exec } = require('child_process')`.
    for (const m of code.matchAll(/(?:const|let|var)\s+(\{[\s\S]*?\}|[A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?(?:require|import)\(\s*['"](?:node:)?child_process['"]\s*\)/g)) {
        const b = m[1].trim();
        if (b.startsWith('{'))
            inner(b.slice(1, -1));
        else
            ns.add(b);
    }
    // Inline destructured dynamic import: `(await import('child_process')).exec(...)`
    // or `import('child_process').then(({ exec }) => ...)`.
    for (const m of code.matchAll(/import\(\s*['"](?:node:)?child_process['"]\s*\)\s*\)?\s*(?:\.then\s*\(\s*)?(?:\(\s*)?(\{[^}]*\})/g))
        inner(m[1].slice(1, -1));
    // Thin-wrapper aliases: a local bound to a cp shell-exec via `promisify(exec)`
    // or a wrapper function/arrow whose body calls exec/execSync. Catches
    // `const execAsync = promisify(exec)` and `function execPromise(cmd){ ...exec(cmd)... }`
    // (then `execAsync(`...`)` / `execPromise(cmd)` are treated as exec). Iterate
    // so a wrapper around a wrapper is also resolved.
    const shellAlts = () => {
        const alts = [
            ...[...fns].filter(([, r]) => r === 'exec' || r === 'execSync').map(([l]) => esc(l)),
            ...[...ns].map((nm) => esc(nm) + '\\s*\\.\\s*(?:exec|execSync)'),
        ];
        return alts.length ? alts.join('|') : null;
    };
    const firstParam = (sig) => { const m = /^\(?\s*(?:\.\.\.)?\s*([A-Za-z_$][\w$]*)/.exec(sig.trim()); return m ? m[1] : null; };
    for (let pass = 0; pass < 3; pass++) {
        const alts = shellAlts();
        if (!alts)
            break;
        let added = false;
        // const X = promisify(exec)
        for (const m of code.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:[\w$]+\.)?promisify\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
            const real = fns.get(m[2]);
            if (!fns.has(m[1]) && (real === 'exec' || real === 'execSync')) {
                fns.set(m[1], real);
                added = true;
            }
        }
        // thin wrapper that passes its first parameter straight into exec/execSync
        for (const re of [/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g, /function\s+([A-Za-z_$][\w$]*)\s*(\([^)]*\))/g]) {
            for (const m of code.matchAll(re)) {
                if (fns.has(m[1]))
                    continue;
                const param = firstParam(m[2]);
                if (!param)
                    continue;
                const body = code.slice(m.index ?? 0, (m.index ?? 0) + 400);
                if (new RegExp('(?<![.\\w$])(?:' + alts + ')\\s*\\(\\s*' + esc(param) + '\\b').test(body)) {
                    fns.set(m[1], 'exec');
                    added = true;
                }
            }
        }
        if (!added)
            break;
    }
    return { ns, fns };
}
// A SQL statement shape (two-token anchored), not a lone keyword. Shapes are
// tested on string bodies whose interpolations were replaced by the identifier
// token INTERP (see `sqlShape`), so code inside `${...}` / `{...}` never counts
// as SQL text while `FROM ${t}` still reads as `FROM <identifier>`.
// SELECT ... FROM allows up to 1000 characters between the keywords (long column
// lists and CASE blocks) but no sentence break (". "), which SQL between those
// keywords practically never contains and prose nearly always does. v0.3.2 tightens three shapes that matched ordinary prose and status strings:
//   UPDATE ... SET  — UPDATE can't be followed directly by SET ("update set" is
//                     a common product term) except in ON CONFLICT ... DO UPDATE SET,
//                     and SET must start an assignment;
//   DROP INDEX/...  — needs a name and then a statement boundary, so
//                     "drop index suggestions: ..." is prose;
//   TRUNCATE        — needs TABLE, or an uppercase TRUNCATE followed by a name
//                     (not "TRUNCATE)" in a list of DDL verbs, not truncate(...)).
const INTERP = '__ms_interp__';
const IDENT = '[\\w.$"`\\[\\]]+';
const STMT = '(?:SELECT\\b(?:(?!\\.\\s)[\\s\\S]){0,1000}?\\bFROM\\b|INSERT\\s+INTO\\b'
    + '|UPDATE\\s+(?!SET\\b)[\\s\\S]{0,120}?\\bSET\\s+(?:' + IDENT + '\\s*=|' + INTERP + '|\\()'
    + '|DO\\s+UPDATE\\s+SET\\s+(?:' + IDENT + '\\s*=|' + INTERP + '|\\()'
    + '|DELETE\\s+FROM\\b|CREATE\\s+(?:TABLE|INDEX|VIEW|TRIGGER)\\b'
    + '|DROP\\s+(?:TABLE|INDEX|VIEW)\\s+(?:IF\\s+EXISTS\\s+)?(?:CONCURRENTLY\\s+)?' + IDENT + '(?=\\s*(?:$|[;,)\\n\'"`]|ON\\b|CASCADE\\b|RESTRICT\\b))'
    + '|ALTER\\s+TABLE\\b|TRUNCATE\\s+TABLE\\b|REPLACE\\s+INTO\\b)';
const STMT_RE = new RegExp(STMT, 'i');
// Lone `TRUNCATE <name>` (no TABLE keyword) only counts in uppercase: in
// lowercase it is far more often the English word or a truncate() helper.
const TRUNCATE_RE = /\bTRUNCATE\s+(?:ONLY\s+)?(?!TABLE\b)[A-Za-z_"`\[][\w.$"`\]]*(?=\s*(?:$|[;,)\n]|CASCADE\b|RESTART\b|CONTINUE\b))/;
const isSqlShape = (body) => STMT_RE.test(body) || TRUNCATE_RE.test(body);
/** The string body with each interpolation replaced by INTERP (an identifier-shaped token). */
function sqlShape(s) {
    if (s.template)
        return s.body.replace(/\$\{[^}]*\}/g, INTERP);
    if (s.fstring)
        return s.body.replace(/\{\{|\}\}/g, '').replace(/\{[^{}]*\}/g, INTERP);
    return s.body;
}
// Single linear pass (no backtracking) collecting string-literal spans and
// whether each interpolates. Runs on comment-stripped code, so delimiters are
// intact and comments are gone.
// A `/` starts a regex literal (rather than division) only in a value-expected
// position: at the start, or after an operator / punctuation, not after an
// identifier, number, `)`, `]` or `.`.
function regexAllowed(prev) {
    return prev === '' || !/[A-Za-z0-9_$)\].]/.test(prev);
}
function collectStrings(code, py) {
    const out = [];
    const n = code.length;
    let i = 0;
    let prev = '';
    while (i < n) {
        const c = code[i];
        // JS regex literal: skip it so a quote inside `/..."../` is not seen as a
        // string delimiter (which would mislabel the rest of the file).
        if (!py && c === '/' && code[i + 1] !== '/' && code[i + 1] !== '*' && regexAllowed(prev)) {
            i++;
            let inClass = false;
            let ok = false;
            for (; i < n; i++) {
                const d = code[i];
                if (d === '\\') {
                    i++;
                    continue;
                }
                if (d === '\n')
                    break; // a regex cannot span lines
                if (d === '[')
                    inClass = true;
                else if (d === ']')
                    inClass = false;
                else if (d === '/' && !inClass) {
                    i++;
                    ok = true;
                    break;
                }
            }
            if (ok)
                while (i < n && /[a-z]/i.test(code[i]))
                    i++; // flags
            prev = 'x'; // a regex result is a value
            continue;
        }
        if (!py && c === '`') {
            const start = i;
            let interp = false;
            i++;
            for (; i < n; i++) {
                if (code[i] === '\\') {
                    i++;
                    continue;
                }
                if (code[i] === '$' && code[i + 1] === '{')
                    interp = true;
                if (code[i] === '`')
                    break;
            }
            out.push({ start, end: i + 1, body: code.slice(start + 1, i), template: true, fstring: false, interp });
            i++;
            prev = 'x';
            continue;
        }
        if (c === '"' || c === "'") {
            const start = i;
            const p1 = code[i - 1] || '', p2 = code[i - 2] || '';
            const fstring = py && (/[fF]/.test(p1) || (/[rRbB]/.test(p1) && /[fF]/.test(p2)));
            const triple = (code[i + 1] === c && code[i + 2] === c);
            let interp = false;
            let closed = false;
            i += triple ? 3 : 1;
            for (; i < n; i++) {
                if (code[i] === '\\') {
                    i++;
                    continue;
                }
                if (fstring && code[i] === '{' && code[i + 1] !== '{')
                    interp = true;
                if (triple) {
                    if (code[i] === c && code[i + 1] === c && code[i + 2] === c) {
                        closed = true;
                        break;
                    }
                }
                else {
                    if (code[i] === c) {
                        closed = true;
                        break;
                    }
                    if (code[i] === '\n')
                        break;
                } // '/" cannot span a raw newline
            }
            const end = triple ? (closed ? i + 3 : i) : (closed ? i + 1 : i);
            out.push({ start, end, body: code.slice(start, end), template: false, fstring, interp });
            i = end;
            prev = 'x';
            continue;
        }
        if (!/\s/.test(c))
            prev = c;
        i++;
    }
    return out;
}
// The MCP TypeScript SDK's own DNS-rebinding defenses for Express apps.
// A file that defines a tool or HTTP request handler.
const TOOL_FILE_PY = /@[\w.]*tool\b|FastMCP|call_tool|list_tools|@(?:app|router)\.(?:get|post|put|delete|route)\b/;
const TOOL_FILE_JS = /\b(?:registerTool|setRequestHandler)\s*\(|\.tool\s*\(|\bz\s*\.\s*(?:string|object)\s*\(|\b(?:app|router)\s*\.\s*(?:get|post|put|delete|all|use)\s*\(|CallToolRequestSchema/;
const SDK_HOST_GUARD = /\b(?:localhostHostValidation|hostHeaderValidation|createMcpExpressApp)\s*\(/;
const MCP_HTTP_TRANSPORT = /StreamableHTTPServerTransport|SSEServerTransport/;
// CORS settings that let every website read the server's replies.
const CORS_ANY = /\bregister\s*\(\s*(?:cors|fastifyCors)\s*(?:\)|,\s*\{[^}]{0,400}?\borigin\s*:\s*(?:['"`]\*['"`]|true\b))|\bcors\s*\(\s*\)|\bcors\s*\(\s*\{[^}]{0,400}?\borigin\s*:\s*(?:['"`]\*['"`]|true\b)|Access-Control-Allow-Origin['"`]\s*,\s*['"`]\*['"`]/g;
// Any sign that the file authenticates callers. Comments are already stripped,
// so middleware that is commented out does not count.
// Evidence that the file checks credentials on INCOMING requests. Sending an
// Authorization header to an upstream API (which most API-wrapper servers do)
// is not authentication of the caller, so a bare mention of "authorization",
// "bearer" or "apiKey" does not count.
const AUTH_IN_FILE = /\breq(?:uest)?\s*\.\s*(?:headers\s*(?:\.\s*authorization\b|\[\s*['"`](?:authorization|x-api-key)['"`]\s*\])|(?:header|get)\s*\(\s*['"`](?:authorization|x-api-key)['"`]\s*\))|\bheaders\s*\[\s*['"`](?:authorization|x-api-key)['"`]\s*\](?!\s*=[^=])|\b(?:requireBearerAuth|mcpAuthRouter|basicAuth|bearerAuth)\s*\(|WWW-Authenticate|\bauthInfo\b|\b(?:verify|validate|check|require)\w*(?:Auth|Token|ApiKey|Bearer|Jwt|JWT)\w*\s*\(|\bstatus\s*\(\s*401\s*\)|\bwriteHead\s*\(\s*401\b|\bstatusCode\s*=\s*401\b|\bsendStatus\s*\(\s*401\s*\)|\b(?:app|router|server|api|mcpRouter)\s*\.\s*(?:use|all|get|post|put|patch|delete)\s*\([^)]*\b(?:authenticate\w*|ensureAuth\w*|ensureLoggedIn|isAuthenticated|requireAuth\w*|requiresAuth|requireLogin|requireUser|authMiddleware|authGuard|checkJwt|withAuth)\b|\b(?:passport\s*\.\s*authenticate|express[-_]?jwt|expressJwt|jwtVerify|clerkMiddleware|withApiAuth)\s*\(/i;
// Auth that only runs when a credential is configured: `if (!token) return next()`,
// `if (config.auth?.enabled) app.use(...)`, `if not API_KEY: return True`. Such a
// server starts open, so the check is not counted as authentication.
const OPTIONAL_AUTH = /\bif\s*\(\s*!\s*[\w.?$]*(?:token|secret|api_?key|password|passphrase|credential|bearer)\w*\s*\)\s*(?:\{[^{}]{0,240}?)?(?:return\s+(?:(?:await\s+)?next\s*\(\s*\)|true\b)|(?:await\s+)?next\s*\(\s*\))|\bif\s*\(\s*[\w.?$]*(?:auth\w*\s*\??\.\s*enabled|authEnabled|enableAuth\w*|requireAuth|useAuth|auth_enabled)\s*\)|\bif\s+not\s+[\w.]*(?:token|secret|api_?key|password)\w*\s*:\s*(?:\n\s*)?(?:return\s+(?:True|None|await\s+call_next)|pass\b)|\bif\s*\(\s*process\s*\.\s*env\s*\.\s*(?:\w*(?:REQUIRE|ENABLE|USE)\w*(?:AUTH|TOKEN)\w*|\w*AUTH_(?:ENABLED|REQUIRED)\w*)\s*(?:===?\s*['\"`](?:true|1|yes|on)['\"`]\s*)?\)|\b\w*(?:require|enable|use)_?auth\w*\s*=\s*os\s*\.\s*(?:getenv|environ\s*\.\s*get)\s*\(\s*['\"]\w+['\"]\s*,\s*['\"](?:false|0|no|off)?['\"]\s*\)/i;
const authenticates = (code) => AUTH_IN_FILE.test(code) && !OPTIONAL_AUTH.test(code);
// 0.11.0: the response header set from the request's Origin, and the ways a file compares that Origin first.
const ORIGIN_ECHO = /Access-Control-Allow-Origin['"`]\s*(?:,|:|\]\s*=)\s*(?:(?:req(?:uest)?|ctx|c)\s*\.\s*(?:headers?\s*(?:\.\s*(?:origin\b|get\s*\(\s*['"`]origin)|\[\s*['"`]origin)|(?:get|header)\s*\(\s*['"`]origin)|([A-Za-z_$][\w$]*[oO]rigin|origin)\b(?!\s*[.(])|(?:\w+\s*\?\s*)?([A-Za-z_$][\w$]*[oO]rigin|origin)\s*(?:\|\||\?\?))/gi;
const ORIGIN_COMPARED = /\.\s*(?:includes|has|indexOf|some|find|test|match)\s*\([^)\n]{0,60}\borigin\b|\borigin\w*\s*(?:\?\.|\.)\s*(?:startsWith|startswith|endsWith|endswith|includes|match)\s*\(|\borigin\w*\s*(?:===?|!==?)\s*(?!\s*(?:undefined|null|['"`]{2}))|\borigin\s+(?:not\s+)?in\b|\b(?:is|allow|match|check|valid)\w*Origin\w*\s*\(|\ballowed_?origins?\b/i;
// "Is this client local?" asked with a substring test.
const SUBSTR_LOOPBACK_JS = /\b\w*(?:ip|Ip|IP|addr|Addr|address|Address|remote|Remote)\w*\s*(?:\?\.|\.)\s*includes\(\s*['"`]::1['"`]\s*\)/g;
const SUBSTR_LOOPBACK_PY = /['"]::1['"]\s+in\s+\w*(?:ip|addr|address|remote|client_host|peer)\w*\b(?!\s*\()/g;
// 0.11.0: a bind host that reaches listen()/run() through a name. `const HOST = process.env.HOST || '0.0.0.0'`,
// `host: str = "0.0.0.0"`, `add_argument("--host", default="0.0.0.0")`. The default is what most users run.
const ALL_IF = String.raw `['"\x60](?:0\.0\.0\.0|::)['"\x60]`;
const ALL_IF_RE = new RegExp(ALL_IF, 'g');
const LOOPBACK_RE = /['"\x60](?:127\.0\.0\.1|localhost|::1)['"\x60]/g;
const HOST_NAME = /host|bind|addr|interface|^ip$/i;
/** Works back from each all-interfaces literal along its own line (linear in the file size). */
export function hostDefaults(code, literal = ALL_IF_RE) {
    const out = new Set();
    if (literal === ALL_IF_RE && !code.includes('0.0.0.0') && !/['"`]::['"`]/.test(code))
        return out;
    for (const m of code.matchAll(literal)) {
        const at = m.index ?? 0;
        const line = code.slice(Math.max(code.lastIndexOf('\n', at - 1) + 1, at - 240), at);
        // `if (host === '0.0.0.0')` and `['localhost', '0.0.0.0'].includes(host)` are not defaults.
        if (/(?:[=!]==?|\[[^\]]*|\b(?:in|includes|has)\b[^=]*)$/.test(line.trimEnd()) && !/(?:\|\||\?\?|\bor)\s*$/.test(line))
            continue;
        const opt = /['"]--([\w-]*host|bind)['"][^\n]*\bdefault\s*=[^=]*$/.exec(line)?.[1];
        if (opt) {
            out.add(opt.replace(/-/g, '_'));
            continue;
        }
        // The last `name =`, `name: type =` or `name:` before the literal, with only a fallback expression between.
        const names = [...line.matchAll(/([A-Za-z_$][\w$]*)\s*(?::\s*[A-Za-z_][\w.<>[\] |]{0,60})?\s*(?:=(?![=>])|:)/g)].filter((x) => HOST_NAME.test(x[1]));
        const last = names[names.length - 1];
        if (!last)
            continue;
        const between = line.slice((last.index ?? 0) + last[0].length);
        if (/^\s*$/.test(between) || /(?:\|\||\?\?|\bor)\s*$/.test(between) || /\b(?:getenv|get|Field)\s*\([^)]*$/.test(between) || /\?[^:]*:\s*$/.test(between))
            out.add(last[1]);
    }
    return out;
}
/** `args.host`, `settings.http_host`: this file's own default decides; another file's is used only when this one has none. */
function dottedHostIsOpen(name, code, project) {
    if (hostDefaults(code).has(name))
        return true;
    return project.has(name) && !hostDefaults(code, LOOPBACK_RE).has(name);
}
function allInterfaceHosts(project) {
    const out = new Set();
    for (const { code } of project.values())
        for (const n of hostDefaults(code))
            out.add(n);
    return out;
}
// A value read straight from the tool-argument object: `args.x`, `params["x"]`, `request.params.arguments.x`.
const TOOL_ARG = /^(?:(?:String|str)\s*\(\s*)?(?:(?:req(?:uest)?\s*\.\s*)?(?:params\s*\.\s*)?(?:args|arguments|params|input|toolArgs|kwargs|payload)\s*(?:\?\.|\.|\[\s*['"`])\s*[A-Za-z_$][\w$]*(?:['"`]\s*\])?)(?:\s+as\s+string|!)?\s*\)?$/;
function scanFile(code, py, rel, strict, sdkHostGuard = false, projectMcpHttp = false, toolImported = false, ctx = {}, facts = { duckOpen: false, hosts: new Set() }) {
    const out = [];
    const lineAt = lineIndexer(code);
    const risky = strict ? 'error' : 'warn';
    const add = (id, level, idx, msg) => out.push({ id, level, message: `${rel}:${lineAt(idx)} — ${msg}` });
    // String-literal spans: an exec/fs "call" that falls inside a string literal
    // (e.g. the token "os.system(" in a linter's rule list) is not a real call.
    const strs = collectStrings(code, py);
    const inStr = (i) => strs.some((s) => i >= s.start && i < s.end);
    // ---- process execution ----
    // The shape that turned out to be a real injection most often: a command string that
    // splices a non-constant value in (`git blame "${filePath}"`, f"... {name}"). Double
    // quotes around the value do not stop $(...), backticks or a closing quote. The finding
    // names the value so these can be read first.
    const splicedValue = (arg) => {
        const first = firstArg(arg).trim();
        const exprs = /^`/.test(first) ? [...first.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1].trim())
            : /^[rb]*f[rb]*['"]/i.test(first) ? [...first.replace(/\{\{|\}\}/g, '').matchAll(/\{([^{}]*)\}/g)].map((m) => m[1].trim())
                : [];
        const live = exprs.find((e) => e && !/^[A-Z][A-Z0-9_]*(?:\.[A-Z0-9_]+)*$/.test(e) && !/^(?:process\.(?:pid|platform|execPath)|pid|port|PORT)$/.test(e));
        return live ? ` — splices \`${live.slice(0, 40)}\` into the command text, and quoting it does not stop $(...) or a closing quote` : '';
    };
    if (!py) {
        const { ns, fns } = jsCpBindings(code);
        const classify = (real, idx, how) => {
            if (inStr(idx))
                return;
            const arg = callArg(code, code.indexOf('(', idx));
            if (real === 'exec' || real === 'execSync') {
                if (argIsDynamic(firstArg(arg), py))
                    add('exec', risky, idx, `child_process.${real} (${how}) runs a shell with a variable/interpolated command — use execFile([...]) with an argument array${splicedValue(arg)}`);
                else
                    add('exec', 'ok', idx, `child_process.${real} with a static literal command`);
            }
            else if (real === 'spawn' || real === 'spawnSync' || real === 'fork') {
                if (/\bshell\s*:\s*true\b/.test(arg))
                    add('exec', risky, idx, `${real} with { shell: true } runs a shell — drop shell:true and pass an argument array`);
                else
                    add('exec', 'ok', idx, `${real} without shell:true (argument-array form)`);
            }
            else
                add('exec', 'ok', idx, `${real} uses an argument array (no shell)`);
        };
        for (const [local, real] of fns)
            for (const m of code.matchAll(new RegExp('(?<![.\\w$])' + esc(local) + '\\s*\\(', 'g')))
                classify(real, m.index ?? 0, 'imported');
        for (const name of ns)
            for (const m of code.matchAll(new RegExp('\\b' + esc(name) + '\\s*\\.\\s*(' + [...EXEC_FUNCS].join('|') + ')\\s*\\(', 'g')))
                classify(m[1], m.index ?? 0, `${name}.${m[1]}`);
    }
    else {
        for (const m of code.matchAll(/\bsubprocess\.(run|call|check_output|check_call|Popen)\s*\(/g)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            const arg = callArg(code, idx + m[0].length - 1);
            if (/\bshell\s*=\s*True\b/.test(arg))
                add('exec', risky, idx, `subprocess.${m[1]}(..., shell=True) runs a shell — use a list argument with shell=False${splicedValue(arg)}`);
            else
                add('exec', 'ok', idx, `subprocess.${m[1]} without shell=True`);
        }
        for (const m of code.matchAll(/\bos\.(system|popen)\s*\(/g)) {
            if (!inStr(m.index ?? 0))
                add('exec', risky, m.index ?? 0, `os.${m[1]} runs a shell — use subprocess.run([...], shell=False)`);
        }
        for (const m of code.matchAll(/\bcommands\.getoutput\s*\(/g)) {
            if (!inStr(m.index ?? 0))
                add('exec', risky, m.index ?? 0, 'commands.getoutput runs a shell — use subprocess.run([...], shell=False)');
        }
    }
    // ---- filesystem bounds (file-scoped guard; external-path-only flag) ----
    // Unreleased: Python also accepts `.resolve(strict=True)` and the pathlib containment test
    // `target.is_relative_to(base)` (the 3.9+ spelling of the startswith/commonpath check).
    const guarded = py
        ? /os\.path\.realpath|realpath\s*\(|\.resolve\s*\(\s*(?:strict\s*=\s*\w+\s*)?\)/.test(code) && /startswith|commonpath|relpath|\.is_relative_to\s*\(|['"]\.\.['"]/.test(code)
        : /path\.resolve|path\.normalize|realpath|\bresolve\s*\(|\bnormalize\s*\(/.test(code) && /startsWith|path\.relative|\brelative\s*\(|['"]\.\.['"]/.test(code);
    const SYS_ROOT = /homedir|tmpdir|__dirname|import\.meta|process\.env|os\.getcwd|Path\.home|\bcwd\b|realpath|dirname\s*\(/i;
    const fsPat = py
        ? /(?<![.\w])(open|aiofiles\.open|os\.open|os\.remove|os\.unlink|os\.rename|shutil\.(?:copy|copyfile|move|rmtree))\s*\(|\.(?:read_text|write_text|read_bytes|write_bytes)\s*\(/g
        : /\b(?:fs(?:\.promises)?\.)?(?:readFile|readFileSync|writeFile|writeFileSync|appendFile|appendFileSync|createReadStream|createWriteStream|unlinkSync|readdirSync)\s*\(|\bfs(?:\.promises)?\.(?:open|openSync|unlink|rm|rmSync|readdir|copyFile|rename|renameSync|stat|statSync)\s*\(/g;
    // Only flag when the path plausibly comes from a tool/request argument; an
    // internal variable path (app state/working files) is low-value here and
    // local-only, so it is reported ok rather than warned on.
    const INPUT = /\breq\b|\brequest\b|\bparams?\b|\bquery\b|\bbody\b|\bpayload\b|\binput\b|\bargs?\b|\barguments\b|\buser[_A-Za-z0-9]*\b|\bupload\b|\bfilename\b|\bfilepath\b|file_path|\bdestination\b|\bdest\b|\btarget\b|output_?path/i;
    // A path-like variable name (filePath, target, dest) is only evidence of tool
    // input where tool input exists: the argument reads the tool-argument object
    // directly, or the file itself registers a tool / request handler. In library,
    // CLI and state-keeping files the same names are internal paths. Member paths
    // on `this` or an UPPER_CASE constant are internal everywhere.
    const fsToolFile = toolImported || (py ? TOOL_FILE_PY : TOOL_FILE_JS).test(code);
    const FS_DIRECT = /\b(?:args|arguments|params|kwargs|payload|input|inputs)\s*(?:\?\.|\.|\[)|\breq(?:uest)?\s*\.\s*(?:body|query|params|files?)\b/;
    // Names that say the value came from outside (userPath, uploadName, req, args) count anywhere.
    const FS_UNTRUSTED_NAME = /\breq\b|\brequest\b|\bparams?\b|\bquery\b|\bbody\b|\bpayload\b|\binputs?\b|\bargs?\b|\barguments\b|\buser[_A-Za-z0-9]*\b|\bupload\w*\b|\buntrusted\w*\b/i;
    const fsToolReach = (arg) => {
        const first = firstArg(arg).trim();
        if (/^(?:this\s*\.|self\s*\.|[A-Z][A-Z0-9_]{2,}\b)/.test(first) && !FS_DIRECT.test(first))
            return false;
        if (fsToolFile)
            return true;
        // Outside a tool file: Python `args.x` is argparse, and userDir / userDataDir /
        // USER_DATA_DIR are the app's own per-user folders, not user-supplied paths.
        const direct = py ? /\b(?:arguments|params|kwargs)\s*(?:\.|\[)|\brequest\s*\.\s*(?:form|args|json|files|query_params)\b/.test(arg) : FS_DIRECT.test(arg);
        const named = FS_UNTRUSTED_NAME.test(first.replace(/\buser_?(?:data_?)?(?:dir|directory|home|folder|root)\w*/gi, '').replace(py ? /\b(?:args|payload|req|request)\b/g : /$^/, ''));
        return direct || named;
    };
    // ---- unrestricted file upload / web shell (T1505.003) ----
    // A WRITE sink whose destination name/extension the caller controls, with no
    // extension or content-type allowlist, lets a caller drop an executable
    // (.php/.jsp/.aspx) — a web shell when the directory is served. This is the
    // attacker-chosen-extension case, distinct from the path-traversal flag above,
    // and a path-confinement guard does not stop it (a confined write into
    // public/uploads/ is exactly the web-shell drop). Flagged only with evidence
    // that the destination is web-served or the file handles uploads; otherwise
    // a caller-chosen write path stays an `fs` finding. Suppressed when the file
    // has a real extension allowlist, a MIME/content-type comparison near the
    // write, the destination's extension is pinned to a literal, or the name is
    // server-generated (uuid/nanoid/timestamp/hash/temp).
    const UPLOAD_WRITE = /\b(?:fs(?:\.promises)?\.)?(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\s*\(/;
    // File-scoped: checks that only make sense as an extension/type allowlist.
    const UPLOAD_EXT_ALLOW = /extname\s*\(|\.endsWith\s*\(\s*['"`]\.[A-Za-z0-9]|\.suffix\s*(?:\.\s*lower\s*\(\s*\)\s*)?(?:not\s+)?in\b|splitext\s*\(|allowed_?(?:ext|extensions|types|mime_?types|mimes)|ALLOWED_(?:EXT|EXTENSIONS|TYPES|MIME)|file_?filter|fileFilter|whitelist|\bimghdr\b|python-?magic|\bmagic\s*\.|file-?type|\.sniff\s*\(/i;
    // Region-scoped: a MIME/content-type comparison. `mimeType` is also an MCP
    // protocol field and `accept:` an ordinary request header, so a bare mention
    // anywhere in the file is not evidence; a comparison near the write is.
    const UPLOAD_MIME_CHECK = /\b(?:mime_?type|content_?type)\b\s*(?:===?|!==?|(?:not\s+)?in\b|\.\s*(?:startsWith|startswith|match|test|includes)\s*\()|\.\s*(?:includes|has)\s*\(\s*[\w$.?]*\b(?:mime_?type|content_?type)\b|\bcontent-type\b['"`]?\s*\]?\s*(?:===?|!==?|(?:not\s+)?in\b)/i;
    const UPLOAD_SERVER_NAMED = /randomUUID|\buuid\d?\b|\bnanoid\b|Date\.now|crypto\s*\.\s*randomBytes|secrets\s*\.\s*token|mkstemp|NamedTemporaryFile|\btempfile\b|createHash|hashlib|slugify|\bcuid\b/i;
    const UPLOAD_WEB_DIR = /public|static|\bwww\b|htdocs|wwwroot|webroot|\buploads?\b|\bdist\b|\bhtml\b|document_?root|site[_-]?root|serve[_-]?dir/i;
    // The file receives uploads or serves a directory over HTTP.
    const UPLOAD_HANDLER = /\bmulter\b|\bbusboy\b|\bformidable\b|express-fileupload|\breq(?:uest)?\s*\.\s*files?\b|\bUploadFile\b|multipart\/form-data|express\s*\.\s*static\s*\(|\bserveStatic\b|@fastify\/static|\bStaticFiles\s*\(|send_from_directory|static_folder/;
    const uploadHandler = UPLOAD_HANDLER.test(code);
    const WRITE_MODE = `['"][rbt+]*[wax][rbt+]*['"]`;
    const pyWriteMode = (a) => {
        const parts = argList(a);
        if (parts.length > 1 && new RegExp('^' + WRITE_MODE + '$').test(parts[1]))
            return true; // positional mode
        return parts.some((p) => new RegExp('^mode\\s*=\\s*' + WRITE_MODE + '$').test(p)); // mode= in any position
    };
    // Extension pinned to a literal at the END of the destination expression
    // (`name + '.png'`, `${id}.json`, f"{x}.txt", .with_suffix(".txt")); trailing
    // no-arg method calls such as .trim() are ignored, not read as an extension.
    const extPinned = (dest) => /\.[A-Za-z0-9]{1,6}['"`]\s*\)*$/.test(dest.trim().replace(/(?:\s*\.\s*[A-Za-z_$][\w$]*\s*\(\s*\))+$/, ''));
    const mimeNear = (idx) => UPLOAD_MIME_CHECK.test(code.slice(Math.max(0, idx - 1500), idx + 300));
    // The path argument is itself a call to a path guard (`readFile(safePath(x))`), often imported
    // from a shared module this file-local scan cannot follow. Judged by name only: `safe…Path/File/
    // Dir/Join`, or validate/sanitize/secure/confine/assert + path/within/inside/allowed/root.
    // `resolvePath(x)` and `path.join(x)` are not guards.
    const FS_GUARD_CALL = /^(?:await\s+)?(?:[\w$]+\.)*(?:safe[_A-Z]?\w*?(?:path|file|dir|join)\w*|(?:validate|sanitize|sanitise|secure|confine|assert)[_A-Z]?\w*?(?:path|within|inside|allowed|root)\w*)\s*\(/i;
    for (const m of code.matchAll(fsPat)) {
        const idx = m.index ?? 0;
        if (inStr(idx))
            continue;
        const arg = callArg(code, code.indexOf('(', idx));
        // Python pathlib methods take the path from the receiver, not the arguments.
        const viaReceiver = py && m[0].startsWith('.');
        const subject = viaReceiver ? receiverExpr(code, idx) : arg;
        const dest = viaReceiver ? subject : firstArg(arg);
        if (!argIsDynamic(subject, py)) {
            add('fs', 'ok', idx, 'filesystem call with a literal path');
            continue;
        }
        if (SYS_ROOT.test(subject)) {
            add('fs', 'ok', idx, 'filesystem call rooted at a system/config path (homedir/env/dirname/tmp/cwd)');
            continue;
        }
        const input = INPUT.test(subject);
        const toolInput = input && fsToolReach(subject);
        const isWrite = py
            ? /^\.write_(?:text|bytes)/.test(m[0]) || (/^(?:aiofiles\.)?open$/.test(m[1] ?? '') && pyWriteMode(arg)) || (m[1] === 'os.open' && /\bO_(?:WRONLY|RDWR|CREAT|APPEND|TRUNC)\b/.test(arg))
            : UPLOAD_WRITE.test(m[0]);
        const served = UPLOAD_WEB_DIR.test(dest) || UPLOAD_WEB_DIR.test(rel);
        if (toolInput && isWrite && !extPinned(dest) && (served || uploadHandler)
            && !UPLOAD_EXT_ALLOW.test(code) && !mimeNear(idx) && !UPLOAD_SERVER_NAMED.test(subject)) {
            add('upload', risky, idx, `write sink whose file name/extension comes from the tool/request with no extension or content-type allowlist${served ? ', into what looks like a web-served directory' : ' in a file that receives uploads or serves files over HTTP'} — a web shell (T1505.003): a caller can write an executable such as .php/.jsp/.aspx${guarded ? '; the resolve()+containment guard in this file keeps the write inside the directory but does not stop an executable extension' : ''}. Allowlist the extension/MIME and store outside the web root under a server-generated name`);
        }
        else if (guarded)
            add('fs', 'ok', idx, 'filesystem call with a variable path; a resolve()+containment guard exists in this file (confirm it covers this path)');
        else if (FS_GUARD_CALL.test(dest.trim()))
            add('fs', 'ok', idx, 'filesystem call whose path is passed through a guard call at the call site (judged by the guard\'s name; confirm it confines the path)');
        else if (input && !toolInput)
            add('fs', 'ok', idx, 'filesystem call with a path variable in a file that defines no tool handler and does not read the tool arguments (not traced to tool input)');
        else if (input)
            add('fs', risky, idx, 'filesystem call with a tool/request-derived path and no resolve()+base-prefix guard in this file — normalize with realpath/path.resolve and enforce a base directory');
        else
            add('fs', 'ok', idx, 'filesystem call with an internal variable path (not tool-derived)');
    }
    // Is this expression text the caller sent? The argument object read directly, or a bare parameter of a
    // decorated tool function (Python) or of a tool handler (JS).
    const callerIds = new Map();
    // Python: the parameters of every function under a tool decorator, also when the decorator call spans
    // several lines (`@mcp.tool(\n    annotations=...,\n)`).
    let pyParams = null;
    const toolParams = () => {
        if (pyParams)
            return pyParams;
        pyParams = new Set();
        for (const m of code.matchAll(/^[ \t]*@[\w.]*tool\b/gm)) {
            let i = (m.index ?? 0) + m[0].length;
            if (code[i] === '(')
                i += callArg(code, i).length + 2;
            const d = /^\s*(?:@[^\n]*\n\s*)*(?:async\s+)?def\s+\w+\s*\(/.exec(code.slice(i, i + 600));
            if (!d)
                continue;
            for (const p of argList(callArg(code, i + d[0].length - 1))) {
                const n = /^([A-Za-z_]\w*)\s*(?::\s*(?!int\b|float\b|bool\b|Context\b)|=\s*['"]|$)/.exec(p)?.[1];
                if (n && n !== 'self' && n !== 'ctx')
                    pyParams.add(n);
            }
        }
        return pyParams;
    };
    const callerText = (expr) => {
        if (FS_DIRECT.test(expr) && fsToolFile)
            return true;
        const id = /^(?:str\s*\(\s*|String\s*\(\s*)?([A-Za-z_$][\w$]*)(?:\s*\.\s*(?:strip|trim|replace|lower|toLowerCase)\s*\([^)]*\))*\s*\)?$/.exec(expr.trim())?.[1];
        if (!id || !fsToolFile)
            return false;
        const seen = callerIds.get(id);
        if (seen !== undefined)
            return seen;
        const hit = new RegExp(py
            ? '@[\\w.]*tool\\b[^\\n]*\\n(?:\\s*@[^\\n]*\\n)*\\s*(?:async\\s+)?def\\s+\\w+\\s*\\([^)]*\\b' + esc(id) + '\\s*:\\s*(?:str|Annotated|Optional|list|List|dict)'
                + '|\\b' + esc(id) + '\\s*=\\s*(?:arguments|args|params|kwargs)\\s*(?:\\.\\s*get\\s*\\(|\\[)'
            : '\\{[^{}]*\\b' + esc(id) + '\\b[^{}]*\\}\\s*(?::[^=()]{0,120})?\\)\\s*(?::[^=]{0,60})?=>|\\{[^{}]*\\b' + esc(id) + '\\b[^{}]*\\}\\s*=\\s*(?:request\\s*\\.\\s*params\\s*\\.\\s*arguments|args|params|input)\\b').test(code) || (py && toolParams().has(id));
        callerIds.set(id, hit);
        return hit;
    };
    // 0.11.0: argument injection. No shell is involved, but a value that starts with "-" is read as an
    // option by the program that receives it. Flagged for a bare tool argument in a position where an
    // option is accepted, with no "--" before it and no check in the file.
    {
        const DASH_CHECK = py ? /startswith\s*\(\s*\(?\s*['"]-|['"]\^?\[?\^-|lstrip\s*\(\s*['"]-|re\s*\.\s*(?:full)?match\s*\(\s*r?['"]\^?\[[^\]]*\]/ : /startsWith\s*\(\s*['"`]-|\/\^\(?\??!?-|\/\^\[(?!\^)[^\]]*\][^\/\n]*\/\w*\s*\.\s*test/;
        if ((py ? TOOL_FILE_PY : TOOL_FILE_JS).test(code) || toolImported) {
            const checked = DASH_CHECK.test(code);
            const spawnRe = py ? /\bsubprocess\s*\.\s*(?:run|call|check_output|check_call|Popen)\s*\(|\bcreate_subprocess_exec\s*\(/g : /(?<![\w$])(?:spawn|spawnSync|execFile|execFileSync|execa|execFileAsync|execFilePromise)\s*\(/g;
            for (const m of code.matchAll(spawnRe)) {
                const idx = m.index ?? 0;
                if (inStr(idx))
                    continue;
                const call = callArg(code, idx + m[0].length - 1);
                if (/\bshell\s*[:=]\s*[Tt]rue\b/.test(call))
                    continue;
                const parts = argList(call);
                const list = /create_subprocess_exec/.test(m[0]) ? parts : (() => { const a = parts.find((x) => /^\[/.test(x)); return a ? argList(a.slice(1, a.lastIndexOf(']') > 0 ? a.lastIndexOf(']') : undefined)) : []; })();
                const at = list.findIndex((x, i) => i >= (py ? 1 : 0) && (TOOL_ARG.test(x) || (/^[A-Za-z_$][\w$]*$/.test(x) && callerText(x))));
                if (at < 0 || list.slice(0, at).some((x) => /^['"`]--['"`]$/.test(x)))
                    continue;
                const prev = list[at - 1] ?? '';
                // `[...shellArgs, args.command]`, `['-c', command]`: the value is the script itself, by design.
                if (/^(?:\.\.\.|\*)/.test(prev) || /^['"`](?:-\w*c|\/c|-Command|-e|--eval)['"`]$/i.test(prev))
                    continue;
                if (checked) {
                    add('exec', 'ok', idx, `argument list with a bare tool argument (\`${list[at].slice(0, 40)}\`); this file checks values for a leading "-" or against a pattern (confirm it covers this one)`);
                    continue;
                }
                if (/^['"`]-/.test(prev)) {
                    add('exec', 'ok', idx, `tool argument \`${list[at].slice(0, 40)}\` follows an option in an argument list; a value starting with "-" may be read as another option by some programs (check the program's parser, or use --option=value)`);
                    continue;
                }
                add('exec', risky, idx, `tool argument \`${list[at].slice(0, 40)}\` is passed as a bare item in an argument list with no "--" before it — no shell is involved, but a value starting with "-" is read as an option by the program (argument injection); put "--" before it or refuse a leading "-"`);
            }
        }
    }
    // ---- dynamic code and unsafe deserialization ----
    // eval / new Function / vm.run* (JS) and eval / exec / pickle / yaml.load /
    // marshal (Python) on a value that is not a literal. Risky where tool input
    // exists (same reach test as fs); elsewhere it is reported as a note.
    {
        const codePat = py
            ? /(?<![.\w])(eval|exec)\s*\(|\b(pickle|cPickle|dill|marshal)\s*\.\s*(loads?)\s*\(|\byaml\s*\.\s*(load|unsafe_load|full_load)\s*\(/g
            : /(?<![.\w$])(eval)\(|\bnew\s+(Function)\s*\(|\bvm\s*\.\s*(runInNewContext|runInContext|runInThisContext|compileFunction)\s*\(|\bnew\s+vm\s*\.\s*(Script)\s*\(/g;
        for (const m of code.matchAll(codePat)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            if (/\b(?:def|function|async)\s+$/.test(code.slice(Math.max(0, idx - 12), idx)))
                continue; // a method named eval/exec
            const what = m[0].replace(/\s*\($/, '').replace(/\s+/g, ' ');
            const arg = callArg(code, idx + m[0].length - 1);
            const args = argList(arg);
            // new Function('a', 'b', body): the last argument is the code.
            const subject = (/Function$/.test(what) ? args[args.length - 1] : args[0]) ?? '';
            if (!subject.trim())
                continue;
            // `eval(script: string) {` / `eval(a, b): T` is a method declaration, not a call.
            const close = idx + m[0].length - 1 + arg.length + 1;
            if (!py && /^\s*(?::|\{)/.test(code.slice(close + 1, close + 12)) && /^\s*[\w$]+\s*[:,)?]/.test(arg + ')'))
                continue;
            // A template that only splices in UPPER_CASE constants is fixed text.
            if (/^`/.test(subject.trim()) && [...subject.matchAll(/\$\{([^}]*)\}/g)].every((x) => /^\s*[A-Z][A-Z0-9_]*\s*$/.test(x[1]))) {
                add('code', 'ok', idx, `${what} on constant text`);
                continue;
            }
            const isDeser = /pickle|dill|marshal|yaml/i.test(what);
            if (/^yaml/.test(what) && /Loader\s*=\s*(?:yaml\s*\.\s*)?(?:Safe|CSafe|Base)Loader/.test(arg)) {
                add('code', 'ok', idx, 'yaml.load with a safe loader');
                continue;
            }
            // 0.9.10: a project's own loader that says it is safe (`Loader=_ModelSafeLoader`, a SafeLoader
            // subclass by convention), and ruamel.yaml, whose `yaml = YAML()` instance has a `.load` that
            // is safe unless it was built with typ='unsafe'.
            if (/^yaml/.test(what) && /Loader\s*=\s*(?:[\w.]*\.)?(?!\w*[Uu]nsafe)\w*Safe\w*Loader\b/.test(arg)) {
                add('code', 'ok', idx, 'yaml.load with a safe loader (project loader named Safe…Loader)');
                continue;
            }
            if (/^yaml\s*\.\s*load\b/.test(what) && /\bruamel\b/.test(code) && /(?:^|\n)\s*yaml\s*=\s*(?:ruamel\s*\.\s*yaml\s*\.\s*)?YAML\s*\(/.test(code) && !/YAML\s*\([^)]*typ\s*=\s*['"]unsafe['"]/.test(code)) {
                add('code', 'ok', idx, 'yaml.load on a ruamel.yaml YAML() instance (safe unless typ="unsafe")');
                continue;
            }
            const lit = subject.trim();
            if (/^[rbuRBU]*(['"])(?:(?!\1)[^\\]|\\.)*\1$/.test(lit) || /^`[^`$]*`$/.test(lit) || !argIsDynamic(subject, py)) {
                add('code', 'ok', idx, `${what} on a literal`);
                continue;
            }
            const reach = isDeser ? (FS_DIRECT.test(subject) || FS_UNTRUSTED_NAME.test(subject)) : fsToolReach(subject);
            if (reach)
                add('code', risky, idx, isDeser
                    ? `${what} on a tool/request-derived value — this deserializer can run code from its input; use JSON or yaml.safe_load`
                    : `${what} runs a string as code and the string is not a literal — if any part of it comes from a tool argument the caller runs code in this process; parse the input instead, or run it in a sandboxed process`);
            else
                add('code', 'ok', idx, `${what} on a non-literal value in a file with no tool input (not traced to tool input)`);
        }
    }
    // 0.11.0: libraries that evaluate text as code without the word eval.
    {
        const evaluators = py ? [
            [/(?<![\w.])(?:(?:sympy|sp|sym)\s*\.\s*(?:parsing\s*\.\s*sympy_parser\s*\.\s*)?)?(parse_expr|sympify)\s*\(/g, 'SymPy', /\bsympy\b/],
            [/(?<![\w])(?:jinja2\s*\.\s*)?(Template)\s*\(|\.\s*(from_string)\s*\(|(?<![\w.])(render_template_string)\s*\(/g, 'template', /\bjinja2\b|render_template_string/],
        ] : [
            [/\b(?:_|lodash)\s*\.\s*(template)\s*\(|\bejs\s*\.\s*(render|compile)\s*\(|\bpug\s*\.\s*(render|compile)\s*\(|\bnunjucks\s*\.\s*(renderString)\s*\(|\bdoT\s*\.\s*(template|compile)\s*\(/g, 'template', null],
        ];
        for (const [re, kind, gate] of evaluators) {
            if (gate && !gate.test(code))
                continue;
            for (const m of code.matchAll(re)) {
                const idx = m.index ?? 0;
                if (inStr(idx))
                    continue;
                if (/\b(?:def|function|import|class)\s+(?:[\w, ]*)$/.test(code.slice(Math.max(0, idx - 60), idx).split('\n').pop() ?? ''))
                    continue;
                const what = m[0].replace(/\s*\($/, '').replace(/\s+/g, '').replace(/^\./, '');
                const args = argList(callArg(code, idx + m[0].length - 1));
                const subject = (args[0] ?? '').trim();
                if (!subject || /^[rbuRBU]*(['"])(?:(?!\1)[^\\]|\\.)*\1$/.test(subject) || /^`[^`$]*`$/.test(subject) || !argIsDynamic(subject, py))
                    continue;
                if (/^[A-Z][A-Z0-9_]{2,}$/.test(subject))
                    continue;
                // The file's own template text (read from disk, a named prompt) is not caller text.
                if (kind === 'template' && (!callerText(subject) || /SandboxedEnvironment/.test(code)))
                    continue;
                if (kind === 'SymPy' && !callerText(subject)) {
                    add('code', 'ok', idx, `${what} on a value not traced to tool input`);
                    continue;
                }
                if (kind === 'SymPy' && (args.some((a) => /^global_dict\s*=\s*(?!None\b)/.test(a)) || /\bast\s*\.\s*parse\s*\(|safe_?(?:expr|parse|eval)|(?:allow|white)_?list|_ALLOWED|ALLOWED_/i.test(code))) {
                    add('code', 'ok', idx, `${what} evaluates its text as Python; this file restricts the names it can use or checks the text first (confirm it covers this call: attribute access is enough to get out)`);
                    continue;
                }
                add('code', risky, idx, kind === 'SymPy'
                    ? `${what} evaluates its text as Python, and the text comes from a tool argument — SymPy documents that it must not be used on untrusted input; check the text against an allowed grammar first, or run it in a separate restricted process`
                    : `${what} compiles a template whose text comes from a tool argument (template injection) — the template language can reach program objects; keep the template fixed and pass caller text as a value, or use a sandboxed environment`);
            }
        }
    }
    // 0.11.0: DuckDB runs the caller's SQL with file and network access on. A read-only connection
    // stops writes to the database, not read_text('/etc/passwd') or a COPY to a file.
    if (facts.duckOpen && (TOOL_FILE_JS.test(code) || TOOL_FILE_PY.test(code) || toolImported)) {
        // The query must be the caller's own text: the tool argument, or one helper away from it
        // (`safe = limit(query); con.execute(safe)`).
        const known = new Map();
        const fromCaller = (x) => { let v = known.get(x); if (v === undefined)
            known.set(x, v = trace(x)); return v; };
        const trace = (x) => {
            if (/^(?:args|arguments|params|input|request)\b/.test(x))
                return callerText(x);
            if (!/^[A-Za-z_$][\w$]*$/.test(x))
                return false;
            if (callerText(x))
                return true;
            const def = [...code.matchAll(new RegExp('(?<![.\\w$])' + esc(x) + '[ \\t]*(?::[^=\\n]{0,40})?=[ \\t]*(?:await\\s+)?[\\w$.]+\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*[,)]', 'g'))];
            return def.some((d) => callerText(d[1]));
        };
        const m = [...code.matchAll(/\.\s*(?:execute|sql|query|all|run|runAndReadAll|runAndRead|stream)\s*\(\s*([A-Za-z_$][\w$.]*(?:\[\s*['"]\w+['"]\s*\])?)\s*[,)]/g)].find((x) => /sql|quer|statement|stmt/i.test(x[1]) && fromCaller(x[1]) && !inStr(x.index ?? 0));
        if (m)
            add('sql', risky, m.index ?? 0, 'runs a caller-supplied query on DuckDB, and nothing in the project sets enable_external_access = false — a query can then read any file the process can read (read_text) and reach the network, also on a read-only connection; set enable_external_access = false and lock_configuration = true on the connection');
    }
    // ---- SQL / data queries (statement shape + interpolation; linear, no backtracking) ----
    let sqlRisky = false;
    const flagSql = (idx, kind) => { add('sql', risky, idx, `SQL statement built by ${kind} interpolation — use placeholders (?, $1, :name) with a separate params argument, or an AST/allowlist guard`); sqlRisky = true; };
    const noteSql = (idx, kind) => add('sql', 'ok', idx, `read-only SELECT built by ${kind} interpolation of a table/column name only (no value, predicate or write) — placeholders cannot bind identifiers, so check the name against an allowlist if a caller can choose it`);
    // The one interpolated shape that is not treated as risky: a read-only SELECT
    // whose every interpolation is a table name (straight after FROM/JOIN) or sits
    // in the column list. Everything else stays risky: an interpolation in a value
    // or predicate position (quote-wrapped, after WHERE/=/LIMIT/ORDER BY, ...) and
    // ANY interpolation in a statement that writes or changes schema, where a
    // caller-chosen identifier is high impact. The test is positional, so
    // `WHERE name = '{term}'` stays risky whatever the variable is called.
    const WRITE_SQL = /\b(?:DROP|TRUNCATE|DELETE|UPDATE|INSERT|ALTER|CREATE|REPLACE|MERGE|GRANT|REVOKE|ATTACH|COPY|EXEC|EXECUTE|CALL|PRAGMA)\b/i;
    const sqlBenignSelect = (s) => {
        const shape = sqlShape(s);
        if (!/\bSELECT\b/i.test(shape) || WRITE_SQL.test(shape) || shape.includes(';'))
            return false;
        const body = s.fstring ? s.body.replace(/\{\{|\}\}/g, '  ') : s.body;
        const fromAt = body.search(/\bFROM\b/i);
        let any = false;
        for (const m of body.matchAll(s.template ? /\$\{[^}]*\}/g : /\{[^{}]*\}/g)) {
            any = true;
            const i = m.index ?? 0;
            const before = body.slice(0, i), after = body.slice(i + m[0].length);
            if (/['"]\s*$/.test(before) && /^\s*['"]/.test(after))
                return false; // '${x}' is a value
            const tableName = /\b(?:FROM|JOIN)\s+$/i.test(before) && /^(?:\s|$|['"`]\s*$)/.test(after.replace(/^\s+(?:AS\s+)?\w+/i, ' '));
            const columnList = fromAt > i && /\bSELECT\b/i.test(before) && !/\b(?:WHERE|AND|OR|ON|HAVING|CASE|WHEN|THEN|ELSE|LIKE|IN|BETWEEN)\b|[=<>(]/i.test(before.slice(before.search(/\bSELECT\b/i) + 6));
            if (!tableName && !columnList)
                return false;
        }
        return any;
    };
    // A SQL string whose only interpolations are generated placeholder strings
    // (`IN (${placeholders})`, `{qmarks}`) is the correct parameterized idiom.
    const placeholderOnly = (body) => {
        const re = py ? /\{([^}{]+)\}/g : /\$\{([^}]*)\}/g;
        let any = false;
        for (const m of body.matchAll(re)) {
            any = true;
            if (/placeholder|qmark|marks|slots|binding|\bph\b/i.test(m[1]))
                continue;
            if (/\b(?:IN|VALUES)\s*\(\s*$/i.test(body.slice(Math.max(0, (m.index ?? 0) - 8), m.index ?? 0)))
                continue;
            return false;
        }
        return any;
    };
    // Unreleased: a concatenated string that is plainly prose is not a query: the value of a
    // description / title / summary / help key (or a zod .describe(...)), or text whose only
    // "statement" is a keyword list ("SELECT / FROM / WHERE"), with no target after the verb.
    const PROSE_KEY = /(?:\b(?:description|title|summary|help|helpText|desc|usage|hint|instructions)['"]?\s*[:=]|\.describe\s*\()\s*\(?\s*$/i;
    const chainStart = (s) => {
        let start = s.start;
        for (;;) {
            let j = start - 1;
            while (j >= 0 && /\s/.test(code[j]))
                j--;
            if (code[j] !== '+')
                return start;
            j--;
            while (j >= 0 && /\s/.test(code[j]))
                j--;
            const prev = strs.find((p) => p.end === j + 1);
            if (!prev)
                return start;
            start = prev.start;
        }
    };
    const keywordListOnly = (body) => {
        let any = false;
        for (const m of body.matchAll(new RegExp(STMT, 'gi'))) {
            any = true;
            const tail = body.slice((m.index ?? 0) + m[0].length);
            const selectList = /^SELECT\s*(?:[\/,|]|\band\b|\bor\b)\s*FROM$/i.test(m[0].replace(/\s+/g, ' '));
            if (!selectList && !/^\s*(?:[\/,|]|\band\b|\bor\b)/i.test(tail))
                return false;
        }
        return any;
    };
    const proseConcat = (s) => PROSE_KEY.test(code.slice(Math.max(0, chainStart(s) - 60), chainStart(s))) || keywordListOnly(s.body);
    for (const s of strs) {
        if (!isSqlShape(sqlShape(s)))
            continue;
        if (s.interp && placeholderOnly(s.body))
            continue;
        if (!py && s.template) {
            if (s.interp)
                (sqlBenignSelect(s) ? noteSql : flagSql)(s.start, 'a template literal');
        }
        else if (!py) {
            const before = code.slice(Math.max(0, s.start - 2), s.start), after = code.slice(s.end, s.end + 2);
            if ((/\+\s*$/.test(before) || /^\s*\+/.test(after)) && !proseConcat(s))
                flagSql(s.start, 'concatenation');
        }
        else if (s.fstring) {
            if (s.interp)
                (sqlBenignSelect(s) ? noteSql : flagSql)(s.start, 'an f-string');
        }
        else if (/^\s*(?:%[^=]|\.format\s*\()/.test(code.slice(s.end, s.end + 10)))
            flagSql(s.start, '%/format');
    }
    if (!sqlRisky && STMT_RE.test(code) && /[?]|\$\d+|:\w+/.test(code)) {
        const mi = code.search(STMT_RE);
        add('sql', 'ok', mi < 0 ? 0 : mi, 'SQL present as a parameterized/literal query (placeholders detected)');
    }
    // ---- SSRF: an outbound request whose URL the caller chooses ----
    // Flags fetch/axios/got/http.get (JS) and requests/httpx/urlopen (Python) when
    // the URL argument is taken from the tool call or request. A URL built on a
    // fixed base ("https://api.acme.test/" + id) is not flagged: the caller cannot
    // move the host. An allowlist or private-address check anywhere in the file
    // turns the finding into a "confirm it covers this call" note.
    {
        const SSRF_GUARD = /\bssrf\b|allow[-_]?list|allowed_?(?:hosts|domains|origins|urls)|block[-_]?list|deny[-_]?list|is_?private|private[-_ ]?(?:ip|addr|network|range)|is_?loopback|169\.254\.169\.254|ip_address\s*\(|is_global|validate_?url|assert\w*url|safe_?fetch|safe_?url|ipaddr\b|isIP\s*\(|\bnetguard\b|check_?url|is_?safe_?url|is_?allowed_?(?:url|host)/i;
        const guarded = SSRF_GUARD.test(code);
        const toolFile = py ? /@\w*\.?tool\b|FastMCP|call_tool|list_tools/.test(code) : /\b(?:registerTool|setRequestHandler)\s*\(|\.tool\s*\(|\bz\s*\.\s*(?:string|object)\s*\(/.test(code);
        // `args.url`, `params["endpoint"]`, `req.body.url`: the expression must START at the
        // tool-argument object and read a URL-like property. `TABLE[input.kind].tokenUrl`
        // (a constant looked up by a tool value) is a fixed address, not a caller-chosen one.
        const URL_PROP = /^(?:url|uri|href|link|endpoint|host|hostname|base|base_?url|baseURL|origin|target\w*|webhook\w*|callback\w*|\w*(?:Url|URL|_url|Uri|URI|_uri))$/;
        const direct = (a) => {
            const m = a.match(/^(args|arguments|params|kwargs|payload|input|inputs|req(?:uest)?\s*\.\s*(?:body|query|params))\s*(?:\?\.|\.|\[\s*['"`])\s*([A-Za-z_$][\w$]*)/);
            if (!m || !URL_PROP.test(m[2]))
                return false;
            // `input` is also the usual name of an internal options object; trust it only beside a tool handler.
            return /^inputs?$/.test(m[1]) ? toolFile : true;
        };
        const URLISH = /^(?:url|uri|href|link|endpoint|webhook\w*|target\w*|\w*(?:Url|URL|_url|Uri|URI|_uri))$/;
        const fixedBase = (name) => new RegExp(py
            ? '(?:^|\\n)\\s*' + esc(name) + '\\s*=\\s*[rf]*[\'"]https?://[\\w.-]'
            : '(?:const|let|var)\\s+' + esc(name) + '\\s*(?::[^=]+)?=\\s*(?:[\'"`]https?://[\\w.-]|`\\$\\{\\s*[\\w.]*(?:BASE|base|API|Api|HOST|Host|host|ORIGIN|origin|ENDPOINT|endpoint)\\w*\\s*\\}|new\\s+URL\\s*\\(\\s*(?:[\'"`]https?://|[^,()]+,))').test(code);
        const isParam = (name) => new RegExp(py
            ? '@[\\w.]*tool\\b[^\\n]*\\n(?:\\s*@[^\\n]*\\n)*\\s*(?:async\\s+)?def\\s+\\w+\\s*\\([^)]*\\b' + esc(name) + '\\b'
            : '\\{[^{}]*\\b' + esc(name) + '\\b[^{}]*\\}\\s*(?::[^=()]{0,120})?\\)\\s*(?::[^=]{0,60})?=>').test(code);
        const callerChosen = (raw) => {
            let a = raw.trim().replace(/^(?:await\s+|String\s*\(|str\s*\(|(?:urllib\s*\.\s*request\s*\.\s*)?Request\s*\()/, '').split(/,(?![^(\[{]*[)\]}])/)[0];
            if (/^\{/.test(a))
                return false; // an options object, not a URL
            const kw = a.match(/^url\s*=\s*(.+)$/s);
            if (kw)
                a = kw[1].trim();
            // A string that starts with a literal scheme and host has a fixed base.
            if (/^[rfbu]*['"`]https?:\/\/[\w.-]/i.test(a))
                return false;
            // `${x}/path` or f"{x}/path": judge the leading expression.
            const lead = a.match(/^`\$\{([^}]+)\}/) ?? a.match(/^[rf]+['"]\{([^}]+)\}/i);
            if (lead)
                a = lead[1].trim();
            else if (/^['"`]/.test(a))
                return false;
            if (direct(a))
                return true;
            const id = a.match(/^[A-Za-z_$][\w$]*$/)?.[0];
            return !!id && URLISH.test(id) && toolFile && isParam(id) && !fixedBase(id);
        };
        const calls = py
            ? /(?<![.\w])(?:requests|httpx)\s*\.\s*(get|post|put|patch|delete|head|request)\s*\(|(?<![\w])urlopen\s*\(/g
            : /(?<![.\w$])fetch\s*\(|(?<![.\w$])(?:axios|got|ky)\s*(?:\.\s*(get|post|put|patch|delete|head|request))?\s*\(|(?<![.\w$])https?\s*\.\s*(get|request)\s*\(/g;
        // Browser front-end assets are out of scope. Python needs a tool handler in the
        // file (`args.` is usually argparse there); in JS `args.url` / `input.url` is
        // evidence enough, since the fetch helper often lives beside the tool file.
        const inScope = (toolFile || !py) && !/(?:^|[\\/])(?:static|public|assets|www|web)[\\/]/.test(rel);
        for (const m of inScope ? code.matchAll(calls) : []) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            const args = argList(callArg(code, idx + m[0].length - 1));
            const arg = (py && m[1] === 'request' ? args[1] : args[0]) ?? '';
            if (!arg || !callerChosen(arg))
                continue;
            if (guarded)
                add('ssrf', 'ok', idx, 'outbound request to a caller-chosen URL; this file has an allowlist or private-address check (confirm it covers this call)');
            else
                add('ssrf', risky, idx, 'outbound request to a tool/request-derived URL with no host allowlist or private-address check in this file — a caller can point the server at localhost, LAN or cloud-metadata addresses; resolve the host and refuse private ranges, or allowlist hosts');
        }
    }
    // ---- transport exposure (MCP HTTP listeners: loopback bind + DNS-rebinding) ----
    // The MCP spec (Streamable HTTP, 2025-11-25 / 2026-07-28) requires local HTTP
    // servers to bind loopback and validate Origin/Host to stop LAN exposure and
    // browser DNS-rebinding (CVE-2026-57123, CVE-2026-59971). Near-zero-FP gate:
    // only inspect files that actually stand up an MCP HTTP transport.
    const mcpHttp = MCP_HTTP_TRANSPORT.test(code)
        || (/\bMcpServer\b/.test(code) && (/\bexpress\b/.test(code) || /\bhttp\.createServer\b/.test(code) || /\bcreateServer\s*\(/.test(code)));
    // A file that validates the Host/Origin header by hand (not via the SDK flag)
    // has the equivalent DNS-rebinding / direct-IP defense, so suppress the flag.
    // A manual Host/Origin check is credited only when it actually GATES the
    // response: a strong guard token (SDK DNS-rebinding flag, a validate/checkHost()
    // call, or an allowedHosts/Origins allowlist), or a host/origin tested inside an
    // `if` that rejects (return/throw/4xx/forbidden). Merely READING req.headers.host
    // is not a check — e.g. `host.includes('localhost') ? urlA : urlB` only selects a
    // URL (false negative seen on mcp-graphql-enhanced), so a bare read no longer
    // downgrades a 0.0.0.0-bind finding.
    const HOST_ORIGIN_GATE = /\benableDnsRebindingProtection\s*:\s*true\b|\b(?:validate|check|verify|assert|require|guard|enforce)(?:Host|Origin)\w*\s*\(|\ballowedHosts\b|\ballowedOrigins\b/i;
    // A host/origin value within ~120 chars of a 401/403/forbidden denial (either
    // order) — i.e. the check actually rejects. Robust to nested parens like
    // `if (!ALLOWED.includes(req.headers.host)) { res.writeHead(403); ... }`.
    // A 404 "not found" does not count (that is routing, not an access gate).
    const HOST_ORIGIN_DENY = /\b(?:host|origin)\b[\s\S]{0,120}?(?:\b40[13]\b|\bforbidden\b|\bunauthorized\b)|(?:\b40[13]\b|\bforbidden\b|\bunauthorized\b)[\s\S]{0,120}?\b(?:host|origin)\b/i;
    const manualHostCheckInFile = HOST_ORIGIN_GATE.test(code) || HOST_ORIGIN_DENY.test(code);
    const inFileGuard = manualHostCheckInFile || SDK_HOST_GUARD.test(code);
    const manualHostCheck = inFileGuard || sdkHostGuard;
    // 0.9.8: a Host/Origin check that only accepts loopback names ("localhost", "127.0.0.1")
    // is a browser DNS-rebinding defence. It is not proof the caller is local: the header is
    // set by the caller, so on an all-interfaces bind a remote machine sends "Host: localhost"
    // and passes (class reported against a Python MCP server, 2026-11). Such a check keeps
    // its credit against rebinding but no longer excuses an all-interfaces bind.
    const LOOPBACK_NAME = String.raw `['"\`](?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[?::1\]?)(?::\d+)?['"\`]`;
    const LOOPBACK_HOST_TRUST = new RegExp(String.raw `\b(?:host(?:name)?|origin)\b[^;\n]{0,80}?(?:[!=]==?|\.(?:startsWith|endsWith|includes)\s*\()\s*` + LOOPBACK_NAME
        + '|' + LOOPBACK_NAME + String.raw `[^\]\n]{0,80}\]\s*\.includes\s*\(\s*[\w.$?]*\b(?:host(?:name)?|origin)\b`
        + '|' + String.raw `\ballowed(?:Hosts|Origins)\b\s*[:=]\s*\[[^\]]{0,200}?` + LOOPBACK_NAME, 'i');
    // The same check written with a named list: const ALLOWED = ['localhost:3000', ...];
    // ALLOWED.includes(req.headers.host). Only lists made of loopback names count.
    const loopbackListCheck = (() => {
        const decl = new RegExp(String.raw `\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:new\s+Set\s*\(\s*)?\[([^\]]{0,300})\]`, 'g');
        const name = new RegExp('^' + LOOPBACK_NAME + '$', 'i');
        for (const d of code.matchAll(decl)) {
            const items = d[2].split(',').map(x => x.trim()).filter(Boolean);
            if (!items.length || !items.every(x => name.test(x)))
                continue;
            if (new RegExp(String.raw `\b` + d[1].replace(/\$/g, '\\$') + String.raw `\s*\.\s*(?:includes|has)\s*\([^)]{0,80}\b(?:host(?:name)?|origin)\b`, 'i').test(code))
                return true;
        }
        return false;
    })();
    const hostTrustIsLoopbackOnly = inFileGuard && (LOOPBACK_HOST_TRUST.test(code) || loopbackListCheck) && !authenticates(code) && !ctx.authAt;
    // Unreleased: a guard that rejects requests with no credential, found in this file or in a
    // module it imports (depth 1-2), wired on the MCP route. Named in the finding.
    const authNote = ctx.authAt ? `authentication was found at ${ctx.authAt}${ctx.authAt === ctx.importedAuthAt ? ' (imported)' : ''} (a guard that rejects requests without a credential, or an SDK auth provider); confirm every MCP route is behind it` : '';
    const spoofableNote = 'the Host/Origin check only accepts loopback names, and those headers are set by the caller: a remote machine can send "Host: localhost" and pass. The check stops browser DNS rebinding, not a direct remote caller. Bind 127.0.0.1, or authenticate';
    const guardNote = inFileGuard ? 'the file performs a manual Host/Origin check' : 'the project mounts the MCP SDK Host-validation middleware (confirm it covers this route)';
    // A serverless function (Vercel/Netlify/Workers/Next route handler) with no
    // listen() call is a public endpoint by deployment: there is no loopback to
    // protect, so browser-reachability rules are reported as a note.
    const serverless = !py && !/\.listen\s*\(|\bserve\s*\(\s*\{/.test(code) && /export\s+default\s+(?:async\s+)?function\s+handler\b|export\s+(?:async\s+function|const)\s+(?:GET|POST|OPTIONS)\b|export\s+default\s*\{\s*(?:async\s+)?fetch\b|export\s+const\s+config\s*=\s*\{[^}]*runtime/.test(code);
    // (0a) A loopback test done with a substring match lets other machines pass:
    // "fe80::1a2b" and "2001:db8::1" both contain "::1".
    for (const m of code.matchAll(py ? SUBSTR_LOOPBACK_PY : SUBSTR_LOOPBACK_JS)) {
        const idx = m.index ?? 0;
        add('transport', risky, idx, 'loopback test by substring — ordinary IPv6 addresses such as fe80::1a2b contain "::1", so other machines pass as local; normalise the address and compare it exactly (and check Host/Origin for browser requests)');
    }
    // (0b) CORS open to every origin on an MCP HTTP server, in a file that applies
    // no authentication: any website the user visits can call it and read replies.
    if (!py && projectMcpHttp && (mcpHttp || /['"`]\/(?:mcp|sse|messages?)\b/.test(code)) && !authenticates(code) && !manualHostCheck) {
        for (const m of code.matchAll(CORS_ANY)) {
            const idx = m.index ?? 0;
            if (inStr(idx) && !/Access-Control/.test(m[0]))
                continue;
            if (ctx.authAt) {
                add('transport', 'ok', idx, `CORS allows every origin on an MCP HTTP server, but ${authNote} — a page cannot present the credential; list your origins anyway`);
                continue;
            }
            if (serverless) {
                add('transport', 'ok', idx, 'CORS allows every origin on a serverless MCP handler with no authentication in this file — a public endpoint by deployment; confirm it is meant to be open to everyone');
                continue;
            }
            add('transport', risky, idx, `CORS allows every origin on an MCP HTTP server and this file ${OPTIONAL_AUTH.test(code) ? 'only authenticates when a credential is configured' : 'applies no authentication'} — any website the user visits can call the server and read its replies; restrict origins to the ones you serve, or require a token`);
        }
    }
    // (0c) 0.11.0: hand-written CORS that sends the caller's own Origin back. It allows every site just as
    // `*` does, and unlike `*` it also works with credentials.
    if ((py ? /\bFastMCP\b|mcp\.server|streamable[_-]?http/i.test(code) : projectMcpHttp && (mcpHttp || /['"`]\/(?:mcp|sse|messages?)\b/.test(code)))
        && !authenticates(code) && !manualHostCheck && !serverless && !ORIGIN_COMPARED.test(code)) {
        for (const m of code.matchAll(ORIGIN_ECHO)) {
            const idx = m.index ?? 0;
            const name = m[1] ?? m[2];
            if (name && !new RegExp('\\b' + esc(name) + '\\s*(?::[^=;\\n]+)?=\\s*[^;\\n]*\\b(?:headers?\\b[^;\\n]{0,30}\\borigin\\b)', 'i').test(code))
                continue;
            if (ctx.authAt) {
                add('transport', 'ok', idx, `CORS sends the caller's Origin back on an MCP HTTP server, but ${authNote} — list your origins anyway`);
                continue;
            }
            add('transport', risky, idx, "CORS sends the caller's own Origin back on an MCP HTTP server with no check of its value and no authentication in this file — every website the user visits is allowed, as with '*', and credentials are allowed too; compare the Origin with a list first");
        }
    }
    // ---- WebSocket transport: Origin/Host validation on the upgrade (CVE-2026-59950) ----
    // The MCP WebSocket transport must validate Host/Origin before accepting the
    // upgrade, or any page the user visits can open a socket to a localhost MCP
    // server and drive its tools (cross-site WebSocket hijacking). The Python mcp
    // SDK's websocket_server() had no such check before 1.28.1 — the HTTP
    // transports' TransportSecurityMiddleware was never applied to it. Gated to MCP
    // files to keep false positives near zero.
    // Both the MCP evidence and the guard evidence are per file / per socket: a
    // project-wide HTTP transport elsewhere does not make an unrelated dev or UI
    // socket an MCP transport, and HTTP Host-validation middleware (express /
    // createMcpExpressApp, enableDnsRebindingProtection, allowedHosts) never runs
    // on a WebSocket upgrade, so it does not count as a guard here.
    {
        const mcpMarker = mcpHttp || /\bMcpServer\b|FastMCP|@\w*\.?tool\b|['"`]\/mcp\b|modelcontextprotocol|from\s+mcp\b|websocket_server\s*\(/.test(code);
        const wsCtor = py
            ? /\bwebsocket_server\s*\(|\b(?:websocket|ws)\s*\.\s*accept\s*\(/g
            : /new\s+(?:WebSocketServer|WebSocket\s*\.\s*Server|ws\s*\.\s*Server)\s*\(|\.\s*handleUpgrade\s*\(/g;
        // Python: a TransportSecuritySettings(...) built with rebinding protection
        // switched off is not a guard; drop those calls before looking for one.
        const pyGuardCode = py ? code.replace(/\bTransportSecuritySettings\s*\((?:[^()]|\([^()]*\))*\benable_dns_rebinding_protection\s*=\s*False\b(?:[^()]|\([^()]*\))*\)/g, '') : code;
        const wsGuardInFile = authenticates(code)
            || (py ? /\bTransportSecuritySettings\s*\(|allowed_?origins|check_?origin|verify_?origin|headers\s*(?:\.\s*get\s*\(|\[)\s*['"](?:origin|host)['"]/i
                : /verifyClient|check_?Origin|verify_?Origin|originAllowed|isAllowedOrigin|allowedOrigins|\b(?:validate|check|verify|assert)(?:Host|Origin)\w*\s*\(|req(?:uest)?\s*\.\s*headers\s*(?:\.\s*(?:origin|host)\b|\[\s*['"`](?:origin|host)['"`])/i).test(pyGuardCode);
        if (mcpMarker)
            for (const m of code.matchAll(wsCtor)) {
                const idx = m.index ?? 0;
                if (inStr(idx))
                    continue;
                const opts = /^new\b/.test(m[0]) ? callArg(code, code.indexOf('(', idx)) : '';
                if (wsGuardInFile || /\bverifyClient\b/.test(opts))
                    add('transport', 'ok', idx, 'WebSocket MCP transport; this file validates Host/Origin or authenticates before accepting the upgrade (confirm it covers this socket)');
                else
                    add('transport', risky, idx, 'WebSocket MCP transport accepts upgrades with no Host/Origin check in this file — a page on any site the user visits can open a socket to a localhost MCP server and call its tools (cross-site WebSocket hijacking; cf. CVE-2026-59950); validate Host/Origin before accept: pass TransportSecuritySettings on the Python SDK, or verifyClient / an Origin allowlist in JS (HTTP Host-validation middleware does not run on the upgrade)');
            }
    }
    if (!py && mcpHttp) {
        // (1) StreamableHTTPServerTransport constructed without DNS-rebinding protection.
        for (const m of code.matchAll(/new\s+StreamableHTTPServerTransport\s*\(/g)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            const opts = callArg(code, code.indexOf('(', idx));
            if (/\benableDnsRebindingProtection\s*:\s*true\b/.test(opts))
                add('transport', 'ok', idx, 'StreamableHTTPServerTransport with enableDnsRebindingProtection: true');
            else if (manualHostCheck)
                add('transport', 'ok', idx, `StreamableHTTPServerTransport without the SDK flag, but ${guardNote}${inFileGuard ? ' (confirm it is an allowlist)' : ''}`);
            else if (authenticates(code))
                // DNS rebinding lets a browser page reach the server as same-origin, but a
                // request that must carry a bearer token / API key the page does not hold
                // still fails. With auth in this file the rebinding path dead-ends at a 401,
                // so this is a hardening note, not a risky exposure. (Confirm every tool
                // route is actually behind that auth, not just some of them.)
                add('transport', 'ok', idx, 'StreamableHTTPServerTransport without enableDnsRebindingProtection: true, but this file authenticates requests — DNS rebinding dead-ends at auth; set the flag anyway as defence in depth, and confirm every route is behind the check');
            else if (ctx.authAt)
                add('transport', 'ok', idx, `StreamableHTTPServerTransport without enableDnsRebindingProtection: true, but ${authNote} — DNS rebinding dead-ends at auth; set the flag anyway as defence in depth`);
            else if (serverless)
                add('transport', 'ok', idx, 'StreamableHTTPServerTransport in a serverless handler (public endpoint; DNS rebinding does not apply)');
            else
                add('transport', risky, idx, 'StreamableHTTPServerTransport constructed without enableDnsRebindingProtection: true — a page on another origin can reach this server via DNS rebinding; set enableDnsRebindingProtection: true with allowedHosts/allowedOrigins');
        }
        // (2) HTTP listener bind host: omitted / callback-as-2nd-arg / 0.0.0.0 == all interfaces.
        const CB_NAME = /^(?:cb|callback|done|listener|fn|next|resolve|onListen|onListening)$/i;
        for (const m of code.matchAll(/\.listen\s*\(/g)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            const args = argList(callArg(code, code.indexOf('(', idx)));
            // listen({ port, host }) / listen({ path }) / listen('/run/app.sock'): the first argument
            // carries the address. A path is a Unix socket or named pipe, not a network bind.
            const first = (args[0] ?? '').trim();
            if (/^\{/.test(first) && /\bpath\s*:/.test(first) && !/\bport\s*:/.test(first)) {
                add('transport', 'ok', idx, 'listener on a Unix socket or named pipe (not a network bind)');
                continue;
            }
            if (/^['"`](?:\/|\\\\\.\\pipe\\)[^'"`]*['"`]$/.test(first)) {
                add('transport', 'ok', idx, 'listener on a Unix socket or named pipe (not a network bind)');
                continue;
            }
            // 0.9.10: listen(sock) / listen(socketPath(), cb): a variable or call named for a socket or
            // pipe path is a Unix socket too. Names that could be a port number (`socketPort`) are not matched.
            if (/^(?:[\w$.]*[._$])?(?:sock|socket|socketPath|sockPath|socketFile|sockFile|pipe|pipeName|pipePath|ipcPath|unixPath|SOCK|SOCKET|SOCKET_PATH|SOCK_PATH|SOCKET_FILE|PIPE_NAME|PIPE_PATH|IPC_PATH|UNIX_PATH)(?:\s*\(\s*\))?$/.test(first)) {
                add('transport', 'ok', idx, 'listener on a Unix socket or named pipe (argument named as a socket path; not a network bind)');
                continue;
            }
            const objHost = /^\{/.test(first) ? (/\bhost(?:name)?\s*:\s*([^,}]+)/.exec(first)?.[1] ?? (/(?:^\{|,)\s*host(?:name)?\s*(?:,|\})/.test(first) ? 'host' : null)) : null;
            const host = (objHost ?? args[1] ?? '').trim();
            const literal = /^['"`]([^'"`]*)['"`]/.exec(host);
            // 0.11.0: `HOST || '0.0.0.0'`, or a name whose default is all interfaces: in this file, or as a
            // settings member (`config.host`) anywhere in the project.
            const viaDefault = !literal && (new RegExp('(?:\\|\\||\\?\\?)\\s*' + ALL_IF + '\\s*$').test(host)
                || (/^[A-Za-z_$][\w$]*$/.test(host) && hostDefaults(code).has(host))
                || (/^[\w$.]+\.([\w$]+)$/.test(host) && !/^process\.env\b/.test(host) && dottedHostIsOpen(host.split('.').pop(), code, facts.hosts)));
            const quoted = literal ?? (viaDefault ? ['', '0.0.0.0'] : null);
            const isCallbackLit = host !== '' && !quoted && /^(?:async\b|function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(host);
            const isNamedCb = args.length === 2 && !quoted && CB_NAME.test(host);
            const exposed = host === '' || /^(?:undefined|null|void\s+0)$/.test(host) || isCallbackLit || isNamedCb;
            if (quoted) {
                const h = quoted[1];
                if (/^(?:127\.0\.0\.1|localhost|::1|\[::1\])$/.test(h))
                    add('transport', 'ok', idx, `HTTP listener bound to loopback ('${h}')`);
                else if (/^(?:0\.0\.0\.0|::|\[::\]|)$/.test(h) && ctx.authAt)
                    add('transport', 'ok', idx, `HTTP listener on '${h || '0.0.0.0'}' (all interfaces), but ${authNote}`);
                else if (/^(?:0\.0\.0\.0|::|\[::\]|)$/.test(h) && hostTrustIsLoopbackOnly)
                    add('transport', risky, idx, `HTTP listener bound to '${h || '0.0.0.0'}' (all interfaces), and ${spoofableNote}`);
                else if (/^(?:0\.0\.0\.0|::|\[::\]|)$/.test(h))
                    add('transport', manualHostCheck ? 'ok' : risky, idx, manualHostCheck ? `HTTP listener on '${h || '0.0.0.0'}' but ${guardNote}` : `HTTP listener bound to '${h || '0.0.0.0'}' (all interfaces) — exposes MCP tools to the LAN; bind 127.0.0.1/localhost unless remote exposure is intended and authenticated`);
                else
                    add('transport', 'ok', idx, `HTTP listener bound to a configured host ('${h}')`);
            }
            else if (exposed && ctx.authAt) {
                add('transport', 'ok', idx, `HTTP listener with no explicit bind host (all interfaces), but ${authNote}`);
            }
            else if (exposed && hostTrustIsLoopbackOnly) {
                add('transport', risky, idx, `HTTP listener with no bind host (Node defaults to all interfaces), and ${spoofableNote}`);
            }
            else if (exposed) {
                add('transport', manualHostCheck ? 'ok' : risky, idx, manualHostCheck ? `HTTP listener with no explicit bind host, but ${guardNote}` : 'HTTP listener with no bind host (second arg is a callback or omitted) — Node defaults to 0.0.0.0 (all interfaces), exposing MCP tools to the LAN; pass 127.0.0.1/localhost as the host');
            }
            else {
                add('transport', 'ok', idx, 'HTTP listener bound to a configured host variable (confirm it defaults to loopback)');
            }
        }
    }
    else if (py && /\bFastMCP\b|streamable[_-]?http|mcp\.server|StreamableHTTP|SSEServerTransport/i.test(code)) {
        // Python: host bound to all interfaces — gated to real MCP HTTP files (a plain
        // Flask/Dash dashboard with app.run(host=...) is NOT an MCP transport). The host
        // can be set directly or via an os.getenv(..., "0.0.0.0") / os.environ.get(...,
        // "0.0.0.0") default fallback, and on uvicorn.run / mcp.run / app.run OR in the
        // FastMCP(...) constructor (FastMCP(host=...) is as exposing as mcp.run(host=...)).
        // Unreleased: an app built only to answer frames in-process (never handed to uvicorn,
        // serve() or run(transport=http) here or in a module that imports this one, and not
        // named in a deploy file) has no socket, so it is not a network exposure.
        const noListenerNote = 'no listener for this app exists in the repo (no uvicorn/serve/run(transport=...) here, in a module that imports it, or in a deploy file) — in-process use, not a network exposure; if you do serve it over HTTP, this finding applies';
        const ALL = '(?:0\\.0\\.0\\.0|::)';
        const LOOP = '(?:127\\.0\\.0\\.1|localhost)';
        const envDefault = (ip) => `os\\.(?:getenv|environ\\.get)\\s*\\([^)]*,\\s*['"]${ip}['"]\\s*\\)`;
        const allIface = new RegExp(`\\bhost\\s*=\\s*(?:['"]${ALL}['"]|${envDefault(ALL)})`);
        const loopHost = new RegExp(`\\bhost\\s*=\\s*(?:['"]${LOOP}['"]|${envDefault(LOOP)})`);
        const pyHosts = hostDefaults(code);
        const defaultsOpen = (opts) => {
            const h = /\bhost\s*=\s*(?:str\s*\(\s*)?([A-Za-z_][\w.]*)\s*(?:[,)]|$)/.exec(opts)?.[1];
            if (/\bhost\s*=[^,]*\bor\s+['"](?:0\.0\.0\.0|::)['"]/.test(opts))
                return true;
            if (!h)
                return false;
            return h.includes('.') ? dottedHostIsOpen(h.split('.').pop(), code, facts.hosts) : pyHosts.has(h);
        };
        for (const m of code.matchAll(/\b(?:uvicorn\.(?:run|Config)|FastMCP|[A-Za-z_][\w.]*\.run)\s*\(/g)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            const opts = callArg(code, code.indexOf('(', idx));
            const open = allIface.test(opts) || defaultsOpen(opts);
            if (open && ctx.authAt)
                add('transport', 'ok', idx, `MCP HTTP server bound to host='0.0.0.0' (all interfaces), but ${authNote}`);
            else if (open && ctx.pyNoListener)
                add('transport', 'ok', idx, `MCP server configured with host='0.0.0.0', but ${noListenerNote}`);
            else if (open)
                add('transport', risky, idx, "MCP HTTP server bound to host='0.0.0.0' (all interfaces) — exposes tools on the LAN; bind host='127.0.0.1' unless remote exposure is intended and authenticated");
            else if (loopHost.test(opts))
                add('transport', 'ok', idx, 'MCP HTTP server bound to a loopback host');
        }
        // 0.9.6: the two browser-reachability rules the JS side already has, for Python.
        // A Python MCP HTTP server is reachable from a web page the user visits when
        // (a) the SDK's DNS-rebinding protection is switched off, or (b) CORS lets
        // every origin read its replies. Either is a hardening note, not risky, when
        // the file authenticates every request (the page holds no credential).
        // 0.9.7: a 401 reply counts as authentication only next to a credential read
        // (within ~200 chars, either order). A bare `status_code=401` elsewhere in the
        // file (an upstream error passed through, say) no longer credits the file.
        const PY_CRED = String.raw `(?:authorization|x-api-key|api[_-]?key|bearer|token|credentials?|secret|password|www-authenticate|jwt)`;
        const PY_401 = String.raw `(?:\bstatus_code\s*=\s*401\b|\bHTTP_401_UNAUTHORIZED\b)`;
        const PY_AUTH = new RegExp(String.raw `\bheaders\s*\.\s*get\s*\(\s*['"](?:authorization|x-api-key)['"]|\b(?:HTTPBearer|OAuth2PasswordBearer|APIKeyHeader|AuthSettings|BearerAuthBackend)\s*\(|\btoken_verifier\s*=|` + PY_CRED + String.raw `[\s\S]{0,200}?` + PY_401 + '|' + PY_401 + String.raw `[\s\S]{0,200}?` + PY_CRED, 'i');
        const pyAuthed = authenticates(code) || (PY_AUTH.test(code) && !OPTIONAL_AUTH.test(code));
        // (a) TransportSecuritySettings(enable_dns_rebinding_protection=False)
        for (const m of code.matchAll(/\bTransportSecuritySettings\s*\(/g)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            const opts = callArg(code, code.indexOf('(', idx));
            if (/\benable_dns_rebinding_protection\s*=\s*True\b/.test(opts))
                add('transport', 'ok', idx, 'TransportSecuritySettings with enable_dns_rebinding_protection=True');
            else if (/\benable_dns_rebinding_protection\s*=\s*False\b/.test(opts)) {
                if (pyAuthed)
                    add('transport', 'ok', idx, 'DNS-rebinding protection is switched off (enable_dns_rebinding_protection=False), but this file authenticates requests — rebinding dead-ends at auth; switch it back on as defence in depth, and confirm every route is behind that auth');
                else if (ctx.authAt)
                    add('transport', 'ok', idx, `DNS-rebinding protection is switched off (enable_dns_rebinding_protection=False), but ${authNote} — rebinding dead-ends at auth; switch it back on as defence in depth`);
                else if (ctx.pyNoListener)
                    add('transport', 'ok', idx, `DNS-rebinding protection is switched off (enable_dns_rebinding_protection=False), but ${noListenerNote}`);
                else
                    add('transport', risky, idx, 'DNS-rebinding protection is switched off (enable_dns_rebinding_protection=False) on an MCP HTTP server with no authentication in this file — a page on any site the user visits can reach this server via DNS rebinding and call its tools; set it to True with allowed_hosts/allowed_origins');
            }
        }
        // (b) CORSMiddleware open to every origin, in a file that applies no authentication.
        for (const m of code.matchAll(/\bCORSMiddleware\b/g)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            // add_middleware(CORSMiddleware, ...) or Middleware(CORSMiddleware, ...): read the enclosing call.
            const open = code.lastIndexOf('(', idx);
            if (open < 0 || idx - open > 40)
                continue;
            const opts = callArg(code, open);
            // 0.9.7: a "*" entry anywhere in the list or tuple opens it (Starlette allows all origins if "*" is present).
            if (!/\ballow_origins\s*=\s*(?:[\[(][^\])]{0,300}?['"]\*['"]|['"]\*['"])|\ballow_origin_regex\s*=\s*r?['"]\^?\.\*\$?['"]/.test(opts))
                continue;
            if (pyAuthed)
                continue;
            if (ctx.authAt) {
                add('transport', 'ok', idx, `CORS allows every origin on an MCP HTTP server, but ${authNote} — a page cannot present the credential; list your origins anyway`);
                continue;
            }
            if (ctx.pyNoListener) {
                add('transport', 'ok', idx, `CORS allows every origin, but ${noListenerNote}`);
                continue;
            }
            add('transport', risky, idx, `CORS allows every origin on an MCP HTTP server and this file ${OPTIONAL_AUTH.test(code) ? 'only authenticates when a credential is configured' : 'applies no authentication'} — any website the user visits can call the server and read its replies; list the allowed origins or require a credential`);
        }
    }
    // ---- authz / credential hygiene (token-abuse threat: ARTEX, CI-token theft) ----
    // Low-severity review signals. Kept narrow to limit false positives.
    {
        const HAS_EXPIRY = /expiresIn|setExpirationTime\s*\(|['"]exp['"]\s*:|(?:^|[^.\w])exp\s*[:=]|expires_?in|max_?age|notAfter|\bttl\b/i.test(code);
        const SIGN = py ? /\bjwt\s*\.\s*encode\s*\(/g : /\bjwt\s*\.\s*sign\s*\(|\bnew\s+SignJWT\s*\(/g;
        if (!HAS_EXPIRY)
            for (const m of code.matchAll(SIGN)) {
                const idx = m.index ?? 0;
                if (inStr(idx))
                    continue;
                add('authz', risky, idx, 'token signed with no expiry in this file (no expiresIn / exp / setExpirationTime) \u2014 a leaked non-expiring token can be replayed indefinitely; set a short expiry and rotate');
            }
        // Unreleased: `client.redirectUris.includes(uri)` is Array membership (an exact match
        // against the registered list), not a substring test. A receiver named as a collection
        // (redirectUris, redirect_uri_list, allowedRedirectUrlSet) or declared as an array/Set
        // is read as a list when the method is includes/indexOf. String receivers keep firing,
        // and so does a string allowlist that "includes" the redirect URI.
        const declaredAsList = (name) => new RegExp(String.raw `\b${esc(name)}\s*(?::\s*(?:readonly\s+)?(?:string\[\]|Array<|Set<|ReadonlyArray<|List\[|list\[|set\[)[^=;\n]*)?(?:=|:)\s*(?:\[|new\s+Set\b|Object\.freeze\s*\(\s*\[|set\s*\(|frozenset\s*\()`).test(code);
        const declaredAsString = (name) => new RegExp(String.raw `\b(?:const|let|var)\s+${esc(name)}\s*(?::\s*string\s*)?=\s*['"\`]|\b${esc(name)}\s*:\s*string\b(?!\[)`).test(code);
        for (const m of code.matchAll(/\b(redirect_?ur[il]\w*)\s*\.\s*(startsWith|includes|indexOf|search)\s*\(/gi)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            const list = /(?:[^s]s|_?list|_?set|_?array|_?arr)$/i.test(m[1]) || declaredAsList(m[1]);
            if (list && /^(?:includes|indexOf)$/i.test(m[2]))
                continue;
            add('authz', risky, idx, 'redirect URI validated by prefix/substring (startsWith/includes) rather than an exact allowlist \u2014 bypassable (e.g. https://app.com.evil.com); match the full redirect_uri against an exact allowlist');
        }
        for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*\.\s*(?:includes|indexOf)\s*\(\s*(?:[\w$]+\s*\.\s*)?redirect_?ur[il]\w*\s*\)/gi)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            if (/^redirect_?ur[il]/i.test(m[1]) || !declaredAsString(m[1]))
                continue;
            add('authz', risky, idx, 'redirect URI validated by substring (a string allowlist .includes(redirect_uri)) rather than an exact allowlist \u2014 any substring of the allowed value passes; match the full redirect_uri against a list of exact values');
        }
        for (const m of code.matchAll(/\ballowed_?(?:origins|redirects|redirect_?uris|callbacks)\b\s*[:=]\s*\[[^\]]{0,200}?['"`]\*['"`]/gi)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            add('authz', risky, idx, "allowed origins/redirects list contains '*' (wildcard) \u2014 accepts any origin/redirect; list exact values");
        }
        // (4) an OAuth scope literal set to a wildcard
        for (const m of code.matchAll(/\bscopes?\b\s*[:=]\s*(?:\[[^\]]{0,120}?)?['"`][^'"`]{0,80}?\*/gi)) {
            const idx = m.index ?? 0;
            if (inStr(idx))
                continue;
            add('authz', risky, idx, "OAuth scope set to a wildcard ('*') \u2014 grants more than the client needs; request only the specific scopes used");
        }
        // (5) a secret/token compared with a non-constant-time equality check
        const CONST_TIME = /timingSafeEqual|compare_digest|safe_?compare|constantTimeCompare|\btsscmp\b|secure_?compare/i.test(code);
        if (!CONST_TIME) {
            const SECRET = "(?:api[_-]?keys?|apikey|client[_-]?secret|secret|auth[_-]?token|bearer[_-]?token|session[_-]?token|access[_-]?token|webhook[_-]?secret|x[_-]?api[_-]?key|\\btoken|signature|hmac|password|passwd)";
            const OTHER = "(?:process\\.env|req|request|ctx|headers|config|env|expected|stored|valid|correct|provided|incoming|actual)";
            const CMP = new RegExp("\\b" + SECRET + "\\w*\\s*(?:===?|!==?)\\s*(?!\\s*(?:undefined|null|''|\"\"|``)\\b)[\\w.$\\[\\]'\"-]*" + OTHER + "|\\b" + OTHER + "[\\w.$\\[\\]'\"-]*\\s*(?:===?|!==?)\\s*" + SECRET, "gi");
            // `tokenIssuer !== config.issuer`, `tokenType === expected`: the name contains a secret word
            // but the value is a public attribute of the token, not the secret itself.
            const NOT_SECRET = /(?:issuer|type|kind|url|uri|endpoint|scheme|prefix|audience|version|status|count|length|ttl|expir\w*)$/i;
            for (const m of code.matchAll(CMP)) {
                const idx = m.index ?? 0;
                if (inStr(idx))
                    continue;
                const sides = m[0].split(/\s*(?:===?|!==?)\s*/);
                if (sides.length === 2 && sides.some((side) => /(?:token|secret|key|signature|hmac|password|passwd)/i.test(side) && NOT_SECRET.test(side.replace(/[^\w$]+$/, ''))))
                    continue;
                add('authz', risky, idx, 'secret/token compared with === / == (not constant-time) \u2014 use crypto.timingSafeEqual / hmac.compare_digest to avoid a timing side-channel');
            }
        }
    }
    return out;
}
