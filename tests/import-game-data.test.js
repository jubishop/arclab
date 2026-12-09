const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { after, before, test } = require('node:test');

const {
  applyGameData, buildGameData, decodeEntities, parseIngredients, parseStations
} = require('../scripts/import-game-data');

// A database shaped like one from before this import existed: no new columns
// or tables, and the legacy categories table items.category_id references.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arclab-import-'));
const dbPath = path.join(tempDir, 'arclab.db');
const legacy = new DatabaseSync(dbPath);
legacy.exec(`
  CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
  CREATE TABLE items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, stack_size INTEGER NOT NULL,
    category_id INTEGER NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, image_path TEXT,
    rarity_id INTEGER, FOREIGN KEY (category_id) REFERENCES categories(id));
  CREATE TABLE guns (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, rarity_id INTEGER,
    image_path TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE gun_levels (id INTEGER PRIMARY KEY AUTOINCREMENT, gun_id INTEGER NOT NULL, level INTEGER NOT NULL,
    FOREIGN KEY (gun_id) REFERENCES guns(id) ON DELETE CASCADE, UNIQUE(gun_id, level));
  CREATE TABLE gun_level_recipes (id INTEGER PRIMARY KEY AUTOINCREMENT, gun_level_id INTEGER NOT NULL,
    material_item_id INTEGER NOT NULL, quantity INTEGER NOT NULL);
  CREATE TABLE recipes (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, material_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL, UNIQUE(item_id, material_id));
  CREATE TABLE stash_items (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, quantity INTEGER NOT NULL);
  INSERT INTO categories (id, name) VALUES (1, 'crafting material'), (5, 'quick use'), (8, 'ammunition'),
    (11, 'Modification'), (14, 'Recyclable');
  INSERT INTO items (id, name, stack_size, category_id, rarity_id) VALUES
    (1, 'Metal Parts', 50, 1, 1), (2, 'Chemicals', 50, 1, 1), (3, 'Light Ammo', 100, 8, 1),
    (4, 'Light Stick', 5, 5, 1), (5, 'Tick Pod', 5, 14, 2), (6, 'Trigger ''Nade', 3, 5, 3);
  INSERT INTO recipes (item_id, material_id, quantity) VALUES (3, 1, 2), (4, 2, 3);
  INSERT INTO stash_items (item_id, quantity) VALUES (4, 2), (3, 1);
  INSERT INTO guns (id, name, rarity_id) VALUES (1, 'Ferro', 2);
  INSERT INTO gun_levels (id, gun_id, level) VALUES (1, 1, 1);
  INSERT INTO gun_level_recipes (gun_level_id, material_item_id, quantity) VALUES (1, 1, 9);
`);
legacy.close();
process.env.ARCLAB_DB = dbPath;
const db = require('../db/database');

const item = (name, type, rarity, stacksize, sellprice, extra = {}) =>
  ({ page: name, name, type, rarity, stacksize: String(stacksize), sellprice: String(sellprice), image: `File:${name}.png`, ...extra });

const sources = {
  wikiItems: [
    item('Metal Parts', 'Basic Material', 'Common', 50, 10),
    item('Chemicals', 'Basic Material', 'Common', 50, 10),
    item('Light Ammo', 'Ammunition', 'Common', 100, 4),
    item('Tick Pod', 'Recyclable', 'Uncommon', 5, 640),
    item('Trigger &#39;Nade', 'Quick Use', 'Rare', 3, 1000),
    item('Green Light Stick', 'Quick Use', 'Common', 5, 150),
    item('Hand Drill', 'Topside Material', 'Rare', 3, 1500),
    item('Ferro Blueprint', 'Blueprint', '', 1, 5000, { image: 'File:Blueprint.png' }),
    item('Possibly Toxic Plant', 'Quest Item', '', '', 0)
  ],
  crafting: [
    { page: 'Light Ammo', resultItem: 'Light Ammo', resultQty: '25', ingredients: 'Metal Parts:3,Chemicals:2',
      requireBlueprint: '', requireStation: 'Workbench 1', requireSkill: '' },
    { page: 'Green Light Stick', resultItem: 'Green Light Stick', resultQty: '1', ingredients: 'Chemicals:3',
      requireBlueprint: 'Green Light Stick Blueprint', requireStation: 'Utility Station 2', requireSkill: '' },
    { page: 'Green Light Stick', resultItem: 'Green Light Stick', resultQty: '1', ingredients: 'Chemicals:3',
      requireBlueprint: '', requireStation: 'Inventory', requireSkill: 'In-Round Crafting' },
    { page: 'Ferro Blueprint', resultItem: 'Ferro Blueprint', resultQty: '1', ingredients: 'Research Points:3000,Tick Pod:2',
      requireBlueprint: '', requireStation: 'Research Station 1', requireSkill: '' },
    { page: 'Hand Drill', resultItem: 'Hand Drill', resultQty: '1', ingredients: 'Mystery Alloy:1',
      requireBlueprint: '', requireStation: 'Refiner 2', requireSkill: '' },
    { page: 'Ferro', resultItem: 'Ferro I', resultQty: '1', ingredients: 'Metal Parts:5',
      requireBlueprint: '', requireStation: 'Workbench, Gunsmith I', requireSkill: '' },
    { page: 'Ferro', resultItem: 'Ferro II', resultQty: '1', ingredients: 'Ferro I:1:Ferro,Metal Parts:7',
      requireBlueprint: '', requireStation: 'Gunsmith 1', requireSkill: '' }
  ],
  recycling: [
    { recipeType: 'recycling', inputItem: 'Tick Pod', outputItem: 'Metal Parts', outputQty: '2' },
    { recipeType: 'salvaging', inputItem: 'Tick Pod', outputItem: 'Chemicals', outputQty: '1' },
    { recipeType: 'recycling', inputItem: 'Ferro II', outputItem: 'Metal Parts', outputQty: '4' },
    { recipeType: 'recycling', inputItem: 'Hand Drill', outputItem: 'Gun Parts', outputQty: '2' }
  ],
  workshopUpgrades: [{ station: 'Gunsmith', stationLevel: '2', itemName: 'Tick Pod', qty: '4' }],
  questItems: [
    { page: 'After Rain Comes', context: 'require', itemName: 'Chemicals', qty: '5' },
    { page: 'A New Type Of Plant', context: 'require', itemName: 'Possibly Toxic Plant', qty: '1' }
  ],
  weaponPages: [
    { title: 'Ferro', content: '{{Infobox weapon\n| image = Ferro IV.png\n| rarity = Common\n| sellprice = 475<br>1,000\n}}\nText' },
    { title: 'Bantam', content: '{{Infobox weapon\n| rarity = Uncommon\n| sellprice = 3,800\n}}' }
  ],
  trackerItems: [
    { id: 'tick_pod', name: { en: 'Tick Pod' }, stackSize: 3, value: 640 },
    { id: 'light_ammo', name: { en: 'Light Ammo' }, stackSize: 100, value: 4, craftBench: ['in_raid', 'workbench'] },
    { id: 'hand_drill', name: { en: 'Hand Drill' }, stackSize: 3, value: 1800, rarity: 'Rare' }
  ]
};

let data;
let summary;

before(() => {
  db.init();
  data = buildGameData(sources);
  summary = applyGameData(db.db, data);
});

after(() => {
  db.db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const row = name => db.db.prepare('SELECT * FROM items WHERE name = ?').get(name);
const recipe = name => db.db.prepare(`
  SELECT m.name, r.quantity FROM recipes r JOIN items m ON m.id = r.material_id
  WHERE r.item_id = (SELECT id FROM items WHERE name = ?) ORDER BY m.name
`).all(name).map(r => `${r.quantity} ${r.name}`);

test('parses wiki station, ingredient, and entity formats', () => {
  assert.deepEqual(parseStations('Workbench, Gunsmith I'), [{ name: 'Workbench', level: null }, { name: 'Gunsmith', level: 1 }]);
  assert.deepEqual(parseIngredients('Ferro I:1:Ferro,Metal Parts:7').map(i => [i.name, i.quantity]), [['Ferro I', 1], ['Metal Parts', 7]]);
  assert.equal(decodeEntities('Trigger &#39;Nade &amp; Co'), "Trigger 'Nade & Co");
});

test('init adds the new columns and enum rows to an older database', () => {
  const columns = db.db.prepare('PRAGMA table_info(items)').all().map(c => c.name);
  for (const column of ['sell_value', 'output_quantity', 'craft_station', 'craft_station_level', 'craftable_in_raid', 'blueprint_required', 'removed']) {
    assert.ok(columns.includes(column), column);
  }
  assert.ok(db.db.prepare('SELECT 1 FROM categories WHERE id = 16').get());
});

test('records when the game data was last checked, except on a dry run', () => {
  const checkedAt = db.getGameDataCheckedAt();
  assert.ok(Date.now() - checkedAt.getTime() < 60_000);
  db.db.exec("UPDATE meta SET value = '2026-01-01T00:00:00.000Z' WHERE key = 'game_data_checked_at'");
  applyGameData(db.db, data, { dryRun: true });
  assert.equal(db.getGameDataCheckedAt().toISOString(), '2026-01-01T00:00:00.000Z');
});

test('updates existing items in place by name and keeps their IDs', () => {
  assert.equal(row('Metal Parts').id, 1);
  assert.equal(row('Metal Parts').sell_value, 10);
  assert.equal(row("Trigger 'Nade").id, 6);
  assert.equal(row('Light Ammo').id, 3);
});

test('records each recipe with its output quantity, station, and level', () => {
  const ammo = row('Light Ammo');
  assert.deepEqual(recipe('Light Ammo'), ['2 Chemicals', '3 Metal Parts']);
  assert.equal(ammo.output_quantity, 25);
  assert.equal(ammo.craft_station, 'Workbench');
  assert.equal(ammo.craft_station_level, 1);
  assert.equal(ammo.craftable_in_raid, 1, 'arctracker lists in-raid crafting');
  const stick = row('Green Light Stick');
  assert.equal(stick.craft_station, 'Utility Station');
  assert.equal(stick.craft_station_level, 2);
  assert.equal(stick.craftable_in_raid, 1);
  assert.equal(stick.blueprint_required, 1);
});

test('prefers arctracker stack sizes and sell values', () => {
  assert.equal(row('Tick Pod').stack_size, 3);
  assert.equal(row('Hand Drill').sell_value, 1800);
  assert.ok(data.conflicts.some(c => c.startsWith('Tick Pod: stack size wiki 5, arctracker 3')));
});

test('adds new items with mapped categories, leaving out quest items', () => {
  assert.equal(row('Hand Drill').category_id, db.Category.TOPSIDE_MATERIAL);
  assert.equal(row('Ferro Blueprint').category_id, db.Category.BLUEPRINT);
  assert.equal(row('Ferro Blueprint').rarity_id, null);
  assert.equal(row('Possibly Toxic Plant'), undefined);
  assert.deepEqual(summary.itemsAdded.sort(), ['Ferro Blueprint', 'Green Light Stick', 'Hand Drill']);
});

test('flags items the game no longer lists without deleting them', () => {
  const stick = row('Light Stick');
  assert.equal(stick.removed, 1);
  assert.deepEqual(recipe('Light Stick'), ['3 Chemicals']);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM stash_items').get().n, 2);
  assert.equal(row('Light Ammo').removed, 0);
});

test('skips currencies but drops recipes and yields that name unknown items', () => {
  assert.deepEqual(recipe('Ferro Blueprint'), ['2 Tick Pod']);
  assert.deepEqual(recipe('Hand Drill'), []);
  assert.ok(data.warnings.some(w => w.includes('Mystery Alloy')));
  assert.deepEqual(db.getRecyclingByItemId(row('Hand Drill').id), []);
});

test('stores recycling, salvaging, and uses', () => {
  assert.deepEqual(db.getRecyclingByItemId(row('Tick Pod').id).map(r => [r.method, r.output_name, r.quantity]),
    [['recycle', 'Metal Parts', 2], ['salvage', 'Chemicals', 1]]);
  assert.deepEqual(db.getItemsRecyclingInto(1).map(r => r.name), ['Tick Pod']);
  assert.deepEqual(db.getItemUses(row('Tick Pod').id).map(u => ({ ...u })), [{ kind: 'workshop', name: 'Gunsmith', level: 2, quantity: 4 }]);
  assert.deepEqual(db.getItemUses(row('Chemicals').id).map(u => ({ ...u })), [{ kind: 'quest', name: 'After Rain Comes', level: null, quantity: 5 }]);
});

test('updates guns and their levels, adding new ones', () => {
  const ferro = db.getGunByName('Ferro');
  assert.equal(ferro.id, 1);
  assert.equal(ferro.rarity_id, db.Rarity.COMMON);
  assert.deepEqual(ferro.levels.map(l => [l.level, l.sell_value, l.craft_station, l.craft_station_level]),
    [[1, 475, 'Gunsmith', 1], [2, 1000, 'Gunsmith', 1]]);
  assert.deepEqual(db.getGunLevelRecipe(1, 2).map(r => [r.material_name, r.quantity]), [['Metal Parts', 7]]);
  assert.deepEqual(db.getGunLevelRecycling(1, 2).map(r => [r.method, r.output_name, r.quantity]), [['recycle', 'Metal Parts', 4]]);
  assert.deepEqual(summary.gunsAdded, ['Bantam']);
  assert.equal(db.getGunByName('Bantam').levels[0].sell_value, 3800);
});

test('a second import changes nothing', () => {
  const again = applyGameData(db.db, buildGameData(sources));
  for (const [key, value] of Object.entries(again)) {
    if (key === 'warnings') continue;
    assert.deepEqual(value, Array.isArray(value) ? [] : 0, key);
  }
});

test('a dry run rolls its changes back', () => {
  const changed = structuredClone(sources);
  changed.wikiItems[0].stacksize = '99';
  const dry = applyGameData(db.db, buildGameData(changed), { dryRun: true });
  assert.deepEqual(dry.itemsUpdated, ['Metal Parts']);
  assert.equal(row('Metal Parts').stack_size, 50);
});
