'use strict';
// CertiChain ledger: a small permissioned blockchain written in plain Node.js.
//
//  - Blocks are linked by hash (each block stores the hash of the one before it).
//  - Every transaction is signed. Universities sign with their own Ed25519 key.
//  - Only universities registered on the chain by the authority can issue or revoke.
//  - A university can only revoke certificates that it issued itself.
//  - Nothing is ever deleted. A revocation is a new transaction.
//  - Only fingerprints go on the chain: no names, no roll numbers.
//
// Anyone can re-check the whole chain with replay(). If a single byte of any block
// is changed, the replay fails and says which block is broken.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sha256 } = require('./util');

const ZERO = '0'.repeat(64);
const HEX64 = /^[0-9a-f]{64}$/;

const addressOf = pub => '0x' + sha256(pub.export({ type: 'spki', format: 'der' })).slice(0, 40);
const pubToB64 = pub => pub.export({ type: 'spki', format: 'der' }).toString('base64');
const pubFromB64 = b64 => crypto.createPublicKey({ key: Buffer.from(b64, 'base64'), type: 'spki', format: 'der' });
const certRef = certificateId => sha256('certichain:' + certificateId);

// ---------- transactions ----------
function canonicalTx(tx) {
  return JSON.stringify([
    tx.type, tx.sender, tx.issuer ?? null, tx.issuer_name ?? null, tx.issuer_pubkey ?? null,
    tx.cert_ref ?? null, tx.metadata_hash ?? null, tx.replaces_ref ?? null, tx.timestamp,
  ]);
}
const txHashOf = tx => sha256(canonicalTx(tx) + '|' + tx.signature);

// types: REGISTER_ISSUER (signed by the authority), ISSUE and REVOKE (signed by the university)
function buildTx(type, fields, signerKey) {
  const tx = {
    type,
    sender: addressOf(crypto.createPublicKey(signerKey)),
    issuer: fields.issuer ?? null,
    issuer_name: fields.issuer_name ?? null,
    issuer_pubkey: fields.issuer_pubkey ?? null,
    cert_ref: fields.cert_ref ?? null,
    metadata_hash: fields.metadata_hash ?? null,
    replaces_ref: fields.replaces_ref ?? null,
    timestamp: new Date().toISOString(),
  };
  tx.signature = crypto.sign(null, Buffer.from(canonicalTx(tx)), signerKey).toString('base64');
  tx.tx_hash = txHashOf(tx);
  return tx;
}

// ---------- blocks ----------
function merkleRoot(hashes) {
  if (hashes.length === 0) return sha256('');
  let level = hashes.slice();
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(sha256(level[i] + (level[i + 1] || level[i])));
    level = next;
  }
  return level[0];
}
const blockHashOf = b => sha256(JSON.stringify([b.index, b.timestamp, b.prev_hash, b.merkle_root, b.sealer, b.extra ?? null]));

// ---------- state, rebuilt by replaying the chain ----------
const emptyState = () => ({ authorityAddress: null, authorityPub: null, issuers: new Map(), certs: new Map() });

function cloneState(s) {
  const certs = new Map();
  for (const [k, v] of s.certs) certs.set(k, { ...v });
  return { authorityAddress: s.authorityAddress, authorityPub: s.authorityPub, issuers: new Map(s.issuers), certs };
}

function applyTx(state, tx, blockIndex) {
  const fail = msg => { throw new Error(`Block ${blockIndex}: ${msg}`); };
  if (tx.tx_hash !== txHashOf(tx)) fail('a transaction does not match its own hash');
  const sig = Buffer.from(tx.signature || '', 'base64');
  const signedBy = pub => crypto.verify(null, Buffer.from(canonicalTx(tx)), pub, sig);

  if (tx.type === 'REGISTER_ISSUER') {
    if (tx.sender !== state.authorityAddress || !signedBy(state.authorityPub)) fail('issuer registration is not signed by the authority');
    let pub;
    try { pub = pubFromB64(tx.issuer_pubkey); } catch { fail('issuer public key is invalid'); }
    if (addressOf(pub) !== tx.issuer) fail('issuer address does not match its public key');
    if (state.issuers.has(tx.issuer)) fail('issuer is registered twice');
    state.issuers.set(tx.issuer, { address: tx.issuer, name: tx.issuer_name, pub, pubkey: tx.issuer_pubkey, registered_block: blockIndex });
    return;
  }

  const issuer = state.issuers.get(tx.sender);
  if (!issuer) fail('transaction sender is not an authorized university');
  if (tx.issuer !== tx.sender || !signedBy(issuer.pub)) fail('transaction signature is not valid');
  if (!HEX64.test(tx.cert_ref || '') || !HEX64.test(tx.metadata_hash || '')) fail('transaction has a malformed fingerprint');

  if (tx.type === 'ISSUE') {
    if (state.certs.has(tx.cert_ref)) fail('a certificate with this reference already exists');
    if (tx.replaces_ref) {
      const old = state.certs.get(tx.replaces_ref);
      if (!old || old.status !== 'revoked' || old.issuer !== tx.sender) fail('a replacement must follow a revocation by the same university');
    }
    state.certs.set(tx.cert_ref, {
      ref: tx.cert_ref, hash: tx.metadata_hash, issuer: tx.sender, status: 'issued',
      issued_block: blockIndex, issued_tx: tx.tx_hash, issued_at: tx.timestamp,
      revoked_block: null, revoked_tx: null, revoked_at: null, replaces_ref: tx.replaces_ref || null,
    });
  } else if (tx.type === 'REVOKE') {
    const c = state.certs.get(tx.cert_ref);
    if (!c) fail('cannot revoke a certificate that was never issued');
    if (c.issuer !== tx.sender) fail('only the issuing university can revoke a certificate');
    if (c.status === 'revoked') fail('certificate is already revoked');
    if (c.hash !== tx.metadata_hash) fail('revocation fingerprint does not match the issued certificate');
    c.status = 'revoked'; c.revoked_block = blockIndex; c.revoked_tx = tx.tx_hash; c.revoked_at = tx.timestamp;
  } else {
    fail('unknown transaction type');
  }
}

// Checks one block against the one before it and applies its transactions to `state`.
function applyBlock(state, block, prev, index) {
  const fail = msg => { throw new Error(`Block ${index}: ${msg}`); };
  if (block.index !== index) fail('wrong block number');
  if (block.prev_hash !== (prev ? prev.hash : ZERO)) fail('link to the previous block is broken');
  if (block.merkle_root !== merkleRoot((block.txs || []).map(t => t.tx_hash))) fail('transactions do not match the block summary');
  if (block.hash !== blockHashOf(block)) fail('block contents do not match its hash');
  if (index === 0) {
    state.authorityPub = pubFromB64(block.extra);
    state.authorityAddress = addressOf(state.authorityPub);
    if (block.txs.length) fail('the first block must be empty');
  }
  if (block.sealer !== state.authorityAddress) fail('block was sealed by an unknown party');
  if (!crypto.verify(null, Buffer.from(block.hash), state.authorityPub, Buffer.from(block.seal_sig || '', 'base64'))) {
    fail('block seal signature is not valid');
  }
  for (const tx of block.txs) applyTx(state, tx, index);
}

function replay(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) throw new Error('The ledger is empty');
  const state = emptyState();
  blocks.forEach((b, i) => applyBlock(state, b, i ? blocks[i - 1] : null, i));
  return state;
}

// ---------- the ledger (chain file + in-memory state) ----------
class Ledger {
  constructor(file, authorityKey) {
    this.file = file;
    this.key = authorityKey;
    this.pub = crypto.createPublicKey(authorityKey);
    this.address = addressOf(this.pub);
    this.blocks = [];
    this.state = emptyState();
    this.ok = true;
    this.error = null;
    this.mtime = 0;
    this.loadFromDisk();
  }

  seal(block) {
    block.hash = blockHashOf(block);
    block.seal_sig = crypto.sign(null, Buffer.from(block.hash), this.key).toString('base64');
    return block;
  }

  genesis() {
    return this.seal({
      index: 0, timestamp: new Date().toISOString(), prev_hash: ZERO, merkle_root: merkleRoot([]),
      sealer: this.address, extra: pubToB64(this.pub), txs: [],
    });
  }

  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ blocks: this.blocks }, null, 2));
    fs.renameSync(tmp, this.file);
    this.mtime = fs.statSync(this.file).mtimeMs;
  }

  loadFromDisk() {
    if (!fs.existsSync(this.file)) {
      this.blocks = [this.genesis()];
      this.persist();
    } else {
      try { this.blocks = JSON.parse(fs.readFileSync(this.file, 'utf8')).blocks; }
      catch { this.blocks = []; }
      this.mtime = fs.statSync(this.file).mtimeMs;
    }
    this.validate();
  }

  // Full re-check of every block. Sets ok / error.
  validate() {
    try {
      const state = replay(this.blocks);
      if (state.authorityAddress !== this.address) throw new Error('The ledger was created by a different authority key');
      this.state = state; this.ok = true; this.error = null;
    } catch (e) {
      this.state = emptyState(); this.ok = false; this.error = e.message;
    }
    return { ok: this.ok, error: this.error, blocks: this.blocks.length };
  }

  // Pick up edits made to the chain file while the server is running.
  refresh() {
    if (!fs.existsSync(this.file)) { this.loadFromDisk(); return; }
    if (fs.statSync(this.file).mtimeMs !== this.mtime) this.loadFromDisk();
  }

  // Adds one block holding the given signed transactions. All or nothing.
  append(txs) {
    this.refresh();
    if (!this.ok) throw Object.assign(new Error('The ledger failed its integrity check, so no new blocks can be added: ' + this.error), { status: 503 });
    const last = this.blocks[this.blocks.length - 1];
    const block = this.seal({
      index: this.blocks.length, timestamp: new Date().toISOString(), prev_hash: last.hash,
      merkle_root: merkleRoot(txs.map(t => t.tx_hash)), sealer: this.address, extra: null, txs,
    });
    const next = cloneState(this.state);
    try { applyBlock(next, block, last, block.index); }
    catch (e) { throw Object.assign(new Error('The ledger rejected this transaction: ' + e.message), { status: 409 }); }
    this.blocks.push(block);
    this.state = next;
    this.persist();
    return block;
  }

  getCert(certificateId) {
    const c = this.state.certs.get(certRef(certificateId));
    if (!c) return null;
    const block = this.blocks[c.issued_block];
    return { ...c, issuer_name: (this.state.issuers.get(c.issuer) || {}).name || null, block_hash: block ? block.hash : null };
  }

  stats() {
    let revoked = 0;
    for (const c of this.state.certs.values()) if (c.status === 'revoked') revoked++;
    return {
      ok: this.ok, error: this.error, height: this.blocks.length,
      certificates: this.state.certs.size, revoked, issuers: this.state.issuers.size,
      head_hash: this.blocks.length ? this.blocks[this.blocks.length - 1].hash : null,
    };
  }
}

module.exports = { Ledger, buildTx, certRef, addressOf, pubToB64, replay, ZERO };
