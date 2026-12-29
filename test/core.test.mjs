import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtemp, cp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { files, tools, published, sinks, bridge, readonly, HttpError, parseArgs } from '../dist/index.js';
const fixture = name => resolve('test/fixtures', name);
const cmd = `"${process.execPath}" "${fixture('fake-server.mjs')}"`;
const declared = ['alpha', 'beta', 'gamma'].map(name => ({ name, description: `${name} tool` }));
const mismatch = ['version-mismatch','mcpname-missing','mcpname-mismatch','npm-identifier-mismatch','npm-package-version-mismatch','mcpb-sha-mismatch','schema-missing','registry-type-snake'];
for (const [name, code] of [['good',0], ...mismatch.map(n => [n,1]), ['no-package-json',2], ['only-package-json',0]]) {
  test(`files ${name}`, async () => assert.equal((await files(fixture(name))).exitCode, code));
  test(`CLI JSON ${name}`, () => {
    const run = spawnSync(process.execPath, ['dist/cli.js','files',fixture(name),'--json'], { encoding:'utf8' });
    assert.equal(run.status, code, run.stderr);
    const output = JSON.parse(run.stdout); assert.equal(output.command,'files'); assert.equal(typeof output.ok,'boolean');
    assert.ok(Array.isArray(output.results)); for (const r of output.results) { assert.equal(typeof r.id,'string'); assert.equal(typeof r.message,'string'); assert.ok(['ok','warn','error','skip'].includes(r.level)); }
  });
}
for (const [name, env, code, warning] of [
  ['matching',{},0], ['extra',{FAKE_TOOLS:JSON.stringify([...declared,{name:'extra'}])},1],
  ['missing',{FAKE_TOOLS:JSON.stringify(declared.slice(1))},1],
  ['description drift',{FAKE_TOOLS:JSON.stringify(declared.map(t => ({...t,description:'changed'})))},0,'description'],
  ['timeout',{FAKE_MODE:'timeout'},2], ['crash',{FAKE_MODE:'exit'},2], ['pagination',{PAGE_SIZE:'1'},0]
]) test(`tools ${name}`, async () => { const o = await tools(fixture('good'),{cmd,env,timeout:name === 'timeout' ? 150 : 3000}); assert.equal(o.exitCode,code,JSON.stringify(o)); if (warning) assert.ok(o.report.results.some(r=>r.id===warning && r.level==='warn')); if(name==='pagination') assert.match(o.report.results[0].message,/3 tools/); });
test('README count, absent tool and generated description warnings', async () => {
  const dir = await mkdtemp(join(tmpdir(),'ship-check-'));
  try { await cp(fixture('good'),dir,{recursive:true}); await writeFile(join(dir,'README.md'),'9 tools');
    const m=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));m.tools_generated=true;m.tools[0].description='changed';await writeFile(join(dir,'manifest.json'),JSON.stringify(m));
    const o=await tools(dir,{cmd});assert.equal(o.exitCode,0);for(const id of ['README count','README tools','description'])assert.ok(o.report.results.some(r=>r.id===id&&r.level==='warn')); assert.match(o.report.results.find(r=>r.id==='description').message,/tools_generated/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
test('manifest fallback command and whitespace normalization',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ship-check-'));try{await cp(fixture('good'),dir,{recursive:true});await cp(fixture('fake-server.mjs'),join(dir,'fake-server.mjs'));const m=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));m.server={mcp_config:{command:process.execPath,args:['${__dirname}/fake-server.mjs']}};m.tools[0].description=' alpha  tool\n';await writeFile(join(dir,'manifest.json'),JSON.stringify(m));const o=await tools(dir);assert.equal(o.exitCode,0);assert.ok(!o.report.results.some(r=>r.id==='description'));}finally{await rm(dir,{recursive:true,force:true});}
});
test('tools no manifest warns and missing command cannot run',async()=>{assert.equal((await tools(fixture('good'))).exitCode,2);const o=await tools(fixture('only-package-json'),{cmd});assert.equal(o.exitCode,0);assert.ok(o.report.results.some(r=>r.message==='manifest declares no tools'));});
function stub(latest='1.2.0',name='io.demo/example') { return async url => url.includes('registry.npmjs.org') ? {'dist-tags':{latest},versions:{[latest]:{mcpName:name}}} : {server:{version:'1.2.0'}}; }
for(const [name,get,code] of [['sync',stub(),0],['npm newer',stub('1.3.0'),1],['missing mcpName',stub('1.2.0',null),1],['network',async()=>{throw new Error('offline')},2],['404',async()=>{throw new HttpError(404)},0],['local newer',stub('1.1.0'),0]])test(`published ${name}`,async()=>{const o=await published(fixture('good'),{fetchJson:get,glama:false});assert.equal(o.exitCode,code);if(name==='404')assert.ok(o.report.results.some(r=>r.level==='warn'));if(name==='local newer')assert.match(o.report.results[0].message,/unpublished local version/);});
test('error beats network failure',async()=>assert.equal((await published(fixture('good'),{glama:false,fetchJson:async url=>{if(url.includes('npmjs'))return stub('2.0.0')(url);throw new Error('offline')}})).exitCode,1));
test('Glama failure is best effort',async()=>assert.equal((await published(fixture('good'),{glamaUrl:'https://example.test',fetchJson:async url=>{if(url.includes('example.test'))throw new Error('offline');return stub()(url)}})).exitCode,0));
test('CLI bad args and human output',()=>{for(const args of [[],['bad'],['files','--timeout','1'],['tools','--timeout','0'],['tools','--env','bad']])assert.equal(spawnSync(process.execPath,['dist/cli.js',...args]).status,2);const r=spawnSync(process.execPath,['dist/cli.js','files',fixture('good')],{encoding:'utf8'});assert.match(r.stdout,/✔/);assert.match(r.stdout,/PASS/);for(const flag of ['--help','--version'])assert.equal(spawnSync(process.execPath,['dist/cli.js',flag]).status,0);});
test('args env equals and globals',()=>{const a=parseArgs(['--json','tools','--env','KEY=a=b','--env','SECOND=2']);assert.equal(a.env.KEY,'a=b');assert.equal(a.env.SECOND,'2');assert.equal(a.json,true);});

for (const name of ['deadline-desk', 'loop-desk', 'warranty-desk', 'cursor']) {
  test(`Agent Plugin ${name}: files and published without npm`, async () => {
    const dir = fixture(`plugin-${name}`), urls = [];
    const f = await files(dir);
    assert.equal(f.exitCode, 0, JSON.stringify(f));
    assert.ok(f.report.results.some(r => r.id === 'MCP URL' && r.level === 'ok'));
    const p = await published(dir, { glama: false, fetchJson: async url => {
      urls.push(url); return { server: { version: '1.2.0' } };
    }});
    assert.equal(p.exitCode, 0, JSON.stringify(p));
    assert.ok(p.report.results.some(r => r.id === 'npm' && r.level === 'skip'));
    assert.equal(urls.length, name === 'cursor' ? 1 : 0);
    assert.ok(urls.every(url => url.includes('registry.modelcontextprotocol.io')));
    const cli = spawnSync(process.execPath, ['dist/cli.js', 'files', dir], { encoding: 'utf8' });
    assert.equal(cli.status, 0); assert.match(cli.stdout, /skipping npm-only/);
  });
}
for (const [name, mutate, id] of [
  ['version', async dir => { const file=join(dir,'server.json'); const d=JSON.parse(await readFile(file)); d.version='2.0.0'; await writeFile(file,JSON.stringify(d)); }, 'version'],
  ['name', async dir => { const file=join(dir,'server.json'); const d=JSON.parse(await readFile(file)); d.name='io.demo/other'; await writeFile(file,JSON.stringify(d)); }, 'name'],
  ['URL drift', async dir => { const file=join(dir,'server.json'); const d=JSON.parse(await readFile(file)); d.remotes[0].url='https://other.test/mcp'; await writeFile(file,JSON.stringify(d)); }, 'MCP URL agreement'],
  ['insecure URL', async dir => { const file=join(dir,'.mcp.json'); const d=JSON.parse(await readFile(file)); d.mcpServers.example.url='http://example.test/mcp'; await writeFile(file,JSON.stringify(d)); }, 'MCP URL'],
  ['malformed URL', async dir => { const file=join(dir,'.mcp.json'); const d=JSON.parse(await readFile(file)); d.mcpServers.example.url='invalid'; await writeFile(file,JSON.stringify(d)); }, 'MCP URL']
]) test(`Agent Plugin rejects ${name} in files and published`, async () => {
  const dir=await mkdtemp(join(tmpdir(),'ship-plugin-'));
  try {
    await cp(fixture('plugin-cursor'),dir,{recursive:true}); await mutate(dir);
    for (const result of [await files(dir), await published(dir,{glama:false,fetchJson:async()=>({server:{version:'1.2.0'}})})]) {
      assert.equal(result.exitCode,1,JSON.stringify(result));
      assert.ok(result.report.results.some(r=>r.id===id && r.level==='error'));
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
});
test('malformed plugin JSON remains an execution error', async () => {
  const dir=await mkdtemp(join(tmpdir(),'ship-plugin-'));
  try { await writeFile(join(dir,'plugin.json'),'{'); assert.equal((await files(dir)).exitCode,2); }
  finally { await rm(dir,{recursive:true,force:true}); }
});

// ---- sinks: static Safe Sinks scan (modeled on istanbulmcp/kinocut/codex-supervisor) ----
test('sinks safe fixture: no risky shapes, sql recognized as parameterized', async () => {
  const o = await sinks(fixture('sinks-safe'));
  assert.equal(o.exitCode, 0, JSON.stringify(o.report));
  assert.ok(!o.report.results.some(r => r.level === 'warn' || r.level === 'error'), 'safe fixture must not warn');
  assert.ok(o.report.results.some(r => r.id === 'sql' && r.level === 'ok'));
  assert.ok(o.report.results.some(r => r.id === 'exec' && r.level === 'ok'));
});
test('sinks naive fixture: warns by default but does not fail the build', async () => {
  const o = await sinks(fixture('sinks-naive'));
  assert.equal(o.exitCode, 0);
  for (const id of ['exec', 'fs', 'sql']) assert.ok(o.report.results.some(r => r.id === id && r.level === 'warn'), `expected ${id} warn`);
  const warns = o.report.results.filter(r => r.level === 'warn');
  assert.ok(warns.some(r => /child_process\.exec.*interpolated/.test(r.message)), 'interpolated exec');
  assert.ok(warns.some(r => /shell: true/.test(r.message)), 'spawn shell:true');
  assert.ok(warns.some(r => /os\.system/.test(r.message)), 'os.system');
  assert.ok(warns.some(r => r.id === 'sql' && /f-string/.test(r.message)), 'f-string sql');
  assert.ok(warns.some(r => r.id === 'fs'), 'unguarded fs');
  // v2.3: child_process detected even when it is not the first import, and via dynamic import()
  assert.ok(warns.some(r => r.id === 'exec' && /exec_multiimport\.js/.test(r.message)), 'exec caught with child_process as a later import');
  assert.ok(warns.some(r => r.id === 'exec' && /exec_dynimport\.js/.test(r.message)), 'exec caught via dynamic import()');
  // v2.5: a regex literal with quotes must not hide exec on the lines below it
  assert.ok(warns.some(r => r.id === 'exec' && /regex_quote_then_exec\.js:8/.test(r.message)), 'exec caught despite a quote inside a regex literal above it');
  assert.ok(!warns.some(r => r.id === 'exec' && /regex_quote_then_exec\.js:4/.test(r.message)), 'the RegExp .exec() line is not flagged as child_process.exec');
  // v2.5: promisify(exec) and thin-wrapper aliases are treated as exec
  assert.ok(warns.some(r => r.id === 'exec' && /exec_wrapper_alias\.js:4/.test(r.message)), 'promisify(exec) alias call caught');
  assert.ok(warns.some(r => r.id === 'exec' && /exec_wrapper_alias\.js:8/.test(r.message)), 'thin-wrapper alias call caught');
});
test('sinks naive fixture: --strict promotes risky shapes to errors and fails', async () => {
  const o = await sinks(fixture('sinks-naive'), { strict: true });
  assert.equal(o.exitCode, 1);
  for (const id of ['exec', 'fs', 'sql']) assert.ok(o.report.results.some(r => r.id === id && r.level === 'error'), `expected ${id} error`);
});
test('sinks: no source to scan is a skip, not a failure', async () => {
  const o = await sinks(fixture('only-package-json'));
  assert.equal(o.exitCode, 0);
  assert.ok(o.report.results.some(r => r.level === 'skip'));
});
test('sinks v2 regression: regex .exec, .join, prose SQL, homedir config all emit 0 warns', async () => {
  const o = await sinks(fixture('sinks-regress'), { strict: true }); // strict: any FP would become an error
  assert.equal(o.exitCode, 0, JSON.stringify(o.report));
  assert.ok(!o.report.results.some(r => r.level === 'warn' || r.level === 'error'), 'v2 must not flag any known false-positive pattern');
});
// ---- v0.3.2: SQL shape precision (status/error prose) without losing real interpolated SQL ----
const sqlWarnLines = (o, file) => o.report.results
  .filter(r => r.id === 'sql' && (r.level === 'warn' || r.level === 'error') && r.message.startsWith(file + ':'))
  .map(r => Number(r.message.slice(file.length + 1).split(' ')[0]));
test('sinks sql: status/error strings with "update set", "drop index", truncate(), DDL verb lists stay silent', async () => {
  const o = await sinks(fixture('sinks-sql-prose'), { strict: true });
  assert.deepEqual(sqlWarnLines(o, 'src/messages.ts'), [], 'no prose string is a SQL sink');
  assert.ok(!sqlWarnLines(o, 'src/store.py').includes(5), 'f"Current update set changed to ..." is a message');
});
test('sinks sql: real interpolated SQL is still flagged (UPDATE/DO UPDATE SET/DROP/TRUNCATE/long SELECT/concat/f-string)', async () => {
  const o = await sinks(fixture('sinks-sql-prose'));
  assert.deepEqual(sqlWarnLines(o, 'src/queries.ts'), [3, 4, 5, 6, 7, 14]);
  assert.deepEqual(sqlWarnLines(o, 'src/store.py'), [3, 4]);
  assert.equal(o.exitCode, 0, 'warn-level by default');
});
// ---- v2.7: exec member-access precision (db.exec / regex.exec) ----
test('sinks exec: a member-access .exec is not child_process, even when exec is imported', async () => {
  const o = await sinks(fixture('sinks-exec-member'), { strict: true });
  const execErrs = o.report.results.filter(r => r.id === 'exec' && r.level === 'error');
  // the two member-access calls must NOT be flagged
  assert.ok(!execErrs.some(r => /mixed\.ts:5\b/.test(r.message)), 'db.exec(sql) must not flag');
  assert.ok(!execErrs.some(r => /mixed\.ts:6\b/.test(r.message)), 're.exec(s) must not flag');
  // the genuine imported call and the namespace call MUST flag
  assert.ok(execErrs.some(r => /mixed\.ts:7\b/.test(r.message)), 'genuine exec(c) must flag');
  assert.ok(execErrs.some(r => /mixed\.ts:8\b/.test(r.message) && /cp\.exec/.test(r.message)), 'cp.exec(c) namespace must flag');
  assert.equal(execErrs.length, 2, 'exactly the two real shell calls, nothing else');
});

// ---- v2.6: transport exposure (MCP HTTP loopback bind + DNS-rebinding protection) ----
test('sinks transport: flags missing DNS-rebinding protection and all-interface binds (strict → error)', async () => {
  const o = await sinks(fixture('sinks-transport/bad'), { strict: true });
  assert.equal(o.exitCode, 1, JSON.stringify(o.report));
  const errs = o.report.results.filter(r => r.id === 'transport' && r.level === 'error');
  // StreamableHTTPServerTransport with no enableDnsRebindingProtection
  assert.ok(errs.some(r => /bad_streamable\.ts:5/.test(r.message) && /enableDnsRebindingProtection/.test(r.message)), 'missing DNS-rebinding protection');
  // listener with a callback as the 2nd arg (host omitted → 0.0.0.0)
  assert.ok(errs.some(r => /bad_streamable\.ts:8/.test(r.message) && /no bind host/.test(r.message)), 'callback-as-host listener');
  // explicit 0.0.0.0 literal bind (even though this file DOES set protection)
  assert.ok(errs.some(r => /bad_alliface\.ts:5/.test(r.message) && /all interfaces/.test(r.message)), 'explicit 0.0.0.0 bind');
  // Python uvicorn.run(host="0.0.0.0")
  assert.ok(errs.some(r => /bad_server\.py:5/.test(r.message) && /0\.0\.0\.0/.test(r.message)), 'python uvicorn 0.0.0.0');
});
test('sinks transport: protected transport + loopback bind is green', async () => {
  const o = await sinks(fixture('sinks-transport/good'), { strict: true });
  assert.equal(o.exitCode, 0, JSON.stringify(o.report));
  assert.ok(!o.report.results.some(r => r.level === 'warn' || r.level === 'error'), 'patched transport must not flag');
  assert.ok(o.report.results.some(r => r.id === 'transport' && r.level === 'ok' && /enableDnsRebindingProtection: true/.test(r.message)), 'protection recognized');
  assert.ok(o.report.results.some(r => r.id === 'transport' && r.level === 'ok' && /loopback host/.test(r.message)), 'python loopback recognized');
});
test('sinks transport: FastMCP(host=os.getenv(..., "0.0.0.0")) is flagged; loopback default is green (v2.7)', async () => {
  const bad = await sinks(fixture('sinks-transport/bad'), { strict: true });
  assert.ok(bad.report.results.some(r => r.id === 'transport' && r.level === 'error' && /fastmcp_env\.py:3/.test(r.message) && /0\.0\.0\.0/.test(r.message)), 'FastMCP host via getenv-default 0.0.0.0 must flag');
  const good = await sinks(fixture('sinks-transport/good'), { strict: true });
  assert.ok(good.report.results.some(r => r.id === 'transport' && r.level === 'ok' && /fastmcp_env\.py:3/.test(r.message)), 'FastMCP loopback getenv-default must be ok');
  assert.ok(!good.report.results.some(r => /fastmcp_env\.py/.test(r.message) && (r.level === 'warn' || r.level === 'error')), 'good FastMCP must not warn');
});
test('sinks transport: a plain non-MCP express listener is not gated in (near-zero FP)', async () => {
  const o = await sinks(fixture('sinks-regress'), { strict: true });
  assert.ok(!o.report.results.some(r => r.id === 'transport'), 'non-MCP express app.listen must not produce a transport result');
});
// ---- recall calibration against published MCP CVEs (technique reproductions, not vendor code) ----
// These assert the scanner catches the *shape* of real, disclosed MCP bugs. They do not
// change the scanner; a future miss here becomes a logged radar gap, not a silent regression.
test('sinks recall: DBHub CVE-2026-61742 shape — unauth MCP HTTP + Origin==Host reflected into ACAO is still flagged (the check is not a gate)', async () => {
  const o = await sinks(fixture('sinks-recall/dbhub-cve-2026-61742'), { strict: true });
  assert.equal(o.exitCode, 1, JSON.stringify(o.report));
  const errs = o.report.results.filter(r => r.id === 'transport' && r.level === 'error');
  assert.ok(errs.some(r => /server\.ts:10/.test(r.message) && /enableDnsRebindingProtection/.test(r.message)), 'missing DNS-rebinding protection flagged');
  assert.ok(errs.some(r => /server\.ts:24/.test(r.message) && /0\.0\.0\.0/.test(r.message)), '0.0.0.0 bind flagged');
  // §B#4a guarantee: an Origin/Host compare that only reflects into ACAO must NOT earn a gate credit.
  assert.ok(!o.report.results.some(r => r.id === 'transport' && r.level === 'ok'), 'the reflected Origin==Host check must not be credited as a Host/Origin gate');
});
test('sinks recall: LM Studio tool-schema RCE class — caller input into child_process.exec on an unauth server is flagged', async () => {
  const o = await sinks(fixture('sinks-recall/lmstudio-schema-exec'), { strict: true });
  assert.equal(o.exitCode, 1, JSON.stringify(o.report));
  assert.ok(o.report.results.some(r => r.id === 'exec' && r.level === 'error' && /server\.ts:12/.test(r.message)), 'tool-arg into exec flagged');
  assert.ok(o.report.results.some(r => r.id === 'transport' && r.level === 'error'), 'unauth all-interfaces MCP transport flagged');
});
test('sinks: comments and docstrings do not trigger', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ship-check-'));
  try {
    await writeFile(join(dir, 'a.js'), '// const x = exec(`rm ${y}`)\n/* fs.readFileSync(p) */\nexport const ok = 1;\n');
    await writeFile(join(dir, 'b.py'), '"""A docstring that says SELECT {x} and subprocess shell=True."""\nX = 1\n# os.system("rm " + z)\n');
    const o = await sinks(dir);
    assert.equal(o.exitCode, 0, JSON.stringify(o.report));
    assert.ok(!o.report.results.some(r => r.level === 'warn' || r.level === 'error'), 'commented/docstring code must not trigger');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('sinks CLI --json and --strict exit code', () => {
  const ok = spawnSync(process.execPath, ['dist/cli.js', 'sinks', fixture('sinks-naive'), '--json'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const report = JSON.parse(ok.stdout);
  assert.equal(report.command, 'sinks'); assert.ok(Array.isArray(report.results));
  for (const r of report.results) { assert.equal(typeof r.message, 'string'); assert.ok(['ok', 'warn', 'error', 'skip'].includes(r.level)); }
  const strict = spawnSync(process.execPath, ['dist/cli.js', 'sinks', fixture('sinks-naive'), '--strict'], { encoding: 'utf8' });
  assert.equal(strict.status, 1);
});
test('sinks: --strict is accepted for sinks and rejected elsewhere', () => {
  const a = parseArgs(['sinks', '.', '--strict']);
  assert.equal(a.command, 'sinks'); assert.equal(a.strict, true);
  assert.throws(() => parseArgs(['files', '.', '--strict']));
});

// ---- v0.3.0: bridge (mcp-remote pins and flags in client configs / install snippets) ----
const byServer = (o, id, server) => o.report.results.filter(r => r.id === id && r.details?.server === server);
test('bridge: each rule fires on the matching invocation', async () => {
  const o = await bridge(fixture('bridge-bad'));
  assert.equal(o.exitCode, 1);
  assert.equal(byServer(o, 'bridge-cve-2026-108716', 'acme-old-range')[0]?.level, 'warn', '0.14.3 without --device-code: warn');
  assert.match(byServer(o, 'bridge-cve-2026-108716', 'acme-old-range')[0].message, />= 0\.8\.0, < 0\.16\.6; the advisory record lists 0\.8\.0–0\.14\.3; fixed upstream in 0\.16\.6 \(e4dc371\)/);
  assert.match(byServer(o, 'bridge-cve-2026-108716', 'acme-old-range')[0].message, /upgrade to 0\.16\.6 or later/);
  assert.equal(byServer(o, 'bridge-cve-2026-108716', 'acme-device')[0]?.level, 'error', 'in range + --device-code: error');
  assert.equal(byServer(o, 'bridge-cve-2025-6514', 'acme-ancient')[0]?.level, 'error');
  assert.equal(byServer(o, 'bridge-allow-http', 'acme-cleartext')[0]?.level, 'error');
  assert.equal(byServer(o, 'bridge-unpinned', 'acme-floating')[0]?.level, 'info');
  assert.equal(byServer(o, 'bridge-unpinned', 'acme-range')[0]?.level, 'info', 'JSONC .vscode/mcp.json with a range pin');
  assert.equal(byServer(o, 'bridge-cve-2026-108716', 'acme-mid-device')[0]?.level, 'error', '0.16.5 + --device-code: still affected until 0.16.6');
  assert.equal(byServer(o, 'bridge-cve-2026-108716', 'acme-mid-range')[0]?.level, 'warn', '0.15.1 without --device-code: warn to upgrade');
  assert.equal(byServer(o, 'bridge-cve-2026-108716', 'acme-cleartext').length, 0, '0.16.6 is outside the affected range');
  assert.equal(byServer(o, 'bridge-device-code', 'acme-unpinned-device')[0]?.level, 'warn', 'unpinned + --device-code: pin 0.16.6 or later');
  assert.match(byServer(o, 'bridge-device-code', 'acme-unpinned-device')[0].message, /pin 0\.16\.6 or later/);
  assert.equal(byServer(o, 'bridge-device-code', 'acme-device').length, 0, 'no duplicate device-code warning when the CVE rule already fired');
  const md = o.report.results.find(r => r.id === 'bridge-cve-2026-108716' && r.details?.file === 'README.md');
  assert.equal(md?.details.line, 6, 'Markdown fenced snippet found at its line');
  assert.ok(!o.report.results.some(r => /patched/i.test(r.message)), 'never claims "patched"');
});
test('bridge --strict: warnings become errors, info stays info', async () => {
  const o = await bridge(fixture('bridge-bad'), { strict: true });
  assert.ok(!o.report.results.some(r => r.level === 'warn'));
  assert.equal(byServer(o, 'bridge-cve-2026-108716', 'acme-old-range')[0]?.level, 'error');
  assert.equal(byServer(o, 'bridge-unpinned', 'acme-floating')[0]?.level, 'info');
});
test('bridge: current pin, loopback --allow-http, look-alike packages and prose mentions stay green', async () => {
  const o = await bridge(fixture('bridge-good'), { strict: true });
  assert.equal(o.exitCode, 0, JSON.stringify(o.report));
  assert.ok(!o.report.results.some(r => r.level === 'error' || r.level === 'warn'));
  assert.equal(byServer(o, 'bridge-allow-http', 'acme-local')[0]?.level, 'ok');
  assert.ok(!o.report.results.some(r => ['decoy-a', 'decoy-b'].includes(r.details?.server)), 'my-mcp-remote-helper / @acme/mcp-remote are not mcp-remote');
  assert.ok(!o.report.results.some(r => r.details?.spec === '0.14.3'), 'a version mentioned in prose is not an install instruction');
  assert.match(o.report.results[0].message, /4 mcp-remote invocation/);
  const fixed = byServer(o, 'bridge-pin', 'acme-device-fixed')[0];
  assert.equal(fixed?.level, 'ok', '0.16.6 + --device-code is fixed upstream');
  assert.match(fixed.message, /includes the fix: CVE-2026-108716 fixed in 0\.16\.6/);
  assert.equal(byServer(o, 'bridge-device-code', 'acme-device-fixed').length, 0);
});
test('bridge: no invocations is a pass', async () => {
  const o = await bridge(fixture('bridge-none'));
  assert.equal(o.exitCode, 0);
  assert.match(o.report.results[0].message, /no mcp-remote invocations found/);
});
test('bridge CLI: --json output and exit code; args gate flags', () => {
  const run = spawnSync(process.execPath, ['dist/cli.js', 'bridge', fixture('bridge-bad'), '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.equal(JSON.parse(run.stdout).command, 'bridge');
  assert.equal(parseArgs(['bridge', '.', '--strict']).strict, true);
  assert.throws(() => parseArgs(['bridge', '--cmd', 'x']), /not supported by bridge/);
});
// ---- v0.3.1: bridge recall (inline runner commands, unfenced JSON configs) without prose false positives ----
test('bridge: inline runner commands in prose are found at their line', async () => {
  const o = await bridge(fixture('bridge-inline'));
  const at = (id, line) => o.report.results.find(r => r.id === id && r.details?.file === 'README.md' && r.details?.line === line);
  assert.equal(at('bridge-cve-2026-108716', 3)?.level, 'warn', '`npx -y mcp-remote@0.14.3 <url>` in a code span');
  assert.equal(at('bridge-unpinned', 5)?.level, 'info', '`bunx mcp-remote <url>` in a code span');
  assert.equal(at('bridge-pin', 7)?.level, 'ok', '``… pnpm dlx mcp-remote@0.1.37 <url>`` (double-backtick span, runner mid-command)');
});
test('bridge: an unfenced JSON client config in Markdown is read as a config', async () => {
  const o = await bridge(fixture('bridge-inline'));
  const unpinned = byServer(o, 'bridge-unpinned', 'acme-unfenced')[0];
  assert.equal(unpinned?.level, 'info');
  assert.equal(unpinned.details.line, 22, 'line of the mcp-remote arg inside the unfenced block');
  assert.equal(byServer(o, 'bridge-allow-http', 'acme-unfenced')[0]?.level, 'ok', 'loopback --allow-http');
});
test('bridge: prose mentions, runner-less or URL-less spans, look-alikes and non-JSON braces stay silent', async () => {
  const o = await bridge(fixture('bridge-inline'), { strict: true });
  assert.match(o.report.results[0].message, /4 mcp-remote invocation/, 'exactly 3 inline + 1 unfenced');
  const lines = o.report.results.filter(r => r.details?.file === 'README.md').map(r => r.details.line);
  for (const l of [11, 12, 13, 14]) assert.ok(!lines.includes(l), `line ${l} is prose, not an instruction`);
  assert.ok(!o.report.results.some(r => r.id === 'bridge-cve-2025-6514'), 'mcp-remote@0.1.10 only appears in prose');
});
test('bridge fixtures stay generic (example.com / localhost URLs, acme-* server names)', async () => {
  const { readdir } = await import('node:fs/promises');
  for (const d of ['bridge-bad', 'bridge-good', 'bridge-none', 'bridge-inline']) {
    for (const f of await readdir(fixture(d), { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const text = await readFile(join(f.parentPath ?? f.path, f.name), 'utf8');
      for (const n of text.match(/"([\w.-]+)"\s*:\s*\{/g) ?? []) assert.match(n, /"(mcpServers|servers|acme[\w-]*|decoy-[ab])"/, `${d}/${f.name}: server name ${n} must be generic`);
      for (const u of text.match(/https?:\/\/[^\s"'`)]+/g) ?? []) assert.match(u, /^https?:\/\/(mcp\.example\.com|localhost)(:\d+)?\//, `${d}/${f.name}: ${u}`);
    }
  }
});


// ---- v0.4.0: readonly (where a SQL server's read-only promise is enforced) ----
const roLevels = async (name, opts) => { const o = await readonly(fixture(`readonly-${name}`), opts); return { o, ids: Object.fromEntries(o.report.results.map(r => [r.id, r.level])) }; };

test('readonly: text checks only (TS, pg) warn as readonly-illusion with locations', async () => {
  const { o, ids } = await roLevels('illusion');
  assert.equal(ids['readonly-illusion'], 'warn'); assert.equal(o.exitCode, 0);
  const r = o.report.results.find(x => x.id === 'readonly-illusion');
  assert.match(r.message, /src\/index\.ts:\d+ prefix check/); assert.match(r.message, /not a verdict/);
});
test('readonly: --strict makes text-only guards an error (exit 1)', async () => {
  const { o, ids } = await roLevels('illusion', { strict: true });
  assert.equal(ids['readonly-illusion'], 'error'); assert.equal(o.exitCode, 1);
});
test('readonly: a READ ONLY transaction is ok even with a prefix check alongside', async () => {
  const { o, ids } = await roLevels('enforced');
  assert.equal(ids['readonly-enforced'], 'ok'); assert.ok(!('readonly-illusion' in ids)); assert.equal(o.exitCode, 0);
});
test('readonly: a SQL parser guard without DB enforcement is info', async () => {
  const { ids } = await roLevels('parser');
  assert.equal(ids['readonly-parser'], 'info');
});
test('readonly: Python startswith tuple + keyword denylist (psycopg) warns', async () => {
  const { ids } = await roLevels('py-illusion');
  assert.equal(ids['readonly-illusion'], 'warn');
});
test('readonly: no SQL driver skips', async () => {
  const { ids } = await roLevels('none');
  assert.deepEqual(Object.values(ids), ['skip']);
});
test('readonly: the TypeScript readonly keyword is not enforcement', async () => {
  const { ids } = await roLevels('tskeyword');
  assert.equal(ids['readonly-illusion'], 'warn'); assert.ok(!('readonly-enforced' in ids));
});
test('readonly: REST/tool verb lists ("create","update") are not SQL guards', async () => {
  const { ids } = await roLevels('verbs');
  assert.equal(ids['readonly-unguarded'], 'info'); assert.ok(!('readonly-illusion' in ids));
});
test('readonly: CLI accepts --strict and --json', () => {
  const run = spawnSync(process.execPath, ['dist/cli.js', 'readonly', fixture('readonly-illusion'), '--strict', '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 1); const out = JSON.parse(run.stdout); assert.ok(out.results.some(r => r.id === 'readonly-illusion' && r.level === 'error'));
});
test('readonly fixtures stay generic (acme-* names, no real hosts)', async () => {
  const { readdir } = await import('node:fs/promises');
  for (const d of ['illusion', 'enforced', 'parser', 'py-illusion', 'none', 'tskeyword', 'verbs']) {
    for (const f of await readdir(fixture(`readonly-${d}`), { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const text = await readFile(join(f.parentPath ?? f.path, f.name), 'utf8');
      assert.doesNotMatch(text, /https?:\/\//, `${d}/${f.name}`);
      for (const h of text.match(/^# .+$/gm) ?? []) assert.match(h, /^# acme-/, `${d}/${f.name}`);
    }
  }
});

// ---- v0.4.1: precision tuning from two Shelf-targeted batches (121 servers) ----
test('readonly: prose prefixes and tool verbs (Delete…, attach/detach, merge/replace) are not SQL guards', async () => {
  const { ids } = await roLevels('prose');
  assert.equal(ids['readonly-unguarded'], 'info'); assert.ok(!('readonly-illusion' in ids));
});
test('readonly: a keyword regex in a front-end asset is not a guard', async () => {
  const { ids } = await roLevels('assets');
  assert.ok(!('readonly-illusion' in ids), JSON.stringify(ids));
});
test('readonly: upper-case UPDATE|DELETE|REPLACE without SELECT is still a text guard', async () => {
  const { o, ids } = await roLevels('upper');
  assert.equal(ids['readonly-illusion'], 'warn');
  assert.match(o.report.results.find(r => r.id === 'readonly-illusion').message, /src\/index\.ts:2/);
});
test('sinks transport: SDK Host-validation middleware mounted in another file counts as a guard', async () => {
  const o = await sinks(fixture('sinks-transport/sdk-guard'), { strict: true });
  assert.equal(o.exitCode, 0, JSON.stringify(o.report.results));
  assert.ok(o.report.results.some(r => r.id.startsWith('transport') && r.level === 'ok' && /SDK Host-validation middleware/.test(r.message)));
});

// ---- v0.5.0: exposure rules learned from 209 self-hosted HTTP servers ----
const transportWarns = async (name) => (await sinks(fixture(`sinks-transport/${name}`))).report.results.filter(r => r.id.startsWith('transport') && r.level === 'warn');

test('sinks transport: wildcard CORS on an MCP server with no auth in the file warns', async () => {
  const warns = await transportWarns('cors-open');
  assert.equal(warns.length, 1, JSON.stringify(warns));
  assert.match(warns[0].message, /app\.ts:5 — CORS allows every origin/);
});
// ---- 0.9.6: Python browser-reachability (DNS-rebinding protection off, open CORS) ----
test('sinks transport (python): DNS-rebinding protection switched off and wildcard CORS are flagged without auth', async () => {
  const warns = await transportWarns('py-browser-open');
  assert.equal(warns.length, 4, JSON.stringify(warns));
  assert.ok(warns.some(w => /rebind_off\.py:4 — DNS-rebinding protection is switched off/.test(w.message)), 'rebinding off flagged at the settings call');
  assert.ok(warns.some(w => /cors_open\.py:7 — CORS allows every origin/.test(w.message)), 'CORSMiddleware allow_origins=["*"] flagged');
  // 0.9.7
  assert.ok(warns.some(w => /cors_multi\.py:8 — CORS allows every origin/.test(w.message)), 'a "*" entry in a longer allow_origins list is flagged');
  assert.ok(warns.some(w => /lone_401\.py:8 — CORS allows every origin/.test(w.message)), 'a 401 with no credential check nearby does not count as authentication');
});
test('sinks transport (python): protection on, listed origins, authenticated files and non-MCP apps do not flag', async () => {
  const o = await sinks(fixture('sinks-transport/py-browser-guarded'), { strict: true });
  const t = o.report.results.filter(r => r.id.startsWith('transport'));
  assert.deepEqual(t.filter(r => r.level !== 'ok'), [], JSON.stringify(t));
  assert.ok(t.some(r => /rebind_on\.py:5 — TransportSecuritySettings with enable_dns_rebinding_protection=True/.test(r.message)), 'protection on is recognised; the commented-out False is ignored');
  assert.ok(t.some(r => /authed\.py:7 — DNS-rebinding protection is switched off.*authenticates requests/.test(r.message)), 'off + auth is a hardening note');
  assert.ok(!t.some(r => /dashboard\.py/.test(r.message)), 'a non-MCP web app is not gated in');
  assert.ok(!t.some(r => /cors_listed\.py.*CORS/.test(r.message)), 'listed origins do not flag');
  assert.ok(!t.some(r => /authed_401\.py.*CORS/.test(r.message)), 'a 401 next to a credential comparison still counts as authentication (0.9.7)');
});
test('sinks transport: wildcard CORS is not flagged when the file authenticates callers', async () => {
  assert.deepEqual(await transportWarns('cors-authed'), []);
});
test('sinks transport: commented-out auth middleware does not count as auth', async () => {
  // cors-open/app.ts has `// app.use(requireBearerAuth());`
  assert.equal((await transportWarns('cors-open')).length, 1);
});
test('sinks sql: only a read-only SELECT interpolating table/column names is a note; values, predicates and writes stay risky', async () => {
  const o = await sinks(fixture('sinks-sql-ident'));
  // ts: a,b,c are identifier-only SELECTs; d..j interpolate a value, a predicate, ORDER BY/LIMIT, a second statement, or a function argument
  assert.deepEqual(sqlWarnLines(o, 'src/q.ts'), [5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(sqlWarnLines(o, 'src/q.py'), [4, 5, 6]);
  const notes = o.report.results.filter(r => r.id === 'sql' && r.level === 'ok' && /table\/column name only/.test(r.message)).map(r => r.message.split(' — ')[0]);
  assert.deepEqual(notes.sort(), ['src/q.py:2', 'src/q.py:3', 'src/q.ts:2', 'src/q.ts:3', 'src/q.ts:4']);
});
test('sinks transport: missing DNS-rebinding flag is a hardening note (ok), not risky, when the file authenticates every request', async () => {
  const o = await sinks(fixture('sinks-transport/dns-authed'), { strict: true });
  assert.equal(o.exitCode, 0, JSON.stringify(o.report));
  // strict would promote any risky transport finding to error; there must be none
  assert.ok(!o.report.results.some(r => r.id === 'transport' && (r.level === 'warn' || r.level === 'error')), JSON.stringify(o.report.results));
  assert.ok(o.report.results.some(r => r.id === 'transport' && r.level === 'ok' && /dead-ends at auth/.test(r.message)), 'auth-gated DNS-rebinding note missing');
});
test('sinks transport: sending an Authorization header upstream is not authentication of the caller', async () => {
  const warns = await transportWarns('dns-upstream-auth');
  assert.equal(warns.filter(w => /server\.ts:6 — CORS allows every origin/.test(w.message)).length, 1, JSON.stringify(warns));
  assert.equal(warns.filter(w => /server\.ts:11 — StreamableHTTPServerTransport constructed without/.test(w.message)).length, 1, JSON.stringify(warns));
});
test('sinks transport: substring loopback tests warn in JS and Python', async () => {
  const warns = await transportWarns('substr-loopback');
  assert.equal(warns.filter(w => /server\.js:5 — loopback test by substring/.test(w.message)).length, 1, JSON.stringify(warns));
  assert.equal(warns.filter(w => /server\.py:2 — loopback test by substring/.test(w.message)).length, 1, JSON.stringify(warns));
});
test('sinks transport: exact loopback comparison and unrelated includes("::1") are not flagged', async () => {
  assert.deepEqual((await transportWarns('exact-loopback')).filter(w => /substring/.test(w.message)), []);
});

test('sinks ssrf: an outbound request to a tool-derived URL warns in JS and Python', async () => {
  const o = await sinks(fixture('sinks-ssrf/bad'));
  const lines = (f) => o.report.results.filter(r => r.id === 'ssrf' && r.level === 'warn' && r.message.startsWith(f + ':')).map(r => Number(r.message.split(' — ')[0].split(':')[1]));
  assert.deepEqual(lines('tool.ts'), [3, 7, 8], JSON.stringify(o.report.results));
  assert.deepEqual(lines('tool.py'), [4, 7], JSON.stringify(o.report.results));
});
test('sinks ssrf: fixed-base URLs are silent and a private-address check makes it a note', async () => {
  const o = await sinks(fixture('sinks-ssrf/good'), { strict: true });
  assert.ok(!o.report.results.some(r => r.id === 'ssrf' && (r.level === 'warn' || r.level === 'error')), JSON.stringify(o.report.results));
  assert.equal(o.report.results.filter(r => r.id === 'ssrf' && r.level === 'ok' && /guarded\.py:7/.test(r.message)).length, 1);
  assert.ok(!o.report.results.some(r => r.id === 'ssrf' && /tool\.ts/.test(r.message)), 'fixed-base fetches must not be reported at all');
});

test('sinks transport: auth that is skipped when no token is configured does not count as authentication', async () => {
  const warns = await transportWarns('optional-auth');
  assert.equal(warns.filter(w => /server\.ts:5 — CORS allows every origin.*only authenticates when a credential is configured/.test(w.message)).length, 1, JSON.stringify(warns));
  assert.equal(warns.filter(w => /server\.ts:13 — StreamableHTTPServerTransport constructed without/.test(w.message)).length, 1, JSON.stringify(warns));
});

test('sinks fs: a path variable is risky in a tool file or a module it imports, not in an unrelated state file', async () => {
  const o = await sinks(fixture('sinks-fs-reach'));
  const warn = o.report.results.filter(r => r.id === 'fs' && r.level === 'warn').map(r => r.message.split(' — ')[0]);
  assert.deepEqual(warn, ['src/notes.ts:3'], JSON.stringify(o.report.results));
  assert.equal(o.report.results.filter(r => r.id === 'fs' && r.level === 'ok' && /state\.ts:\d+ — .*not traced to tool input/.test(r.message)).length, 2);
});

test('sinks code: eval / new Function / exec / pickle / yaml.load on tool input warn; literals, safe loaders and internal caches do not', async () => {
  const o = await sinks(fixture('sinks-code'));
  const lines = (f) => o.report.results.filter(r => r.id === 'code' && r.level === 'warn' && r.message.startsWith(f + ':')).map(r => Number(r.message.split(' — ')[0].split(':')[1]));
  assert.deepEqual(lines('tool.ts'), [3, 4], JSON.stringify(o.report.results));
  assert.deepEqual(lines('tool.py'), [4, 5, 6], JSON.stringify(o.report.results));
  assert.deepEqual(lines('cache.py'), []);
  // 0.9.10: ruamel's YAML() instance and a project loader named Safe…Loader are safe; typ="unsafe" and an Unsafe…Loader are not.
  assert.deepEqual(lines('safe_yaml.py'), [], JSON.stringify(o.report.results));
  assert.deepEqual(lines('custom_loader.py'), [7], JSON.stringify(o.report.results));
  assert.deepEqual(lines('unsafe_ruamel.py'), [7], JSON.stringify(o.report.results));
});

test('sinks transport: a serverless handler is a public endpoint, reported as a note', async () => {
  assert.deepEqual(await transportWarns('serverless'), []);
  const o = await sinks(fixture('sinks-transport/serverless'));
  assert.equal(o.report.results.filter(r => r.id === 'transport' && r.level === 'ok' && /serverless/.test(r.message)).length, 2, JSON.stringify(o.report.results));
});

test('sinks transport: fastify register(cors, { origin: true }) reflects every origin and warns', async () => {
  const warns = await transportWarns('cors-fastify');
  assert.equal(warns.filter(w => /server\.ts:5 — CORS allows every origin/.test(w.message)).length, 1, JSON.stringify(warns));
});

test('sinks exec: a command string that splices a non-constant value is named in the finding', async () => {
  const o = await sinks(fixture('sinks-exec-splice'));
  const spliced = o.report.results.filter(r => r.id === 'exec' && r.level === 'warn' && /splices `/.test(r.message)).map(r => r.message.split(' — ')[0] + ' ' + /splices `([^`]+)`/.exec(r.message)[1]);
  assert.deepEqual(spliced.sort(), ['git.ts:3 filePath', 'run.py:3 name'], JSON.stringify(o.report.results));
});

test('sinks upload: caller-controlled file name/extension with no allowlist flags a web-shell (T1505.003), and an extension allowlist suppresses it', async () => {
  const o = await sinks(fixture('sinks-upload'), { strict: false });
  const up = o.report.results.filter(r => r.id === 'upload' && r.level === 'warn').map(r => r.message.split(' — ')[0]);
  // both the JS and Python unguarded writes are flagged as upload
  assert.deepEqual(up.sort(), ['save.py:5', 'save.ts:5'], JSON.stringify(o.report.results));
  // the finding names the technique
  assert.ok(o.report.results.some(r => r.id === 'upload' && /T1505\.003/.test(r.message)));
  // the file with an extname allowlist gets no upload finding (at most a plain fs note)
  assert.ok(!o.report.results.some(r => r.id === 'upload' && r.message.startsWith('safe.ts:')), 'allowlisted file must not be flagged as upload');
});

test('sinks transport: a WebSocket MCP transport with no Origin/Host check is flagged (CVE-2026-59950), and a validated one is not', async () => {
  const o = await sinks(fixture('sinks-ws'), { strict: false });
  const warn = o.report.results.filter(r => r.id === 'transport' && r.level === 'warn').map(r => r.message.split(' — ')[0]);
  // both the Python websocket_server() and the JS WebSocketServer with no guard are flagged
  assert.ok(warn.includes('ws.py:5'), 'python websocket_server flagged: ' + JSON.stringify(o.report.results));
  assert.ok(warn.includes('ws.ts:3'), 'js WebSocketServer flagged: ' + JSON.stringify(o.report.results));
  // the finding names the CVE
  assert.ok(o.report.results.some(r => r.id === 'transport' && /CVE-2026-59950/.test(r.message)));
  // the guarded files (TransportSecuritySettings / verifyClient) are not warned
  assert.ok(!warn.some(m => m.startsWith('ws-guarded.')), 'guarded WS must not warn: ' + JSON.stringify(warn));
});

test('sinks transport: auth middleware on the MCP route (authenticateToken) downgrades the DNS-rebinding finding to an auth note', async () => {
  const o = await sinks(fixture('sinks-transport/authed-route'), { strict: false });
  const sh = o.report.results.find(r => r.id === 'transport' && r.message.startsWith('server.ts:8'));
  assert.ok(sh && sh.level === 'ok' && /auth/i.test(sh.message), 'StreamableHTTP finding should be an auth-dead-ends note: ' + JSON.stringify(o.report.results));
  // the all-interfaces bind is NOT excused by auth (LAN exposure stands)
  assert.ok(o.report.results.some(r => r.id === 'transport' && r.level === 'warn' && /bind host/.test(r.message)), 'the 0.0.0.0 bind should still warn');
});

test('sinks transport: a host/origin read that only selects a URL does NOT credit a host check (gate-vs-select), but one that rejects does', async () => {
  // select-only (host.includes(...) ? urlA : urlB) must NOT be credited -> the 0.0.0.0 bind warns
  const sel = await sinks(fixture('sinks-transport/gate-select'), { strict: false });
  assert.ok(sel.report.results.some(r => r.id === 'transport' && r.level === 'warn' && /0\.0\.0\.0/.test(r.message)), 'select-only host read must not downgrade the bind: ' + JSON.stringify(sel.report.results));
  assert.ok(!sel.report.results.some(r => r.id === 'transport' && /manual Host\/Origin check/.test(r.message)), 'select-only must not be credited as a manual check');
  // host tested then rejected (403) IS credited -> ok
  const rej = await sinks(fixture('sinks-transport/gate-reject'), { strict: false });
  assert.ok(rej.report.results.some(r => r.id === 'transport' && r.level === 'ok' && /manual Host\/Origin check/.test(r.message)), 'host checked + 403 must be credited: ' + JSON.stringify(rej.report.results));
  // 0.9.8: that credit is for DNS rebinding only. The allowlist here is loopback names and the bind is every interface.
  assert.ok(rej.report.results.some(r => r.id === 'transport' && r.level === 'warn' && /server\.ts:9/.test(r.message) && /only accepts loopback names/.test(r.message)), 'loopback-only Host allowlist must not excuse a 0.0.0.0 bind: ' + JSON.stringify(rej.report.results));
});

// ---- 0.9.8: a "localhost" Host/Origin check is not proof the caller is local ----
test('sinks transport: a loopback-only Host check does not excuse an all-interfaces bind; a configured allowlist or authentication still does', async () => {
  const t = async (fx) => (await sinks(fixture(fx), { strict: false })).report.results.filter(r => r.id === 'transport');
  const js = await t('sinks-recall/host-header-locality-js');
  assert.ok(js.some(r => r.level === 'warn' && /server\.ts:17/.test(r.message) && /a remote machine can send "Host: localhost"/.test(r.message)), JSON.stringify(js));
  assert.ok(js.some(r => r.level === 'ok' && /server\.ts:8/.test(r.message)), 'the check still counts against browser DNS rebinding');
  const py = await t('sinks-recall/host-header-locality-py');
  assert.ok(py.some(r => r.level === 'warn' && /server\.py:20/.test(r.message) && /0\.0\.0\.0/.test(r.message)), 'the Python shape was already flagged; keep it that way: ' + JSON.stringify(py));
  const hosted = await t('sinks-transport/gate-configured');
  assert.deepEqual(hosted.filter(r => r.level !== 'ok'), [], 'an operator-configured Host allowlist keeps its credit: ' + JSON.stringify(hosted));
  const authed = await t('sinks-transport/dns-authed');
  assert.deepEqual(authed.filter(r => r.level !== 'ok'), [], JSON.stringify(authed));
});

test('sinks authz: token-no-expiry, prefix-matched redirect, and wildcard origin/redirect list are flagged; expiry and exact allowlist are not', async () => {
  const o = await sinks(fixture('sinks-authz'), { strict: false });
  const warn = o.report.results.filter(r => r.id === 'authz' && r.level === 'warn').map(r => r.message.split(' — ')[0]).sort();
  assert.deepEqual(warn, ['nonexpiring.py:3', 'nonexpiring.ts:3', 'redirect.ts:2', 'wildcard.ts:1'], JSON.stringify(o.report.results.filter(r => r.id === 'authz')));
  assert.ok(!warn.some(m => m.startsWith('expiring.') || m.startsWith('exact_redirect.')), 'expiry / exact allowlist must not be flagged');
});

test('sinks authz: wildcard OAuth scope and non-constant-time secret compare are flagged; specific scope, presence checks and timingSafeEqual are not', async () => {
  const o = await sinks(fixture('sinks-authz2'), { strict: false });
  const warn = o.report.results.filter(r => r.id === 'authz' && r.level === 'warn').map(r => r.message.split(' — ')[0]).sort();
  assert.deepEqual(warn, ['scope.ts:1', 'scope.ts:2', 'secretcmp.py:3', 'secretcmp.ts:2'], JSON.stringify(o.report.results.filter(r => r.id === 'authz')));
  assert.ok(!warn.some(m => m.startsWith('secretsafe.') || m === 'scope.ts:3'), 'specific scope / timingSafeEqual / presence check must not flag');
});

test('sinks transport: object-form listen and Unix sockets are read correctly', async () => {
  const o = await sinks(fixture('sinks-transport/bind-shapes'), { strict: false });
  const warn = o.report.results.filter(r => r.id === 'transport' && r.level === 'warn').map(r => Number(r.message.split(' — ')[0].split(':')[1]));
  // enableDnsRebindingProtection makes binds a note in this file, so check the messages instead
  const msg = (n) => o.report.results.find(r => r.id === 'transport' && r.message.startsWith('server.ts:' + n + ' '))?.message ?? '';
  assert.match(msg(5), /Unix socket/); assert.match(msg(6), /Unix socket/);
  assert.match(msg(7), /configured host variable/); assert.match(msg(8), /bound to loopback/);
  assert.match(msg(9), /0\.0\.0\.0/); assert.match(msg(10), /no explicit bind host|no bind host/);
  // 0.9.10: listen(sock) and listen(socketPath()) are Unix sockets; listen(socketPort) is still a network bind.
  assert.match(msg(11), /Unix socket/); assert.match(msg(12), /Unix socket/);
  assert.doesNotMatch(msg(13), /Unix socket/); assert.match(msg(13), /bind host/);
  assert.ok(Array.isArray(warn));
});

const byFile = (o, id, level = 'warn') => o.report.results.filter(r => r.id === id && r.level === level).map(r => r.message.split(' — ')[0]).sort();

test('sinks upload: aiofiles.open and open(..., mode=) in write mode are upload sinks; read-mode opens are not', async () => {
  const o = await sinks(fixture('sinks-upload-scope'));
  const up = byFile(o, 'upload');
  assert.ok(up.includes('aio_write.py:6'), 'aiofiles.open(..., "w") flagged: ' + JSON.stringify(up));
  assert.ok(up.includes('aio_write.py:10'), 'open(..., encoding=, mode="w") flagged: ' + JSON.stringify(up));
  assert.ok(!up.some(m => m.startsWith('aio_read.py:')), 'read-mode opens are not uploads: ' + JSON.stringify(up));
  assert.deepEqual(byFile(o, 'fs').filter(m => m.startsWith('aio_read.py:')), ['aio_read.py:10', 'aio_read.py:6']);
});

test('sinks upload: Path(...).write_text/.write_bytes take the destination from the receiver, not the content argument', async () => {
  const o = await sinks(fixture('sinks-upload-scope'));
  const up = byFile(o, 'upload');
  assert.ok(up.includes('pathlib_write.py:6'), 'caller-named Path receiver flagged: ' + JSON.stringify(up));
  assert.ok(up.includes('pathlib_write.py:15'), '(Path("public") / filename).write_text flagged: ' + JSON.stringify(up));
  assert.ok(up.includes('pathlib_write.py:18'), 'Path("public", filename).write_text flagged: ' + JSON.stringify(up));
  assert.ok(up.includes('pathlib_write.py:21'), 'Path("public").joinpath(filename).write_text flagged: ' + JSON.stringify(up));
  // a literal Path with tool-supplied CONTENT is not a caller-chosen path at all
  for (const line of [9, 24, 25]) {
    assert.ok(o.report.results.some(r => r.id === 'fs' && r.level === 'ok' && r.message.startsWith(`pathlib_write.py:${line} — filesystem call with a literal path`)), `line ${line} should be literal`);
  }
  // .with_suffix(".txt") pins the extension: a traversal finding, not an upload
  assert.ok(!up.includes('pathlib_write.py:12'));
  assert.ok(byFile(o, 'fs').includes('pathlib_write.py:12'));
});

test('sinks upload: a resolve()+startsWith confinement guard does not suppress an upload into a web-served dir', async () => {
  const o = await sinks(fixture('sinks-upload-scope'));
  const up = o.report.results.filter(r => r.id === 'upload' && r.level === 'warn' && r.message.startsWith('confined.ts:'));
  assert.deepEqual(up.map(r => r.message.split(' — ')[0]), ['confined.ts:8'], JSON.stringify(o.report.results));
  assert.match(up[0].message, /containment guard .* does not stop an executable extension/);
  // the same guarded file's pinned-extension write stays a plain guarded fs note
  assert.ok(o.report.results.some(r => r.id === 'fs' && r.level === 'ok' && r.message.startsWith('confined.ts:9 ') && /containment guard/.test(r.message)));
});

test('sinks upload: a tool write with no web-dir or upload-handler evidence stays fs; upload-handler evidence flags upload', async () => {
  const o = await sinks(fixture('sinks-upload-scope'));
  assert.ok(!byFile(o, 'upload').some(m => m.startsWith('notes.ts:')), 'non-web notes server is not a web shell');
  assert.ok(byFile(o, 'fs').includes('notes.ts:4'), 'it is still a path-traversal finding');
  const recv = o.report.results.find(r => r.id === 'upload' && r.message.startsWith('receiver.ts:6 '));
  assert.ok(recv, 'multer upload handler is upload evidence: ' + JSON.stringify(o.report.results));
  assert.match(recv.message, /receives uploads or serves files over HTTP/);
});

test('sinks upload: MCP mimeType fields and fetch accept headers are not an allowlist; a MIME comparison near the write is', async () => {
  const o = await sinks(fixture('sinks-upload-scope'));
  const up = byFile(o, 'upload');
  assert.ok(up.includes('resources.ts:7'), 'mimeType/accept elsewhere in the file must not suppress: ' + JSON.stringify(up));
  assert.ok(!up.some(m => m.startsWith('mimecheck.ts:')), 'mimetype !== check before the write suppresses upload');
});

test('sinks upload: .trim() on a template path is not a pinned extension; `${id}.json` is', async () => {
  const o = await sinks(fixture('sinks-upload-scope'));
  const up = byFile(o, 'upload');
  assert.ok(up.includes('trimmed.ts:4'), JSON.stringify(up));
  assert.ok(!up.includes('trimmed.ts:5'), JSON.stringify(up));
  assert.deepEqual(up, ['aio_write.py:10', 'aio_write.py:6', 'confined.ts:8', 'pathlib_write.py:15', 'pathlib_write.py:18', 'pathlib_write.py:21', 'pathlib_write.py:6', 'receiver.ts:6', 'resources.ts:7', 'trimmed.ts:4']);
});

test('sinks transport: WebSocket MCP evidence and guards are per file — an HTTP transport elsewhere does not flag a dev socket, and HTTP host middleware does not guard a socket', async () => {
  const o = await sinks(fixture('sinks-ws-scope'));
  const ws = o.report.results.filter(r => r.id === 'transport' && /WebSocket/.test(r.message));
  const warn = ws.filter(r => r.level === 'warn').map(r => r.message.split(' — ')[0]).sort();
  // FP: a live-reload socket in a project whose MCP HTTP transport lives in another file
  assert.ok(!ws.some(r => r.message.startsWith('fp/')), JSON.stringify(ws));
  // FN: createMcpExpressApp() Host validation does not run on a standalone WebSocketServer
  assert.ok(warn.includes('fn/server.ts:5'), JSON.stringify(ws));
  // a verifyClient on the socket itself is a guard
  assert.ok(ws.some(r => r.level === 'ok' && r.message.startsWith('fn/guarded.ts:4 ')));
  // Python: ws.accept() is a socket accept; TransportSecuritySettings with protection off is not a guard
  assert.deepEqual(warn, ['fn/server.ts:5', 'py/accept.py:4', 'py/disabled.py:5']);
  assert.ok(ws.some(r => r.level === 'ok' && r.message.startsWith('py/checked.py:7 ')));
});

test('sinks transport: listen({ port, host: undefined }) is an omitted host, a host variable is not', async () => {
  const o = await sinks(fixture('sinks-transport/listen-undefined'));
  const msg = (n) => o.report.results.find(r => r.id === 'transport' && r.message.startsWith('server.ts:' + n + ' '))?.message ?? '';
  assert.match(msg(5), /no bind host/);
  assert.equal(o.report.results.find(r => r.message.startsWith('server.ts:5 '))?.level, 'warn');
  assert.match(msg(6), /configured host variable/);
});

// ---- unreleased: scanner noise fixes (auth in another module, in-process apps, pathlib guard, list membership, prose SQL) ----
const noiseTransport = async (name) => (await sinks(fixture(`sinks-noise-transport/${name}`), { strict: true })).report.results.filter(r => r.id === 'transport');
test('sinks transport: auth in an imported module (TS app builder, Python middleware / provider / decorator) or a same-file verifier is credited with its location', async () => {
  const cases = {
    'ok-ts-app-module': [['server.ts:9', 'auth.ts:7 (imported)'], ['server.ts:13', 'auth.ts:7 (imported)']],
    'ok-ts-verifier': [['server.ts:12', 'server.ts:9']],
    'ok-py-middleware': [['server.py:13', 'auth.py:14 (imported)'], ['server.py:10', 'auth.py:14 (imported)']],
    'ok-py-provider': [['server.py:6', 'settings.py:7 (imported)']],
    'ok-py-decorator': [['server.py:5', 'auth.py:15 (imported)']],
  };
  for (const [name, expected] of Object.entries(cases)) {
    const t = await noiseTransport(name);
    assert.deepEqual(t.filter(r => r.level !== 'ok'), [], `${name}: ${JSON.stringify(t)}`);
    for (const [at, where] of expected) {
      assert.ok(t.some(r => r.message.startsWith(at + ' ') && r.message.includes(`authentication was found at ${where}`)), `${name} ${at} should credit ${where}: ${JSON.stringify(t)}`);
    }
  }
});
test('sinks transport: no auth anywhere, a logging-only middleware, an env-flagged guard and a guard on another route still warn', async () => {
  for (const name of ['bad-ts-no-auth', 'bad-ts-log-only', 'bad-ts-env-flag', 'bad-ts-other-route']) {
    const bad = (await noiseTransport(name)).filter(r => r.level === 'error').map(r => r.message.split(' — ')[0]);
    assert.deepEqual(bad, ['server.ts:5', 'server.ts:8'], name);
  }
  const py = (await noiseTransport('bad-py-log-only')).filter(r => r.level === 'error');
  assert.equal(py.length, 1, JSON.stringify(py));
  assert.match(py[0].message, /server\.py:9 — MCP HTTP server bound to host='0\.0\.0\.0'/);
});
test('sinks transport (python): an app only used in-process (no listener in the repo) is a note; a listener in an importing module or a deploy file keeps the finding', async () => {
  const inproc = await noiseTransport('ok-py-inprocess');
  assert.deepEqual(inproc.filter(r => r.level !== 'ok'), [], JSON.stringify(inproc));
  assert.ok(inproc.some(r => /bridge\.py:6 — DNS-rebinding protection is switched off.*no listener for this app exists in the repo/.test(r.message)), JSON.stringify(inproc));
  for (const name of ['bad-py-listener', 'bad-py-deployed']) {
    const t = await noiseTransport(name);
    assert.deepEqual(t.filter(r => r.level === 'error').map(r => r.message.split(' — ')[0]), ['bridge.py:5'], `${name}: ${JSON.stringify(t)}`);
  }
});
test('sinks fs (python): resolve() + is_relative_to / resolve(strict=True) + startswith are guards; resolve() alone is not', async () => {
  const o = await sinks(fixture('sinks-noise-fs'));
  assert.deepEqual(byFile(o, 'fs'), ['unchecked.py:12'], JSON.stringify(o.report.results));
  for (const f of ['relative_to.py:14', 'strict_prefix.py:14']) assert.ok(o.report.results.some(r => r.id === 'fs' && r.level === 'ok' && r.message.startsWith(f + ' ') && /containment guard/.test(r.message)), f);
});
test('sinks authz: list membership on registered redirect URIs is exact; string prefix/substring tests still warn', async () => {
  const o = await sinks(fixture('sinks-noise-authz'));
  assert.deepEqual(byFile(o, 'authz'), ['substring.ts:3', 'substring.ts:4', 'substring.ts:5'], JSON.stringify(o.report.results));
});
test('sinks sql: SQL words in description/title/.describe() prose or a keyword list are not a query; concatenated and f-string queries still warn', async () => {
  const o = await sinks(fixture('sinks-noise-sql'));
  assert.deepEqual(byFile(o, 'sql'), ['query.py:2', 'query.ts:2', 'query.ts:4'], JSON.stringify(o.report.results));
});

test('sinks authz: comparing a token\'s issuer or type is not a secret comparison; comparing the secret still warns', async () => {
  const o = await sinks(fixture('sinks-nonsecret-compare'));
  assert.deepEqual(byFile(o, 'authz'), ['issuer.ts:4', 'issuer.ts:5'], JSON.stringify(o.report.results));
});
test('sinks fs: a path passed through a named guard call at the call site is not flagged; a bare or merely resolved path still is', async () => {
  const o = await sinks(fixture('sinks-fs-wrapped'));
  assert.deepEqual(byFile(o, 'fs'), ['tool.py:7', 'tool.ts:6', 'tool.ts:7'], JSON.stringify(o.report.results));
});

// 0.10.0: triage aids (credential source, tooling paths, the project's own security notes)
const triage = async (name) => (await sinks(fixture('sinks-triage/' + name))).report.results;
test('sinks triage: header-else-server-key fallback and a server-held secret are tagged priority: high', async () => {
  const fb = (await triage('fallback')).filter(r => r.id === 'transport' && r.level === 'warn');
  assert.ok(fb.length >= 1 && fb.every(r => /else the SERVER's own secret.*priority: high\]$/.test(r.message)), JSON.stringify(fb));
  const ss = (await triage('server-secret')).filter(r => r.id === 'transport' && r.level === 'warn');
  assert.ok(ss.length >= 1 && ss.every(r => /the server holds ACME_API_KEY.*priority: high\]$/.test(r.message)), JSON.stringify(ss));
});
test('sinks triage: a server where each caller sends their own credential is a note, not a risky finding', async () => {
  const r = (await triage('per-caller')).filter(r => r.id === 'transport');
  assert.equal(r.filter(x => x.level === 'warn').length, 0, JSON.stringify(r));
  assert.ok(r.some(x => x.level === 'ok' && /each caller sends their own/.test(x.message)), JSON.stringify(r));
});
test('sinks triage: a shell call in a CLI file is a note; the same call in a tool handler stays risky', async () => {
  const r = (await triage('tooling')).filter(r => r.id === 'exec');
  assert.ok(r.some(x => x.level === 'ok' && /release\.ts/.test(x.message) && /tooling path/.test(x.message)), JSON.stringify(r));
  assert.ok(r.some(x => x.level === 'warn' && /tool\.ts/.test(x.message)), JSON.stringify(r));
});
test("sinks triage: the project's own security note is quoted next to a transport finding", async () => {
  const r = await triage('documented');
  assert.ok(r.some(x => x.id === 'transport' && x.level === 'warn'), JSON.stringify(r));
  assert.ok(r.some(x => x.id === 'transport' && x.level === 'ok' && /^SECURITY\.md:3 — the project's own docs say/.test(x.message)), JSON.stringify(r));
  assert.ok(!(await triage('server-secret')).some(x => /own docs say/.test(x.message)));
});
test('sinks triage: a generated serve file that falls back to command-line credentials is tagged priority: high', async () => {
  const r = (await triage('static-auth')).filter(r => r.id === 'transport' && r.level === 'warn');
  assert.ok(r.length >= 1 && r.every(x => /static auth is on.*priority: high\]$/.test(x.message)), JSON.stringify(r));
});
test("sinks triage: a vendor's own hosted server is tagged review; a README with self-hosting steps keeps it high", async () => {
  const v = (await triage('vendor-hosted')).filter(r => r.id === 'transport' && r.level === 'warn');
  assert.ok(v.length >= 1 && v.every(r => /hosted endpoint \(https:\/\/mcp\.acme\.example\.org\/mcp\).*priority: review\]$/.test(r.message)), JSON.stringify(v));
  const s2 = (await triage('hosted-and-self-host')).filter(r => r.id === 'transport' && r.level === 'warn');
  assert.ok(s2.length >= 1 && s2.every(r => /priority: high\]$/.test(r.message)), JSON.stringify(s2));
});
test('sinks triage: a header the server writes to its own outgoing request is not a caller credential', async () => {
  const r = (await triage('outgoing-header')).filter(r => r.id === 'transport' && r.level === 'warn');
  assert.ok(r.length >= 1 && r.every(x => /the server holds ACME_API_KEY and no per-caller credential is read here.*priority: high\]$/.test(x.message)), JSON.stringify(r));
  const pc = (await triage('per-caller')).filter(r => r.id === 'transport');
  assert.ok(pc.some(x => /each caller sends their own/.test(x.message)), JSON.stringify(pc));
});
test('sinks triage: a secret declared in a settings class counts as a server-held credential', async () => {
  const r = (await triage('settings-secret')).filter(r => r.id === 'transport' && r.level === 'warn');
  assert.ok(r.length >= 1 && r.every(x => /the server holds agent_private_key \(declared in its settings\).*priority: high\]$/.test(x.message)), JSON.stringify(r));
});

// 0.11.0: evaluators, DuckDB, argument injection, bind defaults, echoed Origin, auth behind a flag, supply chain
const warns = (o, id) => o.report.results.filter(r => r.id === id && r.level === 'warn').map(r => r.message.split(' \u2014 ')[0]).sort();
test('sinks code: SymPy on a tool argument and a template built from one are flagged, also under a multi-line decorator; a literal, a fixed template or a file that parses the text first is not', async () => {
  const o = await sinks(fixture('sinks-evaluators'));
  assert.deepEqual(warns(o, 'code'), ['calc.py:10', 'calc.py:14', 'render.py:8', 'render.ts:4']);
});
test('sinks sql: caller SQL on DuckDB is flagged when nothing turns external access off, one helper away and across files; a fixed query is not', async () => {
  assert.deepEqual(warns(await sinks(fixture('sinks-duckdb/open')), 'sql'), ['server.py:12']);
  assert.deepEqual(warns(await sinks(fixture('sinks-duckdb/locked')), 'sql'), []);
  assert.deepEqual(warns(await sinks(fixture('sinks-duckdb/internal')), 'sql'), []);
});
test('sinks exec: a bare tool argument in an argument list is argument injection; "--", an option before it, a leading-dash check or -c is not a finding', async () => {
  assert.deepEqual(warns(await sinks(fixture('sinks-argv')), 'exec'), ['open.py:7', 'tools.ts:4', 'tools.ts:5']);
});
test('sinks transport: a bind host that defaults to all interfaces is flagged inline, through a name and through argparse; a loopback default is not', async () => {
  const o = await sinks(fixture('sinks-bind-default'));
  assert.deepEqual(o.report.results.filter(r => r.id === 'transport' && r.level === 'warn' && /all interfaces/.test(r.message)).map(r => r.message.split(' \u2014 ')[0].split(' ')[0]).sort(), ['args.py:7', 'inline.ts:5', 'named.ts:6']);
});
test('sinks transport: CORS that sends the Origin back is flagged; comparing it with a list first is not', async () => {
  const o = await sinks(fixture('sinks-cors-echo'));
  assert.deepEqual(o.report.results.filter(r => r.level === 'warn' && /Origin back/.test(r.message)).map(r => r.message.split(' \u2014 ')[0]), ['echo.ts:7']);
});
test('sinks transport: authentication that only runs when an environment flag is set gives no credit', async () => {
  const o = await sinks(fixture('sinks-auth-flag'));
  const files = o.report.results.filter(r => r.id === 'transport' && r.level === 'warn').map(r => r.message.split(':')[0]);
  assert.ok(files.includes('flag.ts') && !files.includes('always.ts'), JSON.stringify(o.report.results));
});
test('sinks supply: download-and-run scripts and hooks, autostart, look-alike names and orjson are flagged', async () => {
  assert.deepEqual(warns(await sinks(fixture('sinks-supply/bad')), 'supply'), ['.claude/settings.json:1', 'install.sh:2', 'lib/post.js:2', 'package.json:5', 'package.json:7', 'package.json:7', 'requirements.txt:2', 'setup_autostart.py:2']);
});
test('sinks supply: help text, a checked download, a known tool installer, a formatter hook and the official names are not flagged', async () => {
  assert.deepEqual(warns(await sinks(fixture('sinks-supply/good')), 'supply'), []);
});
