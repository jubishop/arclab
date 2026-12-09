const express = require('express');
const router = express.Router();
const db = require('../db/database');
const { calculateOptimalInventory, byRarityThenName } = require('../lib/inventory');

// The planner's category tabs, each limited to these category IDs; null shows all.
const CATEGORY_TABS = {
  craftable: null,
  augment: [7],
  shield: [9],
  ammunition: [8],
  modification: [11],
  'quick-use': [5],
  key: [6],
  material: [1, 2, 3, 4],
  misc: [12, 13, 14, 15]
};

const isTab = name => typeof name === 'string' && Object.hasOwn(CATEGORY_TABS, name);

const lookups = { getItem: id => db.getItemById(id), getRecipe: id => db.getRecipeByItemId(id) };

// Parse [{ itemId, stacks }] from the planner, keeping positive whole numbers.
function parseWanted(entries) {
  return entries
    .map(e => ({ itemId: parseInt(e.itemId), stacks: parseInt(e.stacks) || 0 }))
    .filter(e => e.itemId > 0 && e.stacks > 0);
}

function saveWanted(wanted) {
  db.saveStash(wanted.map(w => ({ itemId: w.itemId, quantity: w.stacks })));
}

router.get('/', (req, res) => {
  const wanted = db.getStash().map(s => ({ itemId: s.item_id, stacks: s.quantity }));
  const selectedItems = wanted
    .map(w => ({ item: db.getItemById(w.itemId), stacks: w.stacks }))
    .filter(s => s.item)
    .sort(byRarityThenName);
  const results = calculateOptimalInventory(wanted, lookups);
  res.render('stash/index', {
    title: 'Stash Planner',
    section: 'stash',
    allItems: db.getAllItems(),
    categoryTabs: CATEGORY_TABS,
    Category: db.Category,
    activeCategory: isTab(req.query.category) ? req.query.category : 'craftable',
    selectedItems,
    results,
    totalSlots: results.reduce((sum, r) => sum + r.stacks, 0)
  });
});

// Save without rendering, for the touch editor's in-place changes.
router.post('/save', (req, res) => {
  if (!Array.isArray(req.body?.items)) {
    return res.status(400).json({ error: 'Expected an items array.' });
  }
  saveWanted(parseWanted(req.body.items));
  res.json({ success: true });
});

// Save from the planner form, then show the page again by redirecting, so a
// reload doesn't resubmit the form.
router.post('/', (req, res) => {
  const ids = [].concat(req.body.item_ids ?? []);
  const stacks = [].concat(req.body.quantities ?? []);
  saveWanted(parseWanted(ids.map((itemId, i) => ({ itemId, stacks: stacks[i] }))));
  const category = isTab(req.body.active_category) ? req.body.active_category : 'craftable';
  res.redirect(303, category === 'craftable' ? '/stash' : `/stash?category=${encodeURIComponent(category)}`);
});

module.exports = router;
