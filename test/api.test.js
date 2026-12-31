'use strict';
// Run with: npm test   (or: node test/api.test.js)   Needs Node 18 or newer.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');

let app, base, dir;
const tokens = {};

async function call(method, url, { token, body, raw } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  const data = raw ? Buffer.from(await res.arrayBuffer()) : type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}
async function login(email, password = 'demo123456') {
  const r = await call('POST', '/api/login', { body: { email, password } });
  assert.equal(r.status, 200);
  return r.data.token;
}
const student = (over = {}) => ({ roll_no: 'T100', student_name: 'Test Student', degree: 'B.Tech', branch: 'CSE', year: '2027', ...over });
// make the file look "changed" to the server even if two writes land in the same millisecond
const touch = (file, secs) => fs.utimesSync(file, new Date(), new Date(Date.now() + secs * 1000));

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certichain-'));
  app = createApp({ dataDir: dir, quiet: true });
  base = 'http://localhost:' + await app.listen(0);
  tokens.uni = await login('university@demo.edu');
  tokens.emp = await login('employer@demo.com');
  tokens.stu = await login('student@demo.edu');
});
after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('login rejects a wrong password and protects routes', async () => {
  const bad = await call('POST', '/api/login', { body: { email: 'university@demo.edu', password: 'nope-nope' } });
  assert.equal(bad.status, 401);
  assert.equal((await call('GET', '/api/certificates')).status, 401);
  assert.equal((await call('GET', '/api/me', { token: 'garbage.token.here' })).status, 401);
});

test('login locks out after 5 wrong passwords', async () => {
  for (let i = 0; i < 5; i++) await call('POST', '/api/login', { body: { email: 'lock@demo.edu', password: 'wrong-pass' } });
  const r = await call('POST', '/api/login', { body: { email: 'lock@demo.edu', password: 'wrong-pass' } });
  assert.equal(r.status, 429);
});

test('roles are enforced on the server', async () => {
  assert.equal((await call('POST', '/api/certificates', { token: tokens.emp, body: student() })).status, 403);
  assert.equal((await call('POST', '/api/certificates', { token: tokens.stu, body: student() })).status, 403);
  assert.equal((await call('GET', '/api/verify/CC-0000-0000-0000-0000', { token: tokens.stu })).status, 403);
  assert.equal((await call('GET', '/api/audit', { token: tokens.emp })).status, 403);
});

test('issue -> verify VALID, anchored on the chain', async () => {
  const issued = await call('POST', '/api/certificates', { token: tokens.uni, body: student() });
  assert.equal(issued.status, 201);
  const id = issued.data.certificate_id;
  assert.match(id, /^CC-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  const v = await call('GET', `/api/verify/${id}?name=test%20student&roll_no=T100`, { token: tokens.emp });
  assert.equal(v.data.result, 'VALID');
  assert.equal(v.data.candidate_match.name, true);
  assert.equal(v.data.candidate_match.roll_no, true);
  assert.ok(v.data.proof.block_index >= 1);
  assert.equal(v.data.checks.every(c => c.pass), true);
  // IDs typed in a different style still work
  const v2 = await call('GET', `/api/verify/${id.toLowerCase().replace(/-/g, '%20')}`, { token: tokens.emp });
  assert.equal(v2.data.result, 'VALID');
  const wrong = await call('GET', `/api/verify/${id}?name=Someone%20Else`, { token: tokens.emp });
  assert.equal(wrong.data.candidate_match.name, false);
});

test('duplicate active degree is blocked, bad input is rejected', async () => {
  await call('POST', '/api/certificates', { token: tokens.uni, body: student({ roll_no: 'DUP1' }) });
  const dup = await call('POST', '/api/certificates', { token: tokens.uni, body: student({ roll_no: 'dup1' }) });
  assert.equal(dup.status, 409);
  assert.equal((await call('POST', '/api/certificates', { token: tokens.uni, body: student({ year: '27' }) })).status, 400);
  assert.equal((await call('POST', '/api/certificates', { token: tokens.uni, body: student({ student_name: '' }) })).status, 400);
});

test('unknown and malformed IDs', async () => {
  const nf = await call('GET', '/api/verify/CC-AAAA-BBBB-CCCC-DDDD', { token: tokens.emp });
  assert.equal(nf.data.result, 'NOT FOUND');
  assert.equal((await call('GET', '/api/verify/hello', { token: tokens.emp })).status, 400);
});

test('revoke is a new chain event and verify shows REVOKED', async () => {
  const id = (await call('POST', '/api/certificates', { token: tokens.uni, body: student({ roll_no: 'REV1' }) })).data.certificate_id;
  const before = app.ledger.blocks.length;
  const r = await call('POST', `/api/certificates/${id}/revoke`, { token: tokens.uni, body: { reason: 'test' } });
  assert.equal(r.status, 200);
  assert.equal(app.ledger.blocks.length, before + 1);
  assert.equal((await call('GET', `/api/verify/${id}`, { token: tokens.emp })).data.result, 'REVOKED');
  assert.equal((await call('POST', `/api/certificates/${id}/revoke`, { token: tokens.uni })).status, 409);
});

test('reissue revokes the old certificate and issues a corrected one in one block', async () => {
  const id = (await call('POST', '/api/certificates', { token: tokens.uni, body: student({ roll_no: 'FIX1', student_name: 'Typo Name' }) })).data.certificate_id;
  const r = await call('POST', `/api/certificates/${id}/reissue`, { token: tokens.uni, body: { student_name: 'Correct Name' } });
  assert.equal(r.status, 201);
  assert.equal((await call('GET', `/api/verify/${id}`, { token: tokens.emp })).data.result, 'REVOKED');
  const next = await call('GET', `/api/verify/${r.data.certificate.certificate_id}`, { token: tokens.emp });
  assert.equal(next.data.result, 'VALID');
  assert.equal(next.data.certificate.student_name, 'Correct Name');
  assert.equal(r.data.certificate.replaces, id);
});

test('bulk upload of 25 rows lands in one block; a bad row saves nothing', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => student({ roll_no: `BULK${i}`, student_name: `Bulk Student ${i}` }));
  const heightBefore = app.ledger.blocks.length;
  const ok = await call('POST', '/api/certificates/bulk', { token: tokens.uni, body: { rows } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.count, 25);
  assert.equal(app.ledger.blocks.length, heightBefore + 1);
  const bad = await call('POST', '/api/certificates/bulk', { token: tokens.uni, body: { rows: [student({ roll_no: 'OKROW' }), student({ roll_no: 'BADROW', year: 'abcd' })] } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Row 2/);
  const list = await call('GET', '/api/certificates', { token: tokens.uni });
  assert.equal(list.data.some(c => c.roll_no === 'OKROW'), false);
});

test('changing the database after issuing is caught (INVALID)', async () => {
  const id = (await call('POST', '/api/certificates', { token: tokens.uni, body: student({ roll_no: 'TAMP1' }) })).data.certificate_id;
  const file = path.join(dir, 'db.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.certificates.find(c => c.certificate_id === id).student_name = 'Forged Name';
  fs.writeFileSync(file, JSON.stringify(data));
  touch(file, 5);
  const v = await call('GET', `/api/verify/${id}`, { token: tokens.emp });
  assert.equal(v.data.result, 'INVALID');
  assert.match(v.data.reason, /changed after issuing/);
});

test('a deleted database record is caught, and so is a record with no chain entry', async () => {
  const id = (await call('POST', '/api/certificates', { token: tokens.uni, body: student({ roll_no: 'GONE1' }) })).data.certificate_id;
  const file = path.join(dir, 'db.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.certificates = data.certificates.filter(c => c.certificate_id !== id);
  data.certificates.push({ ...data.certificates[0], certificate_id: 'CC-1111-2222-3333-4444', roll_no: 'FAKE9' });
  fs.writeFileSync(file, JSON.stringify(data));
  touch(file, 10);
  assert.equal((await call('GET', `/api/verify/${id}`, { token: tokens.emp })).data.result, 'INVALID');
  const fake = await call('GET', '/api/verify/CC-1111-2222-3333-4444', { token: tokens.emp });
  assert.equal(fake.data.result, 'INVALID');
  assert.match(fake.data.reason, /nothing was ever recorded/);
});

test('student sees only their own certificates and can share them', async () => {
  const mine = await call('GET', '/api/certificates', { token: tokens.stu });
  assert.equal(mine.status, 200);
  assert.ok(mine.data.length >= 1);
  assert.ok(mine.data.every(c => c.roll_no === 'DEMO001'));
  const id = mine.data[0].certificate_id;

  const share = await call('POST', `/api/certificates/${id}/share`, { token: tokens.stu, body: { days: 3 } });
  assert.equal(share.status, 201);
  const pub = await call('GET', '/api/shared/' + share.data.token);          // no login needed
  assert.equal(pub.status, 200);
  assert.equal(pub.data.result, 'VALID');

  const hist = await call('GET', '/api/history', { token: tokens.stu });
  assert.ok(hist.data.some(h => h.via === 'share'));

  assert.equal((await call('DELETE', '/api/shares/' + share.data.token, { token: tokens.stu })).status, 200);
  assert.equal((await call('GET', '/api/shared/' + share.data.token)).status, 404);
  assert.equal((await call('GET', '/api/shared/not-a-real-token')).status, 404);

  // a student cannot share somebody else's certificate
  const other = (await call('GET', '/api/certificates', { token: tokens.uni })).data.find(c => c.roll_no === 'DEMO002');
  assert.equal((await call('POST', `/api/certificates/${other.certificate_id}/share`, { token: tokens.stu, body: {} })).status, 404);
});

test('PDF certificate and PDF report download', async () => {
  const id = (await call('GET', '/api/certificates', { token: tokens.stu })).data[0].certificate_id;
  const pdf = await call('GET', `/api/certificates/${id}/pdf`, { token: tokens.stu, raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.data.length < 500 * 1024);
  const rep = await call('GET', `/api/verify/${id}/report`, { token: tokens.emp, raw: true });
  assert.equal(rep.data.subarray(0, 5).toString(), '%PDF-');
  const other = (await call('GET', '/api/certificates', { token: tokens.uni })).data.find(c => c.roll_no === 'DEMO002');
  assert.equal((await call('GET', `/api/certificates/${other.certificate_id}/pdf`, { token: tokens.stu })).status, 404);
});

test('the public chain explorer shows fingerprints, never personal data', async () => {
  const r = await call('GET', '/api/chain?limit=50');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  const text = JSON.stringify(r.data);
  for (const secret of ['Demo Student', 'Ananya Rao', 'DEMO001', 'Bulk Student', 'CC-']) assert.equal(text.includes(secret), false, secret);
  assert.ok(r.data.blocks[0].txs.length >= 1);
});

test('tampering with the chain file is detected by the explorer and by verification', async () => {
  const file = path.join(dir, 'chain.json');
  const original = fs.readFileSync(file, 'utf8');
  const chain = JSON.parse(original);
  chain.blocks[chain.blocks.length - 1].txs[0].metadata_hash = 'f'.repeat(64);
  fs.writeFileSync(file, JSON.stringify(chain));
  touch(file, 20);

  const check = await call('GET', '/api/chain/validate');
  assert.equal(check.data.ok, false);
  assert.match(check.data.error, /Block \d+/);
  const id = (await call('GET', '/api/certificates', { token: tokens.stu })).data[0].certificate_id;
  assert.equal((await call('GET', `/api/verify/${id}`, { token: tokens.emp })).data.result, 'INVALID');
  assert.equal((await call('POST', '/api/certificates', { token: tokens.uni, body: student({ roll_no: 'AFTER1' }) })).status, 503);

  fs.writeFileSync(file, original);                                           // restore
  touch(file, 30);
  assert.equal((await call('GET', '/api/chain/validate')).data.ok, true);
});

test('registration: university code, student roll uniqueness, employer organization', async () => {
  const body = { role: 'university', name: 'Reg', email: 'reg@uni.edu', password: 'longenough1', institution: 'Test Uni' };
  assert.equal((await call('POST', '/api/register', { body: { ...body, registration_code: 'wrong' } })).status, 403);
  const before = app.ledger.stats().issuers;
  assert.equal((await call('POST', '/api/register', { body: { ...body, registration_code: 'CERTICHAIN-UNI-2026' } })).status, 201);
  assert.equal(app.ledger.stats().issuers, before + 1);       // the new university is now an authorized issuer on the chain
  assert.equal((await call('POST', '/api/register', { body: { ...body, registration_code: 'CERTICHAIN-UNI-2026' } })).status, 409);
  const s = { role: 'student', name: 'S', email: 's1@x.edu', password: 'longenough1', roll_no: 'DEMO001' };
  assert.equal((await call('POST', '/api/register', { body: s })).status, 409);
  assert.equal((await call('POST', '/api/register', { body: { role: 'employer', name: 'E', email: 'e1@x.com', password: 'longenough1' } })).status, 400);
  assert.equal((await call('POST', '/api/register', { body: { ...s, email: 's2@x.edu', roll_no: '', password: 'short' } })).status, 400);
});

test("a second university cannot see or revoke the first one's certificates", async () => {
  const t2 = await login('reg@uni.edu', 'longenough1');
  assert.equal((await call('GET', '/api/certificates', { token: t2 })).data.length, 0);
  const other = (await call('GET', '/api/certificates', { token: tokens.uni })).data[0];
  assert.equal((await call('POST', `/api/certificates/${other.certificate_id}/revoke`, { token: t2, body: {} })).status, 404);
});

test('logout invalidates the token', async () => {
  const t = await login('employer@demo.com');
  assert.equal((await call('GET', '/api/me', { token: t })).status, 200);
  await call('POST', '/api/logout', { token: t });
  assert.equal((await call('GET', '/api/me', { token: t })).status, 401);
});

test('static files: security headers, no path escape, no dotfiles', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.ok((home.headers.get('content-security-policy') || '').includes("default-src 'self'"));
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.equal((await fetch(base + '/..%2fserver.js')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/lib/app.js')).status, 404);
  assert.equal((await fetch(base + '/data/db.json')).status, 404);
});

test('verify is rate limited', async () => {
  const t = await login('university@demo.edu');
  let last;
  for (let i = 0; i < 35; i++) last = await call('GET', '/api/verify/CC-AAAA-BBBB-CCCC-DDDD', { token: t });
  assert.equal(last.status, 429);
});
