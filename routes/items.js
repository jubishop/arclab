const express = require('express');
const router = express.Router();
const db = require('../db/database');
const { calculateInventoryEfficiency } = require('../lib/inventory');

// The form posts parallel material_ids and quantities fields, one pair per row.
function parseMaterials(body) {
  const ids = [].concat(body.material_ids ?? []);
  const quantities = [].concat(body.quantities ?? []);
  return ids
    .map((id, i) => ({ materialId: parseInt(id), quantity: parseInt(quantities[i]) || 0 }))
    .filter(m => m.materialId && m.quantity > 0);
}

// Return an error message for invalid form input, or null.
function validate({ name, stack_size, category }) {
  if (!name?.trim() || !stack_size || !category) return 'Name, stack size, and category are required.';
  if (!(parseInt(stack_size) > 0)) return 'Stack size must be at least 1.';
  if (!db.CATEGORIES.some(c => c.id === parseInt(category))) return 'Choose a valid category.';
  return null;
}

// Total sell value of what recycling and salvaging yield, by method; a method
// with an output of unknown value is left out.
function outputValues(outputs) {
  const totals = {};
  for (const method of ['recycle', 'salvage']) {
    const rows = outputs.filter(o => o.method === method);
    if (rows.length > 0 && rows.every(o => o.output_sell_value != null)) {
      totals[method] = rows.reduce((sum, o) => sum + o.quantity * o.output_sell_value, 0);
    }
  }
  return totals;
}

function renderForm(res, item, recipe, error, status = 200) {
  res.status(status).render('items/form', {
    title: item ? `Edit ${item.name}` : 'Add Item',
    section: 'items',
    item,
    recipe,
    categories: db.CATEGORIES,
    craftingMaterials: db.getCraftingMaterials(),
    error
  });
}

function findItem(req, res) {
  const item = db.getItemById(parseInt(req.params.id));
  if (!item) res.status(404).render('error', { title: 'Not found', message: 'No item has that ID.' });
  return item;
}

router.get('/new', (req, res) => renderForm(res, null, [], null));

router.post('/', (req, res) => {
  const error = validate(req.body);
  if (error) return renderForm(res, null, [], error, 400);
  try {
    const itemId = db.createItem(req.body.name.trim(), parseInt(req.body.stack_size), parseInt(req.body.category));
    const materials = parseMaterials(req.body);
    if (materials.length > 0) db.saveRecipe(itemId, materials);
    res.redirect(`/items/${itemId}`);
  } catch (err) {
    renderForm(res, null, [], err.message, 400);
  }
});

router.get('/:id', (req, res) => {
  const item = findItem(req, res);
  if (!item) return;
  const recipe = db.getRecipeByItemId(item.id);
  const recycling = db.getRecyclingByItemId(item.id);
  res.render('items/show', {
    title: item.name,
    section: 'items',
    item,
    recipe,
    usedIn: db.getItemsUsingMaterial(item.id),
    uses: db.getItemUses(item.id),
    recycling,
    recyclingValue: outputValues(recycling),
    recycledFrom: db.getItemsRecyclingInto(item.id),
    inventoryAnalysis: calculateInventoryEfficiency(item, recipe)
  });
});

router.get('/:id/edit', (req, res) => {
  const item = findItem(req, res);
  if (!item) return;
  renderForm(res, item, db.getRecipeByItemId(item.id), null);
});

router.post('/:id', (req, res) => {
  const item = findItem(req, res);
  if (!item) return;
  const error = validate(req.body);
  if (error) return renderForm(res, item, db.getRecipeByItemId(item.id), error, 400);
  try {
    db.updateItem(item.id, req.body.name.trim(), parseInt(req.body.stack_size), parseInt(req.body.category));
    db.saveRecipe(item.id, parseMaterials(req.body));
    res.redirect(`/items/${item.id}`);
  } catch (err) {
    renderForm(res, item, db.getRecipeByItemId(item.id), err.message, 400);
  }
});

router.post('/:id/delete', (req, res) => {
  try {
    db.deleteItem(parseInt(req.params.id));
    res.redirect('/');
  } catch (err) {
    res.status(400).render('error', { title: "Can't delete this item", message: err.message });
  }
});

module.exports = router;
