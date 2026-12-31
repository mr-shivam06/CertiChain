'use strict';
// Passwords: scrypt. Login tokens: HS256 (JWT format), built on Node's crypto only.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}

function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(pw, salt, 64);
  const want = Buffer.from(hash, 'hex');
  return want.length === test.length && crypto.timingSafeEqual(want, test);
}

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const mac = (data, secret) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

function signToken(payload, secret, ttlSeconds) {
  const body = { ...payload, jti: crypto.randomBytes(8).toString('hex'), exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const data = head + '.' + b64(body);
  return data + '.' + mac(data, secret);
}

function verifyToken(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const good = Buffer.from(mac(parts[0] + '.' + parts[1], secret));
  const got = Buffer.from(parts[2]);
  if (good.length !== got.length || !crypto.timingSafeEqual(good, got)) return null;
  try {
    const body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!body.exp || body.exp < Date.now() / 1000) return null;
    return body;
  } catch { return null; }
}

function loadSecret(dir) {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(dir, 'jwt-secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

module.exports = { hashPassword, checkPassword, signToken, verifyToken, loadSecret };
