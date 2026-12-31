'use strict';
const crypto = require('crypto');

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

// Certificate IDs look like CC-1A2B-3C4D-5E6F-7A8B (64 random bits).
function newCertId() {
  const h = crypto.randomBytes(8).toString('hex').toUpperCase();
  return 'CC-' + h.match(/.{4}/g).join('-');
}

// Accepts "cc1a2b3c4d5e6f7a8b", "CC-1A2B-3C4D-5E6F-7A8B", with spaces, etc.
function normalizeId(input) {
  const s = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^CC[0-9A-F]{16}$/.test(s)) return null;
  return 'CC-' + s.slice(2).match(/.{4}/g).join('-');
}

// Trim, remove control characters, cap the length. Always returns a string.
function clean(v, max = 200) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const sameText = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

module.exports = { sha256, newCertId, normalizeId, clean, sameText };
