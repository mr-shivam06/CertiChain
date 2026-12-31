'use strict';
// Off-chain database: one JSON file, written atomically.
// Fine for a college project. A real deployment would use PostgreSQL.
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'db.json');
    this.mtime = 0;
    this.data = null;
    this.load();
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    let data = {};
    if (fs.existsSync(this.file)) data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    for (const k of ['users', 'certificates', 'shares', 'verifications', 'audit']) data[k] = data[k] || [];
    this.data = data;
    this.mtime = fs.existsSync(this.file) ? fs.statSync(this.file).mtimeMs : 0;
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    this.mtime = fs.statSync(this.file).mtimeMs;
  }

  // If someone edited the file by hand (for example the tamper demo), pick it up.
  refresh() {
    if (fs.existsSync(this.file) && fs.statSync(this.file).mtimeMs !== this.mtime) this.load();
  }
}

module.exports = { Store };
