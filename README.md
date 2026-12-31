# CertiChain: Blockchain-Based Degree Verification System

B.Tech CSE final-year project, University of Lucknow (session 2026-2027).
Universities issue degree certificates, employers verify them, students hold and share them.
Every certificate is anchored on a blockchain, so any change to the data is caught.

## Run it

1. Install Node.js 18 or newer.
2. Open a terminal in this folder and run `node server.js`
3. Open http://localhost:3000

There is nothing to install with npm. The backend uses only what comes with Node.js.
On the first run it creates a `data/` folder (database, blockchain file, keys) and three demo accounts.

| Role | Email | Password |
|---|---|---|
| University | university@demo.edu | demo123456 |
| Employer | employer@demo.com | demo123456 |
| Student | student@demo.edu | demo123456 |

The student account (roll number DEMO001) already owns one certificate.
The console prints the IDs of the three sample certificates on the first run (two valid, one revoked).
To register a new university, use the code `CERTICHAIN-UNI-2026` (change it with the `UNI_CODE` environment variable).

Other commands:

- `npm test` runs 20 automated backend tests.
- `node scripts/seed.js` (server running) adds 25 sample certificates and revokes two.
- `node scripts/tamper.js db` / `chain` / `restore` simulates an attacker, for the demo (see below).

## How it works

```
Browser (HTML, CSS, JS)  <--->  Node.js server  <--->  Database (data/db.json)   personal data
                                      |
                                      +----------->  Blockchain (data/chain.json)   fingerprints only
```

**Issue.** The server builds the certificate data plus a random salt, and computes a SHA-256 fingerprint.
The university signs an ISSUE transaction with its own Ed25519 key. The server seals it into a new block.
Only then is the record saved in the database.

**Verify.** The server re-checks the whole chain (hash links, signatures, issuer permissions), recomputes the
fingerprint from the database record, and compares it with the one on the chain. Four checks run on every verification:

1. The ledger is intact.
2. The issuer is an authorized university.
3. The data matches the fingerprint on the chain.
4. The status on the chain is active (not revoked).

Results: **VALID**, **REVOKED**, **INVALID** (data changed, record missing, or ledger broken) and **NOT FOUND**.

**Revoke.** A revocation is a new REVOKE transaction in a new block. Nothing is ever deleted from the chain.
Only the university that issued a certificate can revoke it.

**Correct a mistake.** "Correct" revokes the old certificate and issues the new one in the same block.

### The blockchain (lib/blockchain.js)

A permissioned chain written in plain Node.js:

- Blocks are linked by hash, with a Merkle root of their transactions, and sealed with the authority's signature.
- A university must be registered on the chain by the authority (this happens at registration) before it can issue.
- ISSUE and REVOKE transactions are signed by the university. The ledger rejects anything else.
- Anyone can run "Validate whole chain" in the Blockchain Explorer. One changed byte breaks the chain and names the block.
- Only salted fingerprints and hashed references are stored. No names, roll numbers or certificate IDs.

`contracts/CertiChain.sol` is the same design as a Solidity smart contract. It compiles, but it is **not deployed or wired to
the server**. It shows the path to a public testnet such as Polygon Amoy.

## Features

- Three roles with server-side permission checks: university, employer, student
- Single and bulk (CSV) issuing, revoke, correct and reissue
- PDF certificate with a QR code, and PDF verification report
- Student share links that expire and can be switched off, with QR codes
- Candidate check: an employer can enter a name or roll number and see whether it matches
- Verification history for students, employers and universities, plus an audit log
- Public blockchain explorer
- Duplicate rule: one active certificate per student per degree, per university

## Demo script for the panel

1. Log in as the university. Issue a certificate, download its PDF.
2. Log in as an employer. Verify the ID: **VALID**, with four checks and a block number.
3. As the university, revoke it. Verify again: **REVOKED**.
4. Tamper with the database: `node scripts/tamper.js db`, then verify that certificate: **INVALID**.
   Put it back with `node scripts/tamper.js restore`.
5. Tamper with the chain: `node scripts/tamper.js chain`, open the Blockchain Explorer and press "Validate whole chain".
   It reports the broken block. Restore again.
6. As the student, create a share link and open it in a private window (no login needed).

## What changed from the poster and blueprint

| Weak point in the poster | What this project does |
|---|---|
| "Only authorized issuers can write to the blockchain" had no mechanism | Universities are registered on the chain, and every transaction is signed and checked |
| "Duplicate certificates: No" was overclaimed | Duplicate rule enforced by the server (one active degree per student per university) |
| "High availability" contradicted the diagram | Not claimed. A single server is a single point of failure, see Limits |
| Hash proves data, not identity | Employers can compare name and roll number, and students control share links |
| Personal data on a chain cannot be erased (DPDP Act 2023) | Only salted fingerprints on the chain |
| Revocation flow unclear | REVOKE is a signed transaction, only by the issuer, and the old record stays |
| No plan for wrong data | Revoke and reissue in one block |
| Employers could look up any student | Needs the certificate ID, rate limited, and logged in the student's history |

## Limits (be ready to say these)

- **One server holds the chain.** It is a permissioned chain with a single authority node. It gives tamper evidence, not
  decentralization. A production system would run several independent nodes, or use a public chain.
- **The server holds the university signing keys** (`data/keys/`). Whoever controls the server controls issuing. Production
  needs a hardware key store, and keys should be kept per university, outside the app server.
- **No email verification.** A student account is linked to a roll number, and one account per roll number is allowed.
  Optionally, a certificate can be locked to a student email. Production would verify college emails.
- **JSON file database.** Good for a demo with thousands of records, not for production. Swap in PostgreSQL.
- **No HTTPS in the app.** Run it behind a reverse proxy (Nginx, Caddy) for HTTPS, and set `PUBLIC_URL`.
- **PDF text is Latin characters only** (names in Hindi script show as `?` in the PDF). The website itself handles any script.
- **Erasure.** The salted fingerprint cannot be linked back to a person once the database record is deleted, but a delete
  button is not built.

## Settings (environment variables, all optional)

`PORT` (3000) · `UNI_CODE` (university registration code) · `PUBLIC_URL` (used in QR codes, for example https://certichain.example.edu) ·
`JWT_SECRET` · `TRUST_PROXY=1` (if behind a reverse proxy)

## Project layout

```
server.js            start the server
lib/app.js           API, rules, verification, static files
lib/blockchain.js    the ledger
lib/pdf.js           certificate and report PDFs
lib/auth.js, store.js, util.js
public/              website (index.html, styles.css, app.js, story.js, vendor/qrcode.js)
contracts/           Solidity version of the contract
scripts/             seed.js, tamper.js
test/api.test.js     automated tests
```

`public/vendor/qrcode.js` is the MIT-licensed qrcode-generator library by Kazuhiko Arase.
