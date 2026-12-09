const assert = require('node:assert/strict');
const { test } = require('node:test');
const { calculateInventoryEfficiency, calculateOptimalInventory } = require('../lib/inventory');

// Two materials stacking to 10, and two crafted items: a dense one that
// stacks to 10 and costs 2 + 3 materials, and a bulky one that stacks to 1.
const items = {
  1: { id: 1, name: 'Wire', stack_size: 10, rarity_id: 1 },
  2: { id: 2, name: 'Battery', stack_size: 10, rarity_id: 2 },
  3: { id: 3, name: 'Dense Gadget', stack_size: 10, rarity_id: 3 },
  4: { id: 4, name: 'Bulky Gadget', stack_size: 1, rarity_id: 3 }
};
const recipes = {
  3: [{ material_id: 1, quantity: 2, material_stack_size: 10 }, { material_id: 2, quantity: 3, material_stack_size: 10 }],
  4: [{ material_id: 1, quantity: 2, material_stack_size: 10 }, { material_id: 2, quantity: 3, material_stack_size: 10 }]
};
const lookups = { getItem: id => items[id], getRecipe: id => recipes[id] ?? [] };

test('recommends holding whichever form takes fewer slots', () => {
  assert.equal(calculateInventoryEfficiency(items[3], recipes[3]).recommendation, 'craft');
  assert.equal(calculateInventoryEfficiency(items[4], recipes[4]).recommendation, 'materials');
  assert.equal(calculateInventoryEfficiency(items[1], []), null);
});

test('holds a dense crafted item as itself', () => {
  const [entry] = calculateOptimalInventory([{ itemId: 3, stacks: 2 }], lookups);
  assert.deepEqual([entry.item.id, entry.quantity, entry.stacks], [3, 20, 2]);
});

test('holds a bulky crafted item as materials, rounded up to whole stacks', () => {
  const result = calculateOptimalInventory([{ itemId: 4, stacks: 3 }], lookups);
  assert.deepEqual(result.map(r => [r.item.id, r.quantity, r.stacks, r.reasons]),
    [[2, 9, 1, ['Bulky Gadget']], [1, 6, 1, ['Bulky Gadget']]]);
});

test('merges materials shared by several wanted items', () => {
  const result = calculateOptimalInventory([{ itemId: 4, stacks: 4 }, { itemId: 1, stacks: 1 }], lookups);
  const wire = result.find(r => r.item.id === 1);
  assert.deepEqual([wire.quantity, wire.stacks, wire.reasons], [18, 2, ['Bulky Gadget']]);
});

test('counts every unit a batch craft yields', () => {
  // Ammo stacking to 100 that crafts 25 rounds from 2 wire.
  const ammo = { id: 5, name: 'Ammo', stack_size: 100, output_quantity: 25, rarity_id: 1 };
  const local = {
    getItem: id => (id === 5 ? ammo : items[id]),
    getRecipe: id => (id === 5 ? [{ material_id: 1, quantity: 2, material_stack_size: 10 }] : [])
  };
  const analysis = calculateInventoryEfficiency(ammo, local.getRecipe(5));
  assert.equal(analysis.slotsForMaterials, (2 / 10 / 25).toFixed(3));
  assert.equal(analysis.recommendation, 'materials');
  // 3 stacks are 300 rounds: 12 crafts, 24 wire, 3 slots of wire.
  const [wire] = calculateOptimalInventory([{ itemId: 5, stacks: 3 }], local);
  assert.deepEqual([wire.item.id, wire.quantity, wire.stacks], [1, 24, 3]);
});

test('skips unknown items and empty stacks', () => {
  assert.deepEqual(calculateOptimalInventory([{ itemId: 99, stacks: 1 }, { itemId: 3, stacks: 0 }], lookups), []);
});
