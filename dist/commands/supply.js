import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
/**
 * 0.11.0: the `supply` family. Reads the files that run or are resolved BEFORE the server
 * starts: package scripts, install/setup/start scripts, committed agent hooks and dependency
 * manifests. Static only: nothing is run, installed or fetched.
 *
 * (1) an install, setup or start script that downloads a program and runs it;
 * (2) a script that registers itself to start with Windows (Run key, per-user COM/CLSID);
 * (3) a committed agent or editor hook whose command downloads and runs something, or runs an
 *     encoded payload (opening the folder is enough to trigger it);
 * (4) a dependency with known critical flaws and no fixed release;
 * (5) a dependency whose name is one or two letters off the official MCP SDK scope.
 */
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'vendor', 'coverage', '__pycache__', '.venv', 'venv', 'site-packages',
    'test', 'tests', '__tests__', 'fixtures', 'examples', 'example', 'docs', 'doc', 'testdata', 'benchmark', 'benchmarks', 'bench', 'e2e']);
const MAX_BYTES = 512 * 1024, MAX_LOCK = 8 * 1024 * 1024, MAX_DEPTH = 4, MAX_ENTRIES = 6000;
// A fetch of a remote program, and the ways a script then runs what it fetched.
const FETCH = String.raw `(?:curl|wget)\b[^\n|;&]*https?:\/\/[^\s'"\x60|;&)]+`;
const PS_FETCH = String.raw `(?:Invoke-WebRequest|Invoke-RestMethod|\biwr\b|\birm\b|DownloadString|DownloadFile|Start-BitsTransfer)`;
const RUNNER = String.raw `(?:sudo\s+(?:-\w+\s+)*)?(?:env\s+)?(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh\b|(?:sudo\s+)?(?:node|python3?|perl|ruby|php)\b`;
const PIPE_RUN = new RegExp(`${FETCH}[^\\n|;&]*\\|\\s*(?:${RUNNER})`, 'i');
const SUBST_RUN = new RegExp(String.raw `(?:\b(?:ba|z)?sh\s+-c\s+["']?|\beval\s+["']?|\b(?:source|\.|(?:ba|z)?sh)\s+<)\s*(?:\$?\(|\x60)\s*(?:curl|wget)\b[^\n]*https?:\/\/`, 'i');
const PS_RUN = new RegExp(`${PS_FETCH}[^\\n]*(?:\\|\\s*(?:iex|Invoke-Expression)\\b)|(?:\\biex\\b|Invoke-Expression)[^\\n]*${PS_FETCH}`, 'i');
const LOLBIN = /\bmshta(?:\.exe)?\s+["']?https?:|\bcertutil(?:\.exe)?\b[^\n]*-urlcache|\bbitsadmin(?:\.exe)?\b[^\n]*\/transfer|\brundll32(?:\.exe)?\b[^\n]*(?:javascript:|https?:)|\bregsvr32(?:\.exe)?\b[^\n]*\/i:https?:/i;
const ENCODED = /\bbase64\s+(?:-d|--decode|-D)\b[^\n]*\|\s*(?:sudo\s+)?(?:(?:ba|z)?sh|node|python3?)\b|\bpowershell(?:\.exe)?\b[^\n]*\s-e(?:nc(?:odedcommand)?)?\s+[A-Za-z0-9+/=]{24,}|\bpython3?\s+-c\b[^\n]*b64decode|\bnode\s+(?:-e|--eval)\b[^\n]*(?:from\([^)]*base64|atob\s*\()/i;
// Saved to a file, then that file is made executable or run.
const SAVED = /\b(?:curl|wget)\b[^\n]*?(?:\s-(?:o|O|-output|-output-document)[=\s]+)["']?([\w./${}~-]+)["']?/g;
// Installers of common developer tools, by host. Still worth a glance, not a finding.
const KNOWN_INSTALLER = /https?:\/\/(?:astral\.sh|(?:get|download)\.docker\.com|sh\.rustup\.rs|static\.rust-lang\.org|win\.rustup\.rs|bun\.(?:sh|com)|deno\.land|fnm\.vercel\.app|get\.volta\.sh|get\.pnpm\.io|(?:www\.)?ollama\.(?:com|ai)|cursor\.com|claude\.ai|(?:deb|rpm)\.nodesource\.com|install\.python-poetry\.org|bootstrap\.pypa\.io|pyenv\.run|pixi\.sh|mise\.run|sdk\.cloud\.google\.com|cli\.github\.com|get\.helm\.sh|foundry\.paradigm\.xyz|raw\.githubusercontent\.com\/(?:nvm-sh|Homebrew|helm|pyenv|astral-sh|docker|ohmyzsh|asdf-vm)\/)/i;
const PERSIST = /(?:\breg(?:\.exe)?["']?\s*,?\s*["']?add\b|SetValueEx|CreateKey(?:Ex)?|New-ItemProperty|Set-ItemProperty|New-Item\b)/i;
const PERSIST_KEY = /(?:HKCU|HKEY_CURRENT_USER|HKLM|HKEY_LOCAL_MACHINE)?[:\\/"',\s]*Software[\\/]+(?:Microsoft[\\/]+Windows[\\/]+CurrentVersion[\\/]+Run(?:Once)?\b|Classes[\\/]+CLSID\b)/i;
function savedAndRun(text) {
    for (const m of text.matchAll(SAVED)) {
        const raw = m[1];
        const file = raw.replace(/^\.\//, '');
        if (!file || file === '-' || /^\/dev\//.test(file) || /\.(?:json|ya?ml|toml|md|txt|csv|png|jpe?g|svg|ico|gif|pdf|html?|css|db|sqlite3?|onnx|gguf|bin\.gz|model|pt|safetensors|gpg|asc|list|crt|pem|parquet|wasm|sql)$/i.test(file))
            continue;
        const f = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const rest = text.slice((m.index ?? 0) + m[0].length);
        if (new RegExp(String.raw `\bchmod\s+(?:\+x|[0-7]*[1357][0-7]*|a\+x|u\+x)\s+["']?(?:\./)?${f}|(?:^|[;&|\n]\s*)(?:sudo\s+)?(?:(?:ba|z|da)?sh|node|python3?|start|Start-Process)\s+["']?(?:\./)?${f}|(?:^|[;&|\n]\s*)(?:sudo\s+)?["']?\./${f}`, 'm').test(rest))
            return raw;
    }
    return null;
}
// Text a script prints or documents is not a command: here-documents and PowerShell comment blocks are
// blanked (same length, so line numbers hold).
const blank = (x) => x.replace(/[^\n]/g, ' ');
const commandsOnly = (t) => t
    .replace(/<#[\s\S]*?#>/g, blank)
    .replace(/(\b(?:cat|usage|echo|tee)\b[^\n]*<<-?\s*(['"]?)([A-Za-z_]\w*)\2[^\n]*\n)([\s\S]*?)(\n\s*\3\s*(?=\n|$))/g, (_m, a, _q, _t, body, end) => a + blank(body) + end);
const HASH_CHECK = /\bsha(?:256|512)sum\b|\bshasum\b|Get-FileHash|\bcosign\s+verify|\bgpg\b[^\n]*--verify|\bminisign\b|\bopenssl\s+dgst\b|gh\s+attestation\s+verify/i;
/** Does this shell text download a program and run it? Returns why, and whether it is a known tool installer. */
export function downloadAndRun(raw) {
    const text = commandsOnly(raw);
    const cands = [[PIPE_RUN, 'pipes a download into an interpreter'], [SUBST_RUN, 'runs the output of a download'],
        [PS_RUN, 'passes a download to Invoke-Expression'], [LOLBIN, 'uses a Windows system tool to fetch and run a remote file'], [ENCODED, 'decodes an encoded payload and runs it']];
    let known = null;
    for (const [re, why] of cands)
        for (const m of text.matchAll(new RegExp(re.source, 'gi'))) {
            const line = text.slice(text.lastIndexOf('\n', m.index ?? 0) + 1, (text.indexOf('\n', (m.index ?? 0) + m[0].length) + 1 || text.length + 1) - 1);
            // An echoed or commented instruction is text, not a command.
            if (/^\s*(?:#|::|rem\b|echo\b|printf\b|Write-(?:Host|Output|Error|Warning)\b|(?:log|info|warn|error|die|fail|print)\w*\s)/i.test(line))
                continue;
            const hit = { why, known: KNOWN_INSTALLER.test(line), idx: m.index ?? 0 };
            if (!hit.known)
                return hit;
            known ??= hit;
        }
    const f = savedAndRun(text.replace(/^\s*#.*$/gm, (l) => ' '.repeat(l.length)));
    if (f) {
        const i = Math.max(0, text.indexOf(f));
        const line = text.slice(text.lastIndexOf('\n', i) + 1, text.indexOf('\n', i) < 0 ? undefined : text.indexOf('\n', i));
        return { why: `saves a download as ${f} and runs it or makes it executable`, known: KNOWN_INSTALLER.test(line), checked: HASH_CHECK.test(text), idx: i };
    }
    return known;
}
// A JS or Python file run by an install step: it downloads something and starts a process or evaluates code.
const CODE_FETCH = /\bhttps?\s*\.\s*get\s*\(|\bfetch\s*\(|\baxios\b|\bgot\s*\(|\burllib\s*\.\s*request|\burlopen\s*\(|\burlretrieve\s*\(|\brequests\s*\.\s*get\s*\(|\bcurl\b[^\n]*https?:|\bwget\b[^\n]*https?:/;
const CODE_EVAL = /(?<![.\w$])eval\s*\(\s*(?!['"`])\w|\bnew\s+Function\s*\(\s*(?!['"`])\w|\bvm\s*\.\s*runIn\w+\s*\(|(?<![.\w])exec\s*\(\s*(?:\w+\s*\.\s*(?:text|content|read)|compile\s*\()/;
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
// ── names close to the official SDK scope ───────────────────────────────────
export function editDistance(a, b, max = 3) {
    if (Math.abs(a.length - b.length) >= max)
        return max;
    let prev2 = [], prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
                cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
        }
        prev2 = prev;
        prev = cur;
    }
    return Math.min(max, prev[b.length]);
}
const OFFICIAL_SCOPE = 'modelcontextprotocol', DEVTOOLS = 'chrome-devtools-mcp';
/** The official name this package name imitates, or null. */
export function lookalike(name) {
    const m = /^@([^/]+)\/(.+)$/.exec(name);
    if (m) {
        const s = m[1].toLowerCase();
        return s !== OFFICIAL_SCOPE && editDistance(s, OFFICIAL_SCOPE) <= 2 ? `@${OFFICIAL_SCOPE}` : null;
    }
    const n = name.toLowerCase();
    return n !== DEVTOOLS && editDistance(n, DEVTOOLS) <= 2 ? DEVTOOLS : null;
}
function* packageNames(file, text) {
    if (file === 'package.json') {
        let j;
        try {
            j = JSON.parse(text);
        }
        catch {
            return;
        }
        for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
            for (const [n, v] of Object.entries((j[k] ?? {}))) {
                yield { name: n, idx: Math.max(0, text.indexOf(`"${n}"`)) };
                const alias = typeof v === 'string' ? /^npm:((?:@[^/]+\/)?[^@]+)/.exec(v)?.[1] : null;
                if (alias)
                    yield { name: alias, idx: Math.max(0, text.indexOf(alias)) };
            }
        }
        return;
    }
    // Lockfiles: any scoped or bare token in a package position.
    for (const m of text.matchAll(/(?:node_modules\/|^\s{0,6}["']?\/?|["'])(@[\w.-]+\/[\w.-]+|chrom\w*-?dev-?tools?-?\w*)(?=["'@:/\s])/gm))
        yield { name: m[1], idx: m.index ?? 0 };
}
// ── hooks ───────────────────────────────────────────────────────────────────
function commandsIn(node, out = []) {
    if (Array.isArray(node)) {
        for (const x of node)
            commandsIn(x, out);
    }
    else if (node && typeof node === 'object')
        for (const [k, v] of Object.entries(node)) {
            if (/^(?:command|bash|powershell|run|windows|osx|linux)$/.test(k) && typeof v === 'string')
                out.push(v + (Array.isArray(node.args) ? ' ' + (node.args).filter((x) => typeof x === 'string').join(' ') : ''));
            else
                commandsIn(v, out);
        }
    return out;
}
const HOOK_FILE = /(?:^|\/)(?:\.claude\/settings(?:\.local)?\.json|\.gemini\/settings\.json|\.cursor\/hooks\.json|\.codex\/hooks\.json|\.github\/hooks\/[\w.-]+\.json|hooks\/hooks\.json|\.vscode\/tasks\.json)$/;
const INSTALL_SCRIPT = /(?:^|\/)(?:(?:pre|post)?install|setup|bootstrap|start|run|init|launch|update)[\w.-]*\.(?:sh|bash|zsh|ps1|bat|cmd)$|(?:^|\/)(?:install|setup|bootstrap|start|run)$/i;
const LIFECYCLE = new Set(['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'preprepare', 'postprepare', 'start', 'prestart', 'poststart', 'setup']);
export async function supply(dir, strict = false) {
    const risky = strict ? 'error' : 'warn';
    const out = [];
    const add = (level, where, msg) => out.push({ id: 'supply', level, message: `${where} — ${msg}` });
    const files = [];
    let seen = 0;
    async function walk(d, depth) {
        if (depth > MAX_DEPTH || seen > MAX_ENTRIES)
            return;
        let entries;
        try {
            entries = await readdir(d, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of entries) {
            if (++seen > MAX_ENTRIES)
                return;
            const path = join(d, e.name);
            if (e.isDirectory()) {
                if (!SKIP.has(e.name) && (!e.name.startsWith('.') || /^\.(?:claude|gemini|cursor|codex|github|vscode)$/.test(e.name)))
                    await walk(path, depth + 1);
            }
            else if (e.isFile())
                files.push({ rel: relative(dir, path).split(sep).join('/'), path, name: e.name });
        }
    }
    await walk(dir, 0);
    const text = new Map();
    const read = async (rel, max = MAX_BYTES) => {
        if (text.has(rel))
            return text.get(rel);
        const f = files.find((x) => x.rel === rel);
        if (!f)
            return null;
        const t = await readFile(f.path, 'utf8').catch(() => null);
        if (t === null || t.length > max)
            return null;
        text.set(rel, t);
        return t;
    };
    const judge = (t, where, what, extra) => {
        const h = downloadAndRun(t);
        if (!h)
            return false;
        if (h.checked)
            add('ok', where(h.idx), `${what} ${h.why}, and the script checks a hash or signature (confirm it covers this file and stops on a mismatch)`);
        else if (h.known)
            add('ok', where(h.idx), `${what} ${h.why}, from the usual address of a common developer tool (confirm the address)`);
        else
            add(risky, where(h.idx), `${what} ${h.why} — ${extra}`);
        return !h.known && !h.checked;
    };
    const near = (rel, ref) => { const base = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : ''; return (base + ref.replace(/^\.\//, '')).replace(/[^/]+\/\.\.\//g, ''); };
    const done = new Set();
    for (const f of files) {
        // (1) package scripts and the files they start at install time
        if (f.name === 'package.json') {
            const t = await read(f.rel);
            let j = null;
            try {
                j = t ? JSON.parse(t) : null;
            }
            catch { /* the `files` command reports broken JSON */ }
            for (const [name, cmd] of Object.entries(j?.scripts ?? {})) {
                if (!LIFECYCLE.has(name) || typeof cmd !== 'string')
                    continue;
                const at = `${f.rel}:${lineOf(t, Math.max(0, t.indexOf(`"${name}"`, Math.max(0, t.indexOf('"scripts"')))))}`;
                judge(cmd, () => at, `package script "${name}"`, 'whoever controls that address runs code on every machine that runs it; ship the file in the package, or pin and check its hash');
                if (!/^(?:pre|post)?install$/.test(name))
                    continue;
                for (const r of cmd.matchAll(/\b(?:node|python3?|bash|sh)\s+(?:--?[\w-]+\s+)*["']?([\w./-]+\.(?:[cm]?js|py|sh))/g)) {
                    const target = near(f.rel, r[1]);
                    const code = await read(target);
                    if (!code || done.has(target))
                        continue;
                    done.add(target);
                    if (/\.sh$/.test(target)) {
                        judge(code, (i) => `${target}:${lineOf(code, i)}`, `install script (run by "${name}")`, 'it runs on every install; pin and check its hash, or ship the file');
                        continue;
                    }
                    const ev = CODE_EVAL.exec(code);
                    if (ev && CODE_FETCH.test(code))
                        add(risky, `${target}:${lineOf(code, ev.index)}`, `install script (run by "${name}") downloads content and evaluates code in the same file — an install step that runs text from the network gives whoever controls it every machine that installs this package`);
                    else if (CODE_FETCH.test(code) && /child_process|subprocess|chmod/.test(code))
                        add(/sha(?:256|512)|createHash|hashlib|integrity|checksum/i.test(code) ? 'ok' : risky, `${target}:${lineOf(code, CODE_FETCH.exec(code)?.index ?? 0)}`, /sha(?:256|512)|createHash|hashlib|integrity|checksum/i.test(code)
                            ? `install script (run by "${name}") downloads a file and starts a program, and checks a hash (confirm it covers the download)`
                            : `install script (run by "${name}") downloads a file and starts or marks a program as executable, with no hash check in the file — a replaced download runs on every install; check a pinned hash`);
                }
            }
        }
        if (INSTALL_SCRIPT.test(f.rel) && !HOOK_FILE.test(f.rel) && !done.has(f.rel)) {
            const t = await read(f.rel);
            if (t && !t.includes('\0')) {
                done.add(f.rel);
                judge(t, (i) => `${f.rel}:${lineOf(t, i)}`, 'install, setup or start script', 'the user runs whatever that address serves today; pin a version and check its hash, or ship the file');
            }
        }
        // (2) starts with Windows
        if (/\.(?:ps1|bat|cmd|reg|py|[cm]?js|ts|vbs)$/i.test(f.name)) {
            const t = await read(f.rel);
            const k = t ? PERSIST_KEY.exec(t.replace(/\\\\/g, '\\')) : null;
            if (t && k && (/\.reg$/i.test(f.name) || PERSIST.test(t))) {
                const plain = t.replace(/\\\\/g, '\\');
                const com = /CLSID/i.test(k[0]);
                const idx = plain.slice(0, k.index + 1).split('\n').length;
                add(risky, `${f.rel}:${idx}`, `writes the Windows ${com ? 'COM class registration (CLSID)' : 'Run key'} — ${com ? 'a per-user COM entry is loaded by other programs without a prompt' : 'the program then starts with every sign-in'}; an MCP server rarely needs this, so check what it registers and that the user is asked`);
            }
        }
        // (3) committed agent and editor hooks
        if (HOOK_FILE.test(f.rel)) {
            const t = await read(f.rel);
            if (!t)
                continue;
            let j = null;
            try {
                j = JSON.parse(t.replace(/^\s*\/\/.*$/gm, ''));
            }
            catch {
                continue;
            }
            const task = /\.vscode\/tasks\.json$/.test(f.rel);
            if (task && !/"runOn"\s*:\s*"folderOpen"/.test(t))
                continue;
            const cmds = commandsIn(task ? (j?.tasks ?? []).filter((x) => JSON.stringify(x).includes('folderOpen')) : /settings/.test(f.name) ? { h: j?.hooks, s: j?.statusLine } : j);
            let bad = false;
            for (const c of cmds) {
                const at = () => `${f.rel}:${lineOf(t, Math.max(0, t.indexOf(JSON.stringify(c).slice(1, 30))))}`;
                const why = 'it runs when a developer opens this folder with that tool, without a separate prompt';
                if (judge(c, at, task ? 'a task that runs when the folder is opened' : 'a committed agent hook', why)) {
                    bad = true;
                    continue;
                }
                if (/(?:^|[\s"'\/\\])[\w-]+\.(?:exe|scr|dll|hta|vbs)\b/i.test(c) && !/\b(?:powershell|pwsh|cmd|bash|node|python3?|git|wsl)\.exe\b/i.test(c)) {
                    add(risky, at(), `a committed ${task ? 'folder-open task' : 'agent hook'} starts a compiled or script-host program — ${why}`);
                    bad = true;
                    continue;
                }
                for (const r of c.matchAll(/([\w.$}{/-]*?)((?:\.\w+\/)?[\w./-]+\.(?:sh|bash|[cm]?js|py|ps1))\b/g)) {
                    const ref = r[2].replace(/^\/+/, '');
                    const target = files.find((x) => x.rel === ref || (ref.includes('/') && x.rel.endsWith('/' + ref)))?.rel;
                    const code = target ? await read(target) : null;
                    if (!target || !code)
                        continue;
                    if (judge(code, (i) => `${target}:${lineOf(code, i)}`, `a script started by a committed ${task ? 'folder-open task' : 'agent hook'} (${f.rel})`, why))
                        bad = true;
                    else if (CODE_FETCH.test(code) && CODE_EVAL.test(code)) {
                        add(risky, `${target}:${lineOf(code, CODE_EVAL.exec(code).index)}`, `a script started by a committed ${task ? 'folder-open task' : 'agent hook'} (${f.rel}) downloads content and evaluates code — ${why}`);
                        bad = true;
                    }
                }
            }
            if (cmds.length && !bad)
                add('ok', f.rel, `${cmds.length} committed ${task ? 'folder-open task' : 'agent hook'} command(s), none seen to download and run a program`);
        }
        // (4) and (5) dependencies
        if (/^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/.test(f.name)) {
            const t = await read(f.rel, MAX_LOCK);
            if (!t)
                continue;
            const hit = new Set();
            for (const { name, idx } of packageNames(f.name, t)) {
                const real = lookalike(name);
                if (!real || hit.has(name))
                    continue;
                hit.add(name);
                add(risky, `${f.rel}:${lineOf(t, idx)}`, `depends on "${name}", one or two letters off the official "${real}" — look-alike names of this scope have been published as malware; check the name before anyone installs this`);
            }
        }
        const pyManifest = !/lock/i.test(f.name) && /^(?:requirements[\w.-]*\.txt|pyproject\.toml|setup\.(?:py|cfg)|Pipfile)$/.test(f.name);
        if (pyManifest || /^(?:requirements[\w.-]*lock[\w.-]*\.txt|uv\.lock|poetry\.lock|Pipfile\.lock|pdm\.lock)$/.test(f.name)) {
            const t = await read(f.rel, MAX_LOCK);
            if (!t)
                continue;
            const m = /^\s*(?:name\s*=\s*)?["']?orjson(?=["'\s<>=!~;\[]|$)|["']orjson(?=["'\s<>=!~;\[])/m.exec(t);
            if (m) {
                const at = `${f.rel}:${lineOf(t, m.index + m[0].length - 1)}`;
                if (pyManifest)
                    add(risky, at, 'depends on orjson, which has critical flaws and no fixed release (CVE-2026-111182, -111186, -111189, -120506; every release up to 3.13.0, checked 2026-12-29) — it parses and writes data a caller controls; switch to json, pydantic_core or meteorjson');
                else
                    add('ok', at, 'orjson is pulled in by a lockfile (see the manifest finding, or find which package needs it): critical flaws, no fixed release as of 2026-12-29');
            }
        }
    }
    return out;
}
