# Questions a panel is likely to ask

**Why blockchain? A digital signature would also prove integrity.**
A signature proves who signed. The chain adds one shared, ordered, append-only record that no single party can quietly edit:
the university cannot backdate an issue or hide a revocation, and anyone can re-check the history. Be honest that with one
authority node this benefit is limited. It becomes real with several independent nodes.

**Is it a real blockchain?**
It has the real parts: hash-linked blocks, Merkle roots, signed transactions, rules checked by every validator, and a full
replay check. It is permissioned (proof of authority), not a public network like Ethereum.

**Why is the data not on the chain?**
Chain data cannot be deleted. India's DPDP Act 2023 gives a right to erasure. So only a salted fingerprint is on the chain.

**What stops the university from issuing a fake certificate?**
Nothing stops a malicious university from issuing a false one: it is the trusted source. What the system guarantees is that
the certificate really came from that university, and that it cannot be changed or hidden afterwards.

**What if the database is edited?**
The fingerprint no longer matches the chain, and the result is INVALID. Try `node scripts/tamper.js db`.

**What if the chain file is edited?**
Replay fails at the changed block. Try `node scripts/tamper.js chain`.

**What if someone deletes both the database and the chain?**
Then the data is gone. This is why production needs several nodes and backups.

**Can someone copy a certificate and claim it?**
A valid certificate proves the data is genuine, not that the holder is that person. The employer can enter the candidate's
name and roll number to compare, and should ask for photo ID.

**What is one weakness you know about?**
See "Limits" in the README.
