'use strict';
// CertiChain backend. Plain Node.js, no npm packages.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { Store } = require('./store');
const { Ledger, buildTx, certRef, addressOf, pubToB64 } = require('./blockchain');
const { hashPassword, checkPassword, signToken, verifyToken, loadSecret } = require('./auth');
const { certificatePdf, reportPdf } = require('./pdf');
const { sha256, newCertId, normalizeId, clean, sameText } = require('./util');
const qrcode = require('../public/vendor/qrcode.js');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function createApp(opts = {}) {
  const dataDir = opts.dataDir || path.join(__dirname, '..', 'data');
  const publicDir = path.join(__dirname, '..', 'public');
  const uniCode = opts.uniCode || process.env.UNI_CODE || 'CERTICHAIN-UNI-2026';
  const publicUrl = (opts.publicUrl || process.env.PUBLIC_URL || '').replace(/\/$/, '');
  const verifyPerMin = opts.verifyPerMin || 30;
  const sessionSeconds = 2 * 60 * 60;
  const quiet = !!opts.quiet;

  const store = new Store(dataDir);
  const secret = loadSecret(dataDir);
  const keysDir = path.join(dataDir, 'keys');
  fs.mkdirSync(keysDir, { recursive: true });

  // ---------- keys ----------
  function loadOrCreateKey(file) {
    if (fs.existsSync(file)) return crypto.createPrivateKey(fs.readFileSync(file, 'utf8'));
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    return privateKey;
  }
  const authorityKey = loadOrCreateKey(path.join(keysDir, 'authority.pem'));
  const ledger = new Ledger(path.join(dataDir, 'chain.json'), authorityKey);
  const issuerKey = userId => loadOrCreateKey(path.join(keysDir, `issuer-${userId}.pem`));

  // A university gets its own signing key, and the authority registers it on the chain.
  function registerIssuerOnChain(user) {
    const key = issuerKey(user.id);
    const pub = crypto.createPublicKey(key);
    user.issuer_address = addressOf(pub);
    if (!ledger.state.issuers.has(user.issuer_address)) {
      ledger.append([buildTx('REGISTER_ISSUER', {
        issuer: user.issuer_address, issuer_name: user.institution, issuer_pubkey: pubToB64(pub),
      }, authorityKey)]);
    }
  }

  // ---------- small helpers ----------
  const httpError = (status, message) => Object.assign(new Error(message), { status });
  const db = () => store.data;

  function audit(userId, action, detail, certId = null) {
    db().audit.push({ time: new Date().toISOString(), user_id: userId, action, detail, certificate_id: certId });
    if (db().audit.length > 5000) db().audit.splice(0, db().audit.length - 5000);
  }

  const windows = new Map();
  function allow(key, max, ms) {
    const now = Date.now();
    let w = windows.get(key);
    if (!w || now - w.start > ms) w = { count: 0, start: now };
    w.count++;
    windows.set(key, w);
    return w.count <= max;
  }
  const cleaner = setInterval(() => {
    const now = Date.now();
    for (const [k, w] of windows) if (now - w.start > 15 * 60 * 1000) windows.delete(k);
    for (const [k, exp] of revokedTokens) if (exp < now / 1000) revokedTokens.delete(k);
  }, 60 * 1000);
  cleaner.unref();
  const revokedTokens = new Map();   // jti -> exp (logged-out tokens)
  const failures = new Map();        // ip|email -> { count, first }

  const clientIp = req => {
    if (process.env.TRUST_PROXY && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',')[0].trim();
    return req.socket.remoteAddress || 'unknown';
  };

  function baseUrl(req) {
    if (publicUrl) return publicUrl;
    const host = /^[A-Za-z0-9.\-:\[\]]+$/.test(req.headers.host || '') ? req.headers.host : 'localhost';
    const proto = process.env.TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    return `${proto}://${host}`;
  }

  const publicUser = u => ({
    id: u.id, name: u.name, email: u.email, role: u.role, roll_no: u.roll_no || null,
    institution: u.institution || null, organization: u.organization || null,
  });

  // ---------- certificates ----------
  // The fingerprint covers every field that matters, plus a random salt. The salt means
  // the fingerprint on the chain cannot be guessed from a name and a roll number.
  const canonical = c => JSON.stringify([
    c.certificate_id, c.salt, c.roll_no, c.student_name, c.degree, c.branch, c.year,
    c.institution, c.issuer_address, c.issued_at, c.student_email || '',
  ]);

  function safeCert(c) {
    return {
      certificate_id: c.certificate_id, roll_no: c.roll_no, student_name: c.student_name,
      degree: c.degree, branch: c.branch, year: c.year, institution: c.institution,
      status: c.status, issued_at: c.issued_at, revoked_at: c.revoked_at || null,
      revoke_reason: c.revoke_reason || null, replaces: c.replaces || null, replaced_by: c.replaced_by || null,
      chain_block: c.chain_block, chain_tx_hash: c.chain_tx_hash, metadata_hash: c.metadata_hash,
      student_email: c.student_email || null,
    };
  }

  const findCert = id => db().certificates.find(c => c.certificate_id === id);
  const certOrFail = raw => {
    const id = normalizeId(raw);
    if (!id) throw httpError(400, 'That is not a valid certificate ID. It looks like CC-1A2B-3C4D-5E6F-7A8B.');
    return id;
  };
  const studentOwns = (user, c) => user.role === 'student' && c.roll_no === user.roll_no && (!c.student_email || c.student_email === user.email);

  function parseFields(body, defaults = {}, label = '') {
    const pre = label ? `${label}: ` : '';
    const f = {
      roll_no: clean(body.roll_no ?? defaults.roll_no, 30).toUpperCase(),
      student_name: clean(body.student_name ?? defaults.student_name, 100),
      degree: clean(body.degree ?? defaults.degree, 60),
      branch: clean(body.branch ?? defaults.branch, 100),
      year: clean(body.year ?? defaults.year, 4),
      student_email: clean(body.student_email ?? defaults.student_email ?? '', 120).toLowerCase(),
    };
    if (!f.roll_no || !f.student_name || !f.degree || !f.branch) throw httpError(400, `${pre}Roll number, name, degree and branch are all required.`);
    if (!/^\d{4}$/.test(f.year) || +f.year < 1950 || +f.year > 2100) throw httpError(400, `${pre}Year must be 4 digits, for example 2027.`);
    if (f.student_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.student_email)) throw httpError(400, `${pre}Student email is not valid.`);
    return f;
  }

  // One active certificate per student per degree, per university.
  const dupKey = f => `${f.roll_no}|${f.degree.toLowerCase()}`;
  function activeDupKeys(issuerId, ignoreIds = []) {
    return new Set(db().certificates
      .filter(c => c.issuer_id === issuerId && c.status === 'valid' && !ignoreIds.includes(c.certificate_id))
      .map(dupKey));
  }

  function newRecord(user, f, replaces = null) {
    let id;
    do { id = newCertId(); } while (findCert(id));
    return {
      certificate_id: id, salt: crypto.randomBytes(16).toString('hex'), ...f,
      institution: user.institution, issuer_id: user.id, issuer_address: user.issuer_address,
      issued_at: new Date().toISOString(), status: 'valid', revoked_at: null, replaces,
    };
  }

  // Signs the ISSUE transaction for a record and fills in its fingerprint.
  function issueTx(user, rec, replacesId = null) {
    rec.metadata_hash = sha256(canonical(rec));
    return buildTx('ISSUE', {
      issuer: user.issuer_address, cert_ref: certRef(rec.certificate_id), metadata_hash: rec.metadata_hash,
      replaces_ref: replacesId ? certRef(replacesId) : null,
    }, issuerKey(user.id));
  }

  function issueMany(user, rows) {
    const seen = activeDupKeys(user.id);
    const parsed = rows.map((r, i) => {
      const f = parseFields(r || {}, {}, rows.length > 1 ? `Row ${i + 1}` : '');
      const k = dupKey(f);
      if (seen.has(k)) throw httpError(409, `${rows.length > 1 ? `Row ${i + 1}: ` : ''}${f.roll_no} already has an active ${f.degree} certificate.`);
      seen.add(k);
      return f;
    });
    const recs = parsed.map(f => newRecord(user, f));
    const txs = recs.map(r => issueTx(user, r));
    const block = ledger.append(txs);               // chain first, so a rejected block saves nothing
    recs.forEach((r, i) => {
      r.chain_block = block.index; r.chain_tx_hash = txs[i].tx_hash;
      db().certificates.push(r);
      audit(user.id, 'issue', `${r.degree} for ${r.roll_no}`, r.certificate_id);
    });
    store.save();
    return recs;
  }

  function revokeCert(user, cert, reason) {
    const tx = buildTx('REVOKE', {
      issuer: user.issuer_address, cert_ref: certRef(cert.certificate_id), metadata_hash: cert.metadata_hash,
    }, issuerKey(user.id));
    return tx;
  }

  // ---------- verification ----------
  function verifyCert(id, candidate = {}) {
    store.refresh();
    ledger.refresh();
    const rec = findCert(id);
    const checks = [];
    const out = (result, reason, extra = {}) => ({ result, reason, checks, certificate: rec ? safeCert(rec) : null, ...extra });

    if (!ledger.ok) {
      checks.push({ key: 'ledger', label: 'Blockchain ledger is intact', pass: false });
      return out('INVALID', 'The blockchain ledger failed its integrity check, so no certificate can be trusted right now. ' + ledger.error);
    }
    checks.push({ key: 'ledger', label: `Blockchain ledger is intact (${ledger.blocks.length} blocks re-checked)`, pass: true });

    const onchain = ledger.getCert(id);
    if (!rec && !onchain) return out('NOT FOUND', 'No certificate exists with this ID.', { certificate: null });
    if (!onchain) {
      checks.push({ key: 'anchor', label: 'Certificate is anchored on the blockchain', pass: false });
      return out('INVALID', 'The database has a record with this ID, but nothing was ever recorded on the blockchain for it.');
    }
    checks.push({ key: 'issuer', label: `Issued by an authorized university: ${onchain.issuer_name}`, pass: true });
    if (!rec) {
      checks.push({ key: 'data', label: 'Certificate data is available', pass: false });
      return out('INVALID', 'This certificate is on the blockchain, but its data is missing from the database.');
    }
    const hashNow = sha256(canonical(rec));
    const matches = hashNow === onchain.hash;
    checks.push({ key: 'data', label: 'Certificate data matches the fingerprint on the blockchain', pass: matches });
    if (!matches) return out('INVALID', 'The stored data does not match the fingerprint recorded on the blockchain. The data was changed after issuing.');

    const proof = {
      block_index: onchain.issued_block, block_hash: onchain.block_hash, tx_hash: onchain.issued_tx,
      fingerprint: onchain.hash, issuer_address: onchain.issuer, issuer_name: onchain.issuer_name,
      revoked_block: onchain.revoked_block, revoked_tx: onchain.revoked_tx,
    };
    const candidate_match = {
      name: candidate.name ? sameText(candidate.name, rec.student_name) : null,
      roll_no: candidate.roll_no ? sameText(candidate.roll_no, rec.roll_no) : null,
    };
    if (onchain.status === 'revoked') {
      checks.push({ key: 'status', label: 'Status on the blockchain: revoked', pass: false });
      return out('REVOKED', 'The data is genuine, but the university revoked this certificate on the blockchain.', { proof, candidate_match });
    }
    checks.push({ key: 'status', label: 'Status on the blockchain: active', pass: true });
    return out('VALID', 'The data matches the blockchain, the issuer is authorized, and the certificate is active.', { proof, candidate_match });
  }

  function logVerification(cert, verifier, label, result, via) {
    db().verifications.push({
      id: crypto.randomUUID(), certificate_id: cert, verifier_id: verifier, verifier_label: label,
      result, via, time: new Date().toISOString(),
    });
    if (db().verifications.length > 5000) db().verifications.splice(0, db().verifications.length - 5000);
  }

  // ---------- http plumbing ----------
  function setSecurityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  }
  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  function file(res, buffer, type, filename) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buffer.length, 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${filename}"` });
    res.end(buffer);
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      if (req.method === 'GET' || req.method === 'DELETE') return resolve({});
      let data = '';
      req.on('data', chunk => {
        data += chunk;
        if (data.length > 300000) { reject(httpError(413, 'Request is too large.')); req.destroy(); }
      });
      req.on('end', () => {
        if (!data) return resolve({});
        try {
          const parsed = JSON.parse(data);
          resolve(parsed && typeof parsed === 'object' ? parsed : {});
        } catch { reject(httpError(400, 'Request body is not valid JSON.')); }
      });
      req.on('error', reject);
    });
  }
  function currentUser(req) {
    const h = req.headers.authorization || '';
    const payload = verifyToken(h.startsWith('Bearer ') ? h.slice(7) : '', secret);
    if (!payload || revokedTokens.has(payload.jti)) return null;
    const user = db().users.find(u => u.id === payload.sub);
    return user && user.role === payload.role ? { ...user, _jti: payload.jti, _exp: payload.exp } : null;
  }
  function requireUser(ctx, ...roles) {
    if (!ctx.user) throw httpError(401, 'Please log in first.');
    if (roles.length && !roles.includes(ctx.user.role)) throw httpError(403, 'Your account type cannot do this.');
    return ctx.user;
  }

  const safeDecode = v => { try { return decodeURIComponent(v); } catch { return v; } };

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, pattern, handler });
  const ID = '([^/]+)';

  route('GET', /^\/api\/health$/, ctx => json(ctx.res, 200, { ok: true, ledger: ledger.stats() }));

  route('GET', /^\/api\/me$/, ctx => json(ctx.res, 200, publicUser(requireUser(ctx))));

  route('POST', /^\/api\/register$/, ctx => {
    if (!allow('reg|' + ctx.ip, 20, 60 * 60 * 1000)) throw httpError(429, 'Too many sign-ups from this address. Try again later.');
    const b = ctx.body;
    const role = b.role;
    if (!['university', 'employer', 'student'].includes(role)) throw httpError(400, 'Account type must be university, employer or student.');
    const name = clean(b.name, 100), email = clean(b.email, 120).toLowerCase(), password = String(b.password || '');
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw httpError(400, 'A name and a valid email are required.');
    if (password.length < 8 || password.length > 200) throw httpError(400, 'Password must be 8 or more characters.');
    if (db().users.some(u => u.email === email)) throw httpError(409, 'This email is already registered.');

    const user = { id: crypto.randomUUID(), name, email, role, password_hash: hashPassword(password), created_at: new Date().toISOString() };
    if (role === 'student') {
      user.roll_no = clean(b.roll_no, 30).toUpperCase();
      if (!user.roll_no) throw httpError(400, 'Students need a roll number.');
      if (db().users.some(u => u.role === 'student' && u.roll_no === user.roll_no)) throw httpError(409, 'An account already exists for this roll number.');
    }
    if (role === 'employer') {
      user.organization = clean(b.organization, 120);
      if (!user.organization) throw httpError(400, 'Employers need an organization name.');
    }
    if (role === 'university') {
      user.institution = clean(b.institution, 120);
      if (!user.institution) throw httpError(400, 'Universities need an institution name.');
      if (b.registration_code !== uniCode) throw httpError(403, 'Wrong university registration code.');
      registerIssuerOnChain(user);
    }
    db().users.push(user);
    audit(user.id, 'register', role);
    store.save();
    json(ctx.res, 201, publicUser(user));
  });

  route('POST', /^\/api\/login$/, ctx => {
    const email = clean(ctx.body.email, 120).toLowerCase();
    const fkey = ctx.ip + '|' + email;
    const f = failures.get(fkey);
    if (f && f.count >= 5 && Date.now() - f.first < 5 * 60 * 1000) throw httpError(429, 'Too many wrong attempts. Wait 5 minutes and try again.');
    const user = db().users.find(u => u.email === email);
    if (!user || !checkPassword(String(ctx.body.password || ''), user.password_hash)) {
      const cur = f && Date.now() - f.first < 5 * 60 * 1000 ? f : { count: 0, first: Date.now() };
      cur.count++; failures.set(fkey, cur);
      throw httpError(401, 'Wrong email or password.');
    }
    failures.delete(fkey);
    const token = signToken({ sub: user.id, role: user.role }, secret, sessionSeconds);
    audit(user.id, 'login', user.email);
    store.save();
    json(ctx.res, 200, { token, user: publicUser(user) });
  });

  route('POST', /^\/api\/logout$/, ctx => {
    if (ctx.user) revokedTokens.set(ctx.user._jti, ctx.user._exp);
    json(ctx.res, 200, { ok: true });
  });

  // --- university: issue ---
  route('POST', /^\/api\/certificates$/, ctx => {
    const user = requireUser(ctx, 'university');
    const [rec] = issueMany(user, [ctx.body]);
    json(ctx.res, 201, safeCert(rec));
  });

  route('POST', /^\/api\/certificates\/bulk$/, ctx => {
    const user = requireUser(ctx, 'university');
    const rows = ctx.body.rows;
    if (!Array.isArray(rows) || rows.length === 0) throw httpError(400, 'Send at least one row.');
    if (rows.length > 200) throw httpError(400, 'A bulk upload can hold at most 200 rows.');
    const recs = issueMany(user, rows);
    json(ctx.res, 201, { count: recs.length, block: recs[0].chain_block, certificates: recs.map(safeCert) });
  });

  // --- list: university sees what it issued, student sees their own ---
  route('GET', /^\/api\/certificates$/, ctx => {
    const user = requireUser(ctx, 'university', 'student');
    const list = user.role === 'university'
      ? db().certificates.filter(c => c.issuer_id === user.id)
      : db().certificates.filter(c => studentOwns(user, c));
    json(ctx.res, 200, list.map(safeCert).reverse());
  });

  route('POST', new RegExp(`^/api/certificates/${ID}/revoke$`), ctx => {
    const user = requireUser(ctx, 'university');
    const cert = findCert(certOrFail(ctx.params[0]));
    if (!cert || cert.issuer_id !== user.id) throw httpError(404, 'Certificate not found.');
    if (cert.status === 'revoked') throw httpError(409, 'This certificate is already revoked.');
    const reason = clean(ctx.body.reason, 200);
    const tx = revokeCert(user, cert, reason);
    const block = ledger.append([tx]);
    cert.status = 'revoked'; cert.revoked_at = tx.timestamp; cert.revoke_reason = reason || null; cert.revoked_block = block.index;
    audit(user.id, 'revoke', reason || 'no reason given', cert.certificate_id);
    store.save();
    json(ctx.res, 200, safeCert(cert));
  });

  // Correct a mistake: revoke the old certificate and issue a new one in the same block.
  route('POST', new RegExp(`^/api/certificates/${ID}/reissue$`), ctx => {
    const user = requireUser(ctx, 'university');
    const old = findCert(certOrFail(ctx.params[0]));
    if (!old || old.issuer_id !== user.id) throw httpError(404, 'Certificate not found.');
    if (old.status === 'revoked') throw httpError(409, 'This certificate is already revoked. Issue a new one instead.');
    const f = parseFields(ctx.body, old);
    const rec = newRecord(user, f, old.certificate_id);
    const issue = issueTx(user, rec, old.certificate_id);
    const reason = clean(ctx.body.reason, 200) || 'Corrected and reissued';
    const revoke = revokeCert(user, old, reason);
    const block = ledger.append([revoke, issue]);
    old.status = 'revoked'; old.revoked_at = revoke.timestamp; old.revoke_reason = reason; old.replaced_by = rec.certificate_id;
    rec.chain_block = block.index; rec.chain_tx_hash = issue.tx_hash;
    db().certificates.push(rec);
    audit(user.id, 'reissue', `${old.certificate_id} replaced by ${rec.certificate_id}`, rec.certificate_id);
    store.save();
    json(ctx.res, 201, { old: safeCert(old), certificate: safeCert(rec) });
  });

  // PDF certificate: the issuing university or the student who owns it
  route('GET', new RegExp(`^/api/certificates/${ID}/pdf$`), ctx => {
    const user = requireUser(ctx, 'university', 'student');
    const cert = findCert(certOrFail(ctx.params[0]));
    const allowed = cert && (user.role === 'university' ? cert.issuer_id === user.id : studentOwns(user, cert));
    if (!allowed) throw httpError(404, 'Certificate not found.');
    const url = `${baseUrl(ctx.req)}/#verify/${cert.certificate_id}`;
    const qr = qrcode(0, 'M'); qr.addData(url); qr.make();
    audit(user.id, 'download-pdf', '', cert.certificate_id);
    store.save();
    file(ctx.res, certificatePdf(cert, qr, url), 'application/pdf', `${cert.certificate_id}.pdf`);
  });

  // --- employer: verify ---
  route('GET', new RegExp(`^/api/verify/${ID}$`), ctx => {
    const user = requireUser(ctx, 'employer', 'university');
    if (!allow('verify|' + user.id, verifyPerMin, 60 * 1000)) throw httpError(429, 'Too many checks. Wait a minute and try again.');
    const id = certOrFail(ctx.params[0]);
    const q = ctx.query;
    const r = verifyCert(id, { name: clean(q.get('name'), 100), roll_no: clean(q.get('roll_no'), 30) });
    if (r.result !== 'NOT FOUND') logVerification(id, user.id, user.organization || user.institution || user.name, r.result, 'employer');
    audit(user.id, 'verify', r.result, id);
    store.save();
    json(ctx.res, 200, r);
  });

  route('GET', new RegExp(`^/api/verify/${ID}/report$`), ctx => {
    const user = requireUser(ctx, 'employer', 'university');
    if (!allow('verify|' + user.id, verifyPerMin, 60 * 1000)) throw httpError(429, 'Too many checks. Wait a minute and try again.');
    const id = certOrFail(ctx.params[0]);
    const r = verifyCert(id);
    const c = r.certificate;
    const rows = [['Certificate ID', id]];
    if (c) rows.push(['Student', c.student_name], ['Roll number', c.roll_no], ['Degree', c.degree], ['Branch', c.branch],
      ['Year', c.year], ['University', c.institution], ['Issued', c.issued_at]);
    if (r.proof) rows.push(['Block number', String(r.proof.block_index)], ['Fingerprint', r.proof.fingerprint.slice(0, 32) + '...'],
      ['Transaction', r.proof.tx_hash.slice(0, 32) + '...']);
    audit(user.id, 'report', r.result, id);
    store.save();
    file(ctx.res, reportPdf({
      result: r.result, reason: r.reason, rows, checks: r.checks, generatedAt: new Date().toISOString(),
      verifiedBy: user.organization || user.institution || user.name,
    }), 'application/pdf', `${id}-report.pdf`);
  });

  // --- student: share links (this is the student's consent) ---
  route('POST', new RegExp(`^/api/certificates/${ID}/share$`), ctx => {
    const user = requireUser(ctx, 'student');
    const cert = findCert(certOrFail(ctx.params[0]));
    if (!cert || !studentOwns(user, cert)) throw httpError(404, 'Certificate not found.');
    const days = Math.min(30, Math.max(1, parseInt(ctx.body.days, 10) || 7));
    const share = {
      token: crypto.randomBytes(18).toString('base64url'), certificate_id: cert.certificate_id, student_id: user.id,
      created_at: new Date().toISOString(), expires_at: new Date(Date.now() + days * 86400000).toISOString(), revoked: false,
    };
    db().shares.push(share);
    audit(user.id, 'share', `${days} days`, cert.certificate_id);
    store.save();
    json(ctx.res, 201, { ...share, url: `${baseUrl(ctx.req)}/#share/${share.token}` });
  });

  route('GET', /^\/api\/shares$/, ctx => {
    const user = requireUser(ctx, 'student');
    const now = Date.now();
    json(ctx.res, 200, db().shares
      .filter(s => s.student_id === user.id && !s.revoked && new Date(s.expires_at).getTime() > now)
      .map(s => ({ token: s.token, certificate_id: s.certificate_id, expires_at: s.expires_at, url: `${baseUrl(ctx.req)}/#share/${s.token}` }))
      .reverse());
  });

  route('DELETE', /^\/api\/shares\/([A-Za-z0-9_-]+)$/, ctx => {
    const user = requireUser(ctx, 'student');
    const s = db().shares.find(x => x.token === ctx.params[0] && x.student_id === user.id);
    if (!s) throw httpError(404, 'Share link not found.');
    s.revoked = true;
    audit(user.id, 'unshare', '', s.certificate_id);
    store.save();
    json(ctx.res, 200, { ok: true });
  });

  // Public: anyone holding a valid share link sees the result
  route('GET', /^\/api\/shared\/([A-Za-z0-9_-]+)$/, ctx => {
    if (!allow('shared|' + ctx.ip, 60, 60 * 1000)) throw httpError(429, 'Too many requests. Wait a minute and try again.');
    const s = db().shares.find(x => x.token === ctx.params[0]);
    if (!s || s.revoked || new Date(s.expires_at).getTime() < Date.now()) throw httpError(404, 'This link is invalid or has expired.');
    const r = verifyCert(s.certificate_id);
    logVerification(s.certificate_id, null, 'Someone with a share link', r.result, 'share');
    store.save();
    json(ctx.res, 200, { ...r, shared_until: s.expires_at });
  });

  // --- verification history ---
  route('GET', /^\/api\/history$/, ctx => {
    const user = requireUser(ctx, 'student', 'employer', 'university');
    let list;
    if (user.role === 'employer') list = db().verifications.filter(v => v.verifier_id === user.id);
    else if (user.role === 'student') {
      const mine = new Set(db().certificates.filter(c => studentOwns(user, c)).map(c => c.certificate_id));
      list = db().verifications.filter(v => mine.has(v.certificate_id));
    } else {
      const mine = new Set(db().certificates.filter(c => c.issuer_id === user.id).map(c => c.certificate_id));
      list = db().verifications.filter(v => mine.has(v.certificate_id));
    }
    json(ctx.res, 200, list.slice(-100).reverse().map(v => ({
      certificate_id: v.certificate_id, verifier: v.verifier_label, result: v.result, via: v.via, time: v.time,
    })));
  });

  route('GET', /^\/api\/stats$/, ctx => {
    const user = requireUser(ctx, 'university');
    const mine = db().certificates.filter(c => c.issuer_id === user.id);
    const ids = new Set(mine.map(c => c.certificate_id));
    json(ctx.res, 200, {
      issued: mine.length, active: mine.filter(c => c.status === 'valid').length,
      revoked: mine.filter(c => c.status === 'revoked').length,
      verifications: db().verifications.filter(v => ids.has(v.certificate_id)).length,
      issuer_address: user.issuer_address, ledger: ledger.stats(),
    });
  });

  route('GET', /^\/api\/audit$/, ctx => {
    const user = requireUser(ctx, 'university');
    const mine = new Set(db().certificates.filter(c => c.issuer_id === user.id).map(c => c.certificate_id));
    json(ctx.res, 200, db().audit.filter(a => a.user_id === user.id || (a.certificate_id && mine.has(a.certificate_id)))
      .slice(-200).reverse().map(a => ({ time: a.time, action: a.action, detail: a.detail, certificate_id: a.certificate_id })));
  });

  // --- public chain explorer (fingerprints only, no personal data) ---
  route('GET', /^\/api\/chain$/, ctx => {
    if (!allow('chain|' + ctx.ip, 120, 60 * 1000)) throw httpError(429, 'Too many requests.');
    ledger.refresh();
    const limit = Math.min(50, Math.max(1, parseInt(ctx.query.get('limit'), 10) || 10));
    const before = parseInt(ctx.query.get('before'), 10);
    const end = Number.isInteger(before) ? Math.min(before, ledger.blocks.length) : ledger.blocks.length;
    const slice = ledger.blocks.slice(Math.max(0, end - limit), end).reverse();
    const issuers = [...ledger.state.issuers.values()].map(i => ({ address: i.address, name: i.name, registered_block: i.registered_block }));
    json(ctx.res, 200, {
      ...ledger.stats(), issuers_list: issuers,
      blocks: slice.map(b => ({
        index: b.index, timestamp: b.timestamp, hash: b.hash, prev_hash: b.prev_hash, merkle_root: b.merkle_root, sealer: b.sealer,
        txs: b.txs.map(t => ({
          type: t.type, tx_hash: t.tx_hash, sender: t.sender, issuer_name: t.issuer_name || (ledger.state.issuers.get(t.sender) || {}).name || null,
          cert_ref: t.cert_ref, metadata_hash: t.metadata_hash, timestamp: t.timestamp,
        })),
      })),
    });
  });

  route('GET', /^\/api\/chain\/validate$/, ctx => {
    if (!allow('validate|' + ctx.ip, 20, 60 * 1000)) throw httpError(429, 'Too many requests.');
    ledger.loadFromDisk();
    json(ctx.res, 200, { ...ledger.validate(), checked_at: new Date().toISOString() });
  });

  // ---------- static files ----------
  function serveStatic(res, pathname) {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { rel = '/'; }
    if (rel === '/') rel = '/index.html';
    const full = path.normalize(path.join(publicDir, rel));
    if (!full.startsWith(publicDir + path.sep) || path.basename(full).startsWith('.') ||
        !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(full).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'Method not allowed.');
        return serveStatic(res, url.pathname);
      }
      store.refresh();
      const matches = routes.filter(r => r.pattern.test(url.pathname));
      if (!matches.length) throw httpError(404, 'Not found');
      const r = matches.find(m => m.method === req.method);
      if (!r) throw httpError(405, 'Method not allowed.');
      const ctx = {
        req, res, ip: clientIp(req), query: url.searchParams,
        params: url.pathname.match(r.pattern).slice(1).map(safeDecode), body: await readBody(req),
      };
      ctx.user = currentUser(req);
      await r.handler(ctx);
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e.status) return json(res, e.status, { error: e.message });
      if (!quiet) console.error(e);
      json(res, 500, { error: 'Something went wrong on the server.' });
    }
  });

  // ---------- first run: demo accounts and three sample certificates ----------
  function seedDemo() {
    if (db().users.length) return;
    const mk = (role, name, email, extra = {}) => {
      const u = { id: crypto.randomUUID(), name, email, role, password_hash: hashPassword('demo123456'), created_at: new Date().toISOString(), ...extra };
      db().users.push(u);
      return u;
    };
    const uni = mk('university', 'Registrar Office', 'university@demo.edu', { institution: 'University of Lucknow (Demo)' });
    registerIssuerOnChain(uni);
    mk('employer', 'Demo HR', 'employer@demo.com', { organization: 'Demo Technologies Pvt Ltd' });
    mk('student', 'Demo Student', 'student@demo.edu', { roll_no: 'DEMO001' });
    store.save();
    const made = issueMany(uni, [
      { roll_no: 'DEMO001', student_name: 'Demo Student', degree: 'B.Tech', branch: 'Computer Science & Engineering', year: '2027' },
      { roll_no: 'DEMO002', student_name: 'Ananya Rao', degree: 'M.Tech', branch: 'Data Science', year: '2026' },
      { roll_no: 'DEMO003', student_name: 'Rohan Mehta', degree: 'BCA', branch: 'Computer Applications', year: '2025' },
    ]);
    const revoked = made[2];
    const tx = revokeCert(uni, revoked, 'Sample revoked certificate');
    const block = ledger.append([tx]);
    revoked.status = 'revoked'; revoked.revoked_at = tx.timestamp; revoked.revoke_reason = 'Sample revoked certificate'; revoked.revoked_block = block.index;
    store.save();
    if (!quiet) {
      console.log('First run: created demo accounts and sample certificates.');
      console.log(`  valid certificate   ${made[0].certificate_id}  (DEMO001)`);
      console.log(`  valid certificate   ${made[1].certificate_id}  (DEMO002)`);
      console.log(`  revoked certificate ${made[2].certificate_id}  (DEMO003)`);
    }
  }
  if (!opts.noSeed) seedDemo();
  if (!ledger.ok && !quiet) console.error('WARNING: ledger integrity check failed: ' + ledger.error);

  return {
    server, store, ledger,
    listen: port => new Promise(resolve => server.listen(port, () => resolve(server.address().port))),
    close: () => new Promise(resolve => { clearInterval(cleaner); server.close(() => resolve()); }),
  };
}

module.exports = { createApp };
