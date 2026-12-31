// Demo helper: simulates an attacker editing the stored files, so you can show
// the panel that CertiChain catches it. The server can keep running.
//
//   node scripts/tamper.js db [CERT-ID]   change a student name in the database  -> verify shows INVALID
//   node scripts/tamper.js chain          change a block in the chain file       -> the explorer shows a broken chain
//   node scripts/tamper.js restore        put both files back as they were
const fs = require('fs');
const path = require('path');

const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const dbFile = path.join(dir, 'db.json');
const chainFile = path.join(dir, 'chain.json');
const [mode, id] = process.argv.slice(2);

function backup(file) {
  const bak = file + '.bak';
  if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
}

if (mode === 'db') {
  backup(dbFile);
  const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  const cert = id ? db.certificates.find(c => c.certificate_id === id) : db.certificates.find(c => c.status === 'valid');
  if (!cert) { console.error('No matching certificate found.'); process.exit(1); }
  console.log(`Changing the name on ${cert.certificate_id} from "${cert.student_name}" to "Forged Name".`);
  cert.student_name = 'Forged Name';
  fs.writeFileSync(dbFile, JSON.stringify(db, null, 2));
  console.log('Now verify that certificate: the result will be INVALID.');
} else if (mode === 'chain') {
  backup(chainFile);
  const chain = JSON.parse(fs.readFileSync(chainFile, 'utf8'));
  const block = [...chain.blocks].reverse().find(b => b.txs.length);
  block.txs[0].metadata_hash = 'f'.repeat(64);
  fs.writeFileSync(chainFile, JSON.stringify(chain, null, 2));
  console.log(`Changed a transaction inside block #${block.index}. Open the Chain Explorer and press "Validate chain".`);
} else if (mode === 'restore') {
  for (const f of [dbFile, chainFile]) {
    if (fs.existsSync(f + '.bak')) { fs.copyFileSync(f + '.bak', f); fs.unlinkSync(f + '.bak'); console.log('Restored ' + path.basename(f)); }
  }
} else {
  console.log('Usage: node scripts/tamper.js db [CERT-ID] | chain | restore');
}
