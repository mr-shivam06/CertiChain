// Adds 25 sample certificates to a running server (for demos and testing).
// Usage: start the server, then run:  node scripts/seed.js
const BASE = process.env.BASE || 'http://localhost:3000';
const EMAIL = process.env.UNI_EMAIL || 'university@demo.edu';
const PASSWORD = process.env.UNI_PASSWORD || 'demo123456';

const names = ['Aarav Singh', 'Diya Sharma', 'Vihaan Gupta', 'Ishita Verma', 'Kabir Mishra', 'Saanvi Yadav', 'Arjun Pandey',
  'Meera Tiwari', 'Reyansh Dubey', 'Anika Srivastava', 'Advait Shukla', 'Navya Agarwal', 'Krish Rastogi', 'Tara Saxena',
  'Yash Chauhan', 'Riya Bajpai', 'Dev Awasthi', 'Pooja Katiyar', 'Harsh Trivedi', 'Neha Bhardwaj', 'Rahul Maurya',
  'Sneha Pal', 'Manav Kushwaha', 'Kavya Rawat', 'Ayaan Khan'];
const branches = ['Computer Science & Engineering', 'Information Technology', 'Electronics & Communication', 'Mechanical Engineering'];

async function api(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${url}: ${data.error}`);
  return data;
}

(async () => {
  const { token } = await api('POST', '/api/login', { email: EMAIL, password: PASSWORD });
  const rows = names.map((n, i) => ({
    roll_no: `SAMPLE${String(i + 1).padStart(3, '0')}`, student_name: n, degree: 'B.Tech',
    branch: branches[i % branches.length], year: String(2026 + (i % 2)),
  }));
  const done = await api('POST', '/api/certificates/bulk', { rows }, token);
  console.log(`Issued ${done.count} certificates in block #${done.block}.`);
  for (const c of done.certificates.slice(0, 2)) {
    await api('POST', `/api/certificates/${c.certificate_id}/revoke`, { reason: 'Sample revocation' }, token);
    console.log(`Revoked ${c.certificate_id} (${c.student_name})`);
  }
  console.log('Done. Log in as the university to see them.');
})().catch(e => { console.error(e.message); process.exit(1); });
