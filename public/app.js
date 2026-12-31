// CertiChain frontend: routing, forms and dashboards for the three roles.
(() => {
'use strict';
const $ = s => document.querySelector(s);
const SECTION_IDS = ['how', 'features', 'roles', 'results', 'security', 'faq'];
let token = sessionStorage.getItem('cc_token');
let me = null;
let issuedCache = [];
let bulkRows = [];
let oldestShown = null;

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = h => (h ? h.slice(0, 10) + '…' + h.slice(-6) : '');
const when = t => (t ? new Date(t).toLocaleString() : '');
const resultClass = r => String(r).toLowerCase().replace(' ', '');
const show = (sel, on = true) => $(sel).classList.toggle('hidden', !on);
function msg(el, text, isErr = false) { el.textContent = text; el.classList.toggle('err', isErr); }
const badge = status => `<span class="badge b-${esc(status)}">${esc(String(status).toUpperCase())}</span>`;

// ---------- API ----------
async function api(url, { method = 'GET', body, blob = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    let text = 'Request failed';
    try { text = (await res.json()).error || text; } catch { /* keep default */ }
    const err = new Error(text);
    err.status = res.status;
    throw err;
  }
  if (blob) return res.blob();
  return (res.headers.get('content-type') || '').includes('json') ? res.json() : res.text();
}

async function download(url, filename) {
  const blob = await api(url, { blob: true });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function tableOrEmpty(rows, headers, empty) {
  if (!rows.length) return `<p class="hint">${esc(empty)}</p>`;
  return `<table><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${rows.join('')}</table>`;
}

// ---------- routing (hash based) ----------
const VIEWS = { home: '#homeView', auth: '#authView', app: '#appView', chain: '#chainView', share: '#shareView' };
function showView(name) { for (const k in VIEWS) show(VIEWS[k], k === name); }

function route() {
  const h = decodeURIComponent(location.hash.slice(1) || 'home');
  $('#mainNav').classList.remove('open');

  if (h === 'login' || h === 'register') { showView('auth'); switchTab(h); return; }
  if (h === 'dashboard') {
    if (!me) { location.hash = 'login'; return; }
    showView('app');
    return;
  }
  if (h === 'chain') { showView('chain'); window.scrollTo(0, 0); loadChain(true); return; }
  if (h.startsWith('share/')) { showView('share'); window.scrollTo(0, 0); loadShared(h.slice(6)); return; }
  if (h.startsWith('verify/')) {
    // A QR code on a certificate opens this. Employers go straight to the result.
    const id = h.slice(7);
    if (me && ['employer', 'university'].includes(me.role)) { location.hash = 'dashboard'; runVerify(id); }
    else { sessionStorage.setItem('cc_pending_verify', id); location.hash = 'login'; msg($('#authMsg'), 'Log in as an employer to check this certificate.'); }
    return;
  }
  showView('home');
  if (SECTION_IDS.includes(h)) requestAnimationFrame(() => document.getElementById(h).scrollIntoView());
  else if (h === 'home') window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
$('#menuBtn').onclick = () => $('#mainNav').classList.toggle('open');

// ---------- login / register ----------
function switchTab(which) {
  const login = which === 'login';
  show('#loginForm', login);
  show('#registerForm', !login);
  $('#tabLogin').classList.toggle('active', login);
  $('#tabRegister').classList.toggle('active', !login);
  if (!sessionStorage.getItem('cc_pending_verify')) msg($('#authMsg'), '');
}
$('#tabLogin').onclick = () => { location.hash = 'login'; };
$('#tabRegister').onclick = () => { location.hash = 'register'; };

function updateRegisterFields(role) {
  show('#uniFields', role === 'university');
  show('#orgField', role === 'employer');
  show('#rollField', role === 'student');
}
$('#roleSelect').onchange = e => updateRegisterFields(e.target.value);
updateRegisterFields($('#roleSelect').value);

async function afterLogin(data) {
  token = data.token;
  sessionStorage.setItem('cc_token', token);
  await start();
}
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  try { await afterLogin(await api('/api/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) })); }
  catch (err) { msg($('#authMsg'), err.message, true); }
};
$('#registerForm').onsubmit = async e => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  try {
    await api('/api/register', { method: 'POST', body });
    await afterLogin(await api('/api/login', { method: 'POST', body: { email: body.email, password: body.password } }));
  } catch (err) { msg($('#authMsg'), err.message, true); }
};
$('#logoutBtn').onclick = async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
  token = null; me = null;
  sessionStorage.removeItem('cc_token');
  location.hash = 'home';
  await start();
};
$('#heroVerify').onclick = () => { location.hash = (me && me.role === 'employer') ? 'dashboard' : 'login'; };

// ---------- start: decide what to show ----------
async function start() {
  me = null;
  if (token) {
    try { me = await api('/api/me'); } catch { token = null; sessionStorage.removeItem('cc_token'); }
  }
  if (me) {
    show('#who', true); show('#loginLink', false); show('#registerLink', false);
    $('#whoName').textContent = `${me.name} (${me.role})`;
    show('#universityPanel', me.role === 'university');
    show('#employerPanel', me.role === 'employer');
    show('#studentPanel', me.role === 'student');
    try {
      if (me.role === 'university') await loadUniversity();
      if (me.role === 'student') await loadStudent();
      if (me.role === 'employer') await loadHistory('#empHistory');
    } catch (err) { console.error(err); }
    const pending = sessionStorage.getItem('cc_pending_verify');
    if (pending && ['employer', 'university'].includes(me.role)) {
      sessionStorage.removeItem('cc_pending_verify');
      location.hash = 'dashboard';
      runVerify(pending);
      return;
    }
    if (['#login', '#register'].includes(location.hash)) location.hash = 'dashboard';
  } else {
    show('#who', false); show('#loginLink', true); show('#registerLink', true);
    if (location.hash === '#dashboard') location.hash = 'login';
  }
  route();
}

// =====================================================================
// UNIVERSITY
// =====================================================================
async function loadUniversity() {
  await Promise.all([loadStats(), loadIssued(), loadHistory('#uniHistory'), loadAudit()]);
}

async function loadStats() {
  const s = await api('/api/stats');
  $('#uniStats').innerHTML = [
    [s.issued, 'certificates issued'], [s.active, 'active'], [s.revoked, 'revoked'], [s.ledger.height, 'blocks on the chain'],
  ].map(([n, l]) => `<div class="stat"><b>${esc(n)}</b><span>${esc(l)}</span></div>`).join('');
}

$('#issueForm').onsubmit = async e => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  try {
    const cert = await api('/api/certificates', { method: 'POST', body });
    msg($('#issueMsg'), `Issued and recorded in block #${cert.chain_block}. Certificate ID: ${cert.certificate_id}`);
    e.target.reset();
    await loadUniversity();
  } catch (err) { msg($('#issueMsg'), err.message, true); }
};

function certRow(c) {
  const note = c.replaced_by ? `<br><span class="hint">replaced by ${esc(c.replaced_by)}</span>` : c.replaces ? `<br><span class="hint">replaces ${esc(c.replaces)}</span>` : '';
  return `<tr>
    <td><span class="mono">${esc(c.certificate_id)}</span>${note}</td><td>${esc(c.student_name)}</td><td>${esc(c.roll_no)}</td>
    <td>${esc(c.degree)}, ${esc(c.year)}</td><td>#${esc(c.chain_block)}</td><td>${badge(c.status)}</td>
    <td><div class="actions">
      <button class="btn btn-outline btn-sm" data-pdf="${esc(c.certificate_id)}" type="button">PDF</button>
      ${c.status === 'valid' ? `<button class="btn btn-outline btn-sm" data-fix="${esc(c.certificate_id)}" type="button">Correct</button>
      <button class="btn btn-danger btn-sm" data-revoke="${esc(c.certificate_id)}" type="button">Revoke</button>` : ''}
    </div></td></tr>`;
}

function renderIssued() {
  const q = $('#certSearch').value.trim().toLowerCase();
  const list = q ? issuedCache.filter(c => [c.certificate_id, c.student_name, c.roll_no].some(v => String(v).toLowerCase().includes(q))) : issuedCache;
  $('#issuedList').innerHTML = tableOrEmpty(list.slice(0, 100).map(certRow),
    ['ID', 'Student', 'Roll', 'Degree', 'Block', 'Status', ''], q ? 'No certificate matches your search.' : 'No certificates issued yet.');
}
async function loadIssued() { issuedCache = await api('/api/certificates'); renderIssued(); }
$('#certSearch').oninput = renderIssued;

$('#issuedList').onclick = async e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  try {
    if (btn.dataset.pdf) await download(`/api/certificates/${encodeURIComponent(btn.dataset.pdf)}/pdf`, btn.dataset.pdf + '.pdf');
    else if (btn.dataset.revoke) {
      const id = btn.dataset.revoke;
      if (!confirm(`Revoke ${id}? A revocation is written to the blockchain and cannot be undone.`)) return;
      const reason = prompt('Reason for revoking (optional):') || '';
      await api(`/api/certificates/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: { reason } });
      await loadUniversity();
    } else if (btn.dataset.fix) openReissue(btn.dataset.fix);
  } catch (err) { alert(err.message); }
};

function openReissue(id) {
  const c = issuedCache.find(x => x.certificate_id === id);
  if (!c) return;
  const f = $('#reissueForm');
  f.cert_id.value = c.certificate_id;
  for (const k of ['roll_no', 'student_name', 'degree', 'branch', 'year']) f[k].value = c[k];
  f.reason.value = '';
  msg($('#reissueMsg'), '');
  $('#reissueDlg').showModal();
}
$('#reissueCancel').onclick = () => $('#reissueDlg').close();
$('#reissueForm').onsubmit = async e => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  const id = body.cert_id; delete body.cert_id;
  try {
    const r = await api(`/api/certificates/${encodeURIComponent(id)}/reissue`, { method: 'POST', body });
    $('#reissueDlg').close();
    msg($('#issueMsg'), `Corrected. New certificate ID: ${r.certificate.certificate_id} (the old one is now revoked).`);
    await loadUniversity();
  } catch (err) { msg($('#reissueMsg'), err.message, true); }
};

// --- bulk CSV ---
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c.trim() !== '')) rows.push(row);
  return rows;
}

$('#csvTemplate').onclick = e => {
  e.preventDefault();
  const csv = 'roll_no,student_name,degree,branch,year,student_email\n2310013135074,Naman Shakti,B.Tech,Computer Science & Engineering,2027,\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'certichain-template.csv';
  a.click();
};

$('#csvFile').onchange = async e => {
  bulkRows = [];
  $('#bulkBtn').disabled = true;
  msg($('#bulkMsg'), '');
  const f = e.target.files[0];
  if (!f) { $('#bulkPreview').textContent = ''; return; }
  const rows = parseCSV(await f.text());
  const head = (rows.shift() || []).map(h => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const need = ['roll_no', 'student_name', 'degree', 'branch', 'year'];
  const missing = need.filter(k => !head.includes(k));
  if (missing.length) { $('#bulkPreview').textContent = `Missing columns: ${missing.join(', ')}`; return; }
  bulkRows = rows.map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
  if (bulkRows.length > 200) { $('#bulkPreview').textContent = 'Too many rows. The limit is 200 per upload.'; bulkRows = []; return; }
  $('#bulkPreview').textContent = `${bulkRows.length} rows ready. First row: ${bulkRows[0] ? bulkRows[0].student_name + ' (' + bulkRows[0].roll_no + ')' : 'none'}.`;
  $('#bulkBtn').disabled = bulkRows.length === 0;
};

$('#bulkBtn').onclick = async () => {
  $('#bulkBtn').disabled = true;
  try {
    const r = await api('/api/certificates/bulk', { method: 'POST', body: { rows: bulkRows } });
    msg($('#bulkMsg'), `Issued ${r.count} certificates in block #${r.block}.`);
    $('#csvFile').value = ''; $('#bulkPreview').textContent = ''; bulkRows = [];
    await loadUniversity();
  } catch (err) { msg($('#bulkMsg'), err.message, true); $('#bulkBtn').disabled = false; }
};

async function loadAudit() {
  const logs = await api('/api/audit');
  $('#auditList').innerHTML = tableOrEmpty(
    logs.slice(0, 30).map(l => `<tr><td>${esc(when(l.time))}</td><td>${esc(l.action)}</td><td>${esc(l.detail)}</td><td class="mono">${esc(l.certificate_id || '')}</td></tr>`),
    ['Time', 'Action', 'Detail', 'Certificate'], 'No activity yet.');
}

async function loadHistory(sel) {
  const list = await api('/api/history');
  $(sel).innerHTML = tableOrEmpty(
    list.slice(0, 25).map(v => `<tr><td>${esc(when(v.time))}</td><td class="mono">${esc(v.certificate_id)}</td><td>${esc(v.verifier)}</td><td><span class="badge b-${resultClass(v.result)}">${esc(v.result)}</span></td></tr>`),
    ['Time', 'Certificate', 'Checked by', 'Result'], 'No checks yet.');
}

// =====================================================================
// RESULT CARD (employer and public share page)
// =====================================================================
function renderResult(r, { id, report = false, shared = false } = {}) {
  const cls = resultClass(r.result);
  const c = r.certificate;
  const showDetails = c && r.result !== 'NOT FOUND';
  const checks = (r.checks || []).map(k => `<li><span class="dot ${k.pass ? '' : 'no'}">${k.pass ? '✓' : '✕'}</span><span>${esc(k.label)}</span></li>`).join('');
  const m = r.candidate_match || {};
  const matchLine = (label, v) => v === null || v === undefined ? '' :
    `<dt>${esc(label)}</dt><dd class="${v ? 'match-yes' : 'match-no'}">${v ? 'Matches the certificate' : 'Does NOT match the certificate'}</dd>`;
  const details = showDetails ? `
    <dl class="kv">
      <dt>Student</dt><dd>${esc(c.student_name)}</dd><dt>Roll number</dt><dd>${esc(c.roll_no)}</dd>
      <dt>Degree</dt><dd>${esc(c.degree)}, ${esc(c.branch)}, ${esc(c.year)}</dd>
      <dt>University</dt><dd>${esc(c.institution)}</dd><dt>Issued</dt><dd>${esc(when(c.issued_at))}</dd>
      ${c.revoked_at ? `<dt>Revoked</dt><dd>${esc(when(c.revoked_at))}${c.revoke_reason ? ' · ' + esc(c.revoke_reason) : ''}</dd>` : ''}
      ${matchLine('Name check', m.name)}${matchLine('Roll number check', m.roll_no)}
    </dl>` : '';
  const proof = r.proof ? `
    <div class="proof"><b>Blockchain proof</b><br>
      Block <b>#${esc(r.proof.block_index)}</b> · fingerprint <span class="mono" title="${esc(r.proof.fingerprint)}">${esc(short(r.proof.fingerprint))}</span><br>
      Transaction <span class="mono" title="${esc(r.proof.tx_hash)}">${esc(short(r.proof.tx_hash))}</span> · issuer <span class="mono">${esc(r.proof.issuer_address.slice(0, 12))}…</span>
    </div>` : '';
  return `
    <div class="result rc-${cls}">
      <span class="badge b-${cls}">${esc(r.result)}</span>
      <p style="margin-top:10px">${esc(r.reason)}</p>
      <ul class="checks">${checks}</ul>
      ${details}${proof}
      ${report ? `<div class="actions" style="margin-top:14px"><button class="btn btn-outline btn-sm" id="reportBtn" data-id="${esc(id)}" type="button">Download PDF report</button></div>` : ''}
      ${shared ? `<p class="hint" style="margin-top:12px">A valid certificate proves the data is genuine. Compare the name and roll number with the person in front of you.</p>` : ''}
    </div>`;
}

// =====================================================================
// EMPLOYER
// =====================================================================
async function runVerify(rawId, extra = {}) {
  const box = $('#verifyResult');
  try {
    const q = new URLSearchParams();
    if (extra.name) q.set('name', extra.name);
    if (extra.roll_no) q.set('roll_no', extra.roll_no);
    // the QR code holds a link, so accept either a plain ID or a full link
    const id = String(rawId).trim().replace(/^.*#verify\//i, '');
    $('#vId').value = id;
    const r = await api(`/api/verify/${encodeURIComponent(id)}${q.toString() ? '?' + q : ''}`);
    box.innerHTML = renderResult(r, { id, report: r.result !== 'NOT FOUND' });
    if (me.role === 'employer') loadHistory('#empHistory').catch(() => {});
  } catch (err) { box.innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
}

$('#verifyForm').onsubmit = e => {
  e.preventDefault();
  const f = new FormData(e.target);
  runVerify(f.get('id'), { name: String(f.get('name') || '').trim(), roll_no: String(f.get('roll_no') || '').trim() });
};
$('#verifyResult').onclick = async e => {
  const b = e.target.closest('#reportBtn');
  if (!b) return;
  try { await download(`/api/verify/${encodeURIComponent(b.dataset.id)}/report`, `${b.dataset.id}-report.pdf`); }
  catch (err) { alert(err.message); }
};

// =====================================================================
// STUDENT
// =====================================================================
async function loadStudent() { await Promise.all([loadMine(), loadShares(), loadHistory('#stuHistory')]); }

async function loadMine() {
  const list = await api('/api/certificates');
  $('#myList').innerHTML = list.length ? list.map(c => `
    <div class="cert-card">
      <div class="dash-head" style="margin-bottom:8px"><h3>${esc(c.degree)}, ${esc(c.year)}</h3>${badge(c.status)}</div>
      <p class="hint">${esc(c.branch)} · ${esc(c.institution)}</p>
      <p class="hint" style="margin:4px 0 12px">ID: <span class="mono">${esc(c.certificate_id)}</span> · block #${esc(c.chain_block)}</p>
      <div class="actions">
        <button class="btn btn-outline btn-sm" data-pdf="${esc(c.certificate_id)}" type="button">Download PDF</button>
        ${c.status === 'valid' ? `<select data-days="${esc(c.certificate_id)}" style="width:auto;padding:6px 10px"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select>
        <button class="btn btn-coral btn-sm" data-share="${esc(c.certificate_id)}" type="button">Create share link</button>` : ''}
      </div>
      <div data-sharebox="${esc(c.certificate_id)}"></div>
    </div>`).join('') : '<p class="hint">No certificates yet. Your university issues them using your roll number.</p>';
}

function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text); qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}
function shareBox(s) {
  return `<div class="share-box">
    <div class="qr">${qrSvg(s.url)}</div>
    <div style="flex:1;min-width:220px">
      <label style="margin-top:0">Share link (valid until ${esc(new Date(s.expires_at).toLocaleDateString())})</label>
      <input readonly value="${esc(s.url)}" data-copy>
      <div class="actions" style="margin-top:8px"><button class="btn btn-outline btn-sm" data-copybtn type="button">Copy link</button></div>
    </div></div>`;
}

$('#myList').onclick = async e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  try {
    if (btn.dataset.pdf) await download(`/api/certificates/${encodeURIComponent(btn.dataset.pdf)}/pdf`, btn.dataset.pdf + '.pdf');
    else if (btn.dataset.share) {
      const id = btn.dataset.share;
      const days = $(`[data-days="${id}"]`).value;
      const s = await api(`/api/certificates/${encodeURIComponent(id)}/share`, { method: 'POST', body: { days } });
      $(`[data-sharebox="${id}"]`).innerHTML = shareBox(s);
      await loadShares();
    } else if (btn.dataset.copybtn !== undefined) copyFrom(btn.closest('.share-box'), btn);
  } catch (err) { alert(err.message); }
};
async function copyFrom(box, btn) {
  const input = box.querySelector('[data-copy]');
  input.select();
  try { await navigator.clipboard.writeText(input.value); } catch { document.execCommand('copy'); }
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = 'Copy link'; }, 1500);
}

async function loadShares() {
  const list = await api('/api/shares');
  $('#shareList').innerHTML = tableOrEmpty(list.map(s => `
    <tr><td class="mono">${esc(s.certificate_id)}</td><td>${esc(new Date(s.expires_at).toLocaleString())}</td>
    <td><div class="actions"><button class="btn btn-outline btn-sm" data-showqr="${esc(s.token)}" data-url="${esc(s.url)}" data-exp="${esc(s.expires_at)}" type="button">Show link</button>
    <button class="btn btn-danger btn-sm" data-unshare="${esc(s.token)}" type="button">Turn off</button></div>
    <div data-sbox="${esc(s.token)}"></div></td></tr>`), ['Certificate', 'Expires', ''], 'You have no active share links.');
}
$('#shareList').onclick = async e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  try {
    if (btn.dataset.unshare) {
      await api('/api/shares/' + encodeURIComponent(btn.dataset.unshare), { method: 'DELETE' });
      await loadShares();
    } else if (btn.dataset.showqr) {
      $(`[data-sbox="${btn.dataset.showqr}"]`).innerHTML = shareBox({ url: btn.dataset.url, expires_at: btn.dataset.exp });
    } else if (btn.dataset.copybtn !== undefined) copyFrom(btn.closest('.share-box'), btn);
  } catch (err) { alert(err.message); }
};

// =====================================================================
// PUBLIC SHARE PAGE
// =====================================================================
async function loadShared(tok) {
  const body = $('#shareBody');
  body.innerHTML = '<p class="hint">Checking the blockchain…</p>';
  try {
    const r = await api('/api/shared/' + encodeURIComponent(tok));
    body.innerHTML = renderResult(r, { shared: true }) + `<p class="hint" style="margin-top:12px">This link expires on ${esc(new Date(r.shared_until).toLocaleDateString())}.</p>`;
  } catch (err) { body.innerHTML = `<div class="result rc-notfound"><span class="badge b-notfound">UNAVAILABLE</span><p style="margin-top:10px">${esc(err.message)}</p></div>`; }
}

// =====================================================================
// BLOCKCHAIN EXPLORER (public)
// =====================================================================
function renderBlock(b) {
  const txs = b.txs.length ? b.txs.map(t => `
    <div class="tx"><div><span class="tag ${esc(t.type)}">${esc(t.type.replace('_', ' '))}</span></div>
    <div>${t.type === 'REGISTER_ISSUER' ? `University registered: <b>${esc(t.issuer_name)}</b>` :
      `Certificate ref <span class="mono" title="${esc(t.cert_ref)}">${esc(short(t.cert_ref))}</span><br>Fingerprint <span class="mono" title="${esc(t.metadata_hash)}">${esc(short(t.metadata_hash))}</span><br>By ${esc(t.issuer_name || 'unknown')}`}
    </div></div>`).join('') : '<p class="hint">Genesis block (no transactions).</p>';
  return `<div class="blk"><h4>Block #${esc(b.index)}</h4>
    <div class="meta">${esc(when(b.timestamp))}<br>hash <span class="mono" title="${esc(b.hash)}">${esc(short(b.hash))}</span> · previous <span class="mono" title="${esc(b.prev_hash)}">${esc(short(b.prev_hash))}</span></div>${txs}</div>`;
}

async function loadChain(reset) {
  try {
    if (reset) { oldestShown = null; $('#blockList').innerHTML = ''; }
    const q = oldestShown === null ? '' : `&before=${oldestShown}`;
    const d = await api(`/api/chain?limit=10${q}`);
    renderBanner(d.ok, d.ok ? `Ledger intact: ${d.height} blocks, ${d.certificates} certificates anchored.` : `Ledger FAILED its check: ${d.error}`);
    $('#chainStats').innerHTML = [[d.height, 'blocks'], [d.certificates, 'certificates anchored'], [d.revoked, 'revoked'], [d.issuers, 'authorized universities']]
      .map(([n, l]) => `<div class="stat"><b>${esc(n)}</b><span>${esc(l)}</span></div>`).join('');
    $('#issuerList').innerHTML = tableOrEmpty((d.issuers_list || []).map(i =>
      `<tr><td>${esc(i.name)}</td><td class="mono">${esc(i.address)}</td><td>#${esc(i.registered_block)}</td></tr>`), ['University', 'Address', 'Registered in block'], 'No universities registered yet.');
    $('#blockList').insertAdjacentHTML('beforeend', d.blocks.map(renderBlock).join(''));
    if (d.blocks.length) oldestShown = d.blocks[d.blocks.length - 1].index;
    show('#moreBlocks', oldestShown !== null && oldestShown > 0);
  } catch (err) { renderBanner(false, err.message); }
}
function renderBanner(ok, text) {
  $('#chainBanner').innerHTML = `<div class="chain-banner ${ok ? 'ok' : 'bad'}"><b>${ok ? '✓' : '✕'} ${esc(text)}</b></div>`;
}
$('#moreBlocks').onclick = () => loadChain(false);
$('#validateBtn').onclick = async () => {
  const btn = $('#validateBtn');
  btn.disabled = true;
  try {
    const v = await api('/api/chain/validate');
    renderBanner(v.ok, v.ok ? `Validated just now: all ${v.blocks} blocks, every link and every signature are correct.` : `Chain is BROKEN: ${v.error}`);
  } catch (err) { renderBanner(false, err.message); }
  btn.disabled = false;
};

start();
})();
