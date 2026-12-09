const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arclab-test-'));
const dbPath = path.join(tempDir, 'arclab.db');
fs.copyFileSync(path.join(root, 'db', 'arclab.db'), dbPath);
process.env.ARCLAB_DB = dbPath;

const app = require('../app');
const db = require('../db/database');

let server;
let base;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  db.db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('opens the database ARCLAB_DB names', () => {
  assert.equal(db.db.prepare('PRAGMA database_list').get().file, fs.realpathSync(dbPath));
});

test('refuses to create a missing ARCLAB_DB database', () => {
  const missing = path.join(tempDir, 'missing.db');
  const result = spawnSync(process.execPath, ['-e', "require('./db/database')"], {
    cwd: root,
    env: { ...process.env, ARCLAB_DB: missing },
    encoding: 'utf8'
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /missing\.db/);
  assert.equal(fs.existsSync(missing), false);
});

test('serves every page', async () => {
  const item = db.getAllItems()[0];
  const gun = db.getAllGuns()[0];
  for (const page of ['/', '/items/new', `/items/${item.id}`, `/items/${item.id}/edit`, '/stash', `/guns/${gun.id}`]) {
    const response = await fetch(base + page);
    assert.equal(response.status, 200, page);
  }
});

test('saves the stash the planner posts as JSON', async () => {
  const [first, second] = db.getAllItems();
  const response = await fetch(`${base}/stash/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ itemId: first.id, stacks: 2 }, { itemId: second.id, stacks: 0 }] })
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  assert.deepEqual(db.getStash().map(s => [s.item_id, s.quantity]), [[first.id, 2]]);
});

test('saves the stash the planner form posts', async () => {
  const [, second] = db.getAllItems();
  const response = await fetch(`${base}/stash`, {
    method: 'POST',
    body: new URLSearchParams({ item_ids: String(second.id), quantities: '3' })
  });
  assert.equal(response.status, 200);
  assert.deepEqual(db.getStash().map(s => [s.item_id, s.quantity]), [[second.id, 3]]);
});

test('creates, updates, and deletes an item with its recipe', async () => {
  const material = db.getCraftingMaterials()[0];
  const created = await fetch(`${base}/items`, {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({
      name: 'Test Widget', stack_size: '5', category: '5', material_ids: String(material.id), quantities: '4'
    })
  });
  assert.equal(created.status, 302);
  const id = Number(created.headers.get('location').split('/').pop());
  assert.deepEqual(db.getRecipeByItemId(id).map(r => [r.material_id, r.quantity]), [[material.id, 4]]);

  const updated = await fetch(`${base}/items/${id}`, {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({
      name: 'Test Widget', stack_size: '10', category: '5', material_ids: String(material.id), quantities: '6'
    })
  });
  assert.equal(updated.status, 302);
  assert.equal(db.getItemById(id).stack_size, 10);
  assert.deepEqual(db.getRecipeByItemId(id).map(r => [r.material_id, r.quantity]), [[material.id, 6]]);

  const deleted = await fetch(`${base}/items/${id}/delete`, { method: 'POST', redirect: 'manual' });
  assert.equal(deleted.status, 302);
  assert.equal(db.getItemById(id), undefined);
  assert.equal((await fetch(base + deleted.headers.get('location'))).status, 200);
});
