import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const read = name => JSON.parse(readFileSync(new URL('../fixtures/' + name + '.json', import.meta.url), 'utf8'));
const books = read('books');
const copies = read('copies');
const questions = read('questions');
const ids = new Set(books.map(b => b.id));
assert.equal(books.length, 6);
assert.equal(ids.size, books.length);
assert.equal(books[0].id, 'b01');
assert.equal(books[0].title, 'The Last Copy');
assert.ok(books.every(b => b.author && b.title && b.summary));
assert.equal(copies.length, 7);
assert.equal(new Set(copies.map(c => c.id)).size, copies.length);
assert.ok(copies.every(c => ids.has(c.bookId)));
assert.equal(copies.find(c => c.id === 'c01')?.bookId, 'b01');
assert.ok(questions.every(q => q.question && q.expectedBookIds.every(id => ids.has(id))));
assert.ok(questions.some(q => q.expectedBookIds.length === 0));
console.log('PASS  ' + books.length + ' titles, ' + copies.length + ' copies, ' + questions.length + ' questions');
if (!process.argv.includes('--fixtures-only')) {
  let missing = 0;
  if (Number(process.versions.node.split('.')[0]) < 24) {
    console.error('CHECK  Use Node.js 24 for this project.');
    missing++;
  } else console.log('OK    Node ' + process.version);
  for (const [name, args, label] of [
    ['git', ['--version'], 'Git'],
    ['npm', ['--version'], 'npm'],
    ['docker', ['compose', 'version'], 'Docker Compose plugin'],
    ['docker', ['version', '--format', '{{.Server.Version}}'], 'Docker daemon'],
  ]) {
    try {
      const onWindows = process.platform === 'win32' && name === 'npm';
      const version = execFileSync(onWindows ? 'cmd.exe' : name, onWindows ? ['/d', '/c', 'npm --version'] : args, {
        stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 10000,
      }).trim();
      console.log('OK    ' + label + ' ' + version);
    } catch {
      missing++;
      const command = label === 'Docker daemon' ? 'docker info' : [name, ...args].join(' ');
      console.error('CHECK ' + label + ' unavailable. Try ' + command + ' in this terminal.');
    }
  }
  if (missing) {
    console.error('Fix unavailable prerequisites before integration tests. You can still plan phase 01.');
    process.exitCode = 1;
  } else console.log('Local tools found. Start phase 01 in Codex.');
}
