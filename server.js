// CertiChain: start the server.   Usage: node server.js
const { createApp } = require('./lib/app');

const PORT = process.env.PORT || 3000;
const app = createApp();
app.listen(PORT).then(port => {
  console.log(`CertiChain running at http://localhost:${port}`);
  const s = app.ledger.stats();
  console.log(`Ledger: ${s.height} blocks, ${s.certificates} certificates anchored, integrity ${s.ok ? 'OK' : 'FAILED'}`);
});
