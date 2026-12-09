// Inventory slot math: whether holding a crafted item or its materials takes
// less stash space, and the smallest stash that covers a list of wanted items.

// Units one craft yields; ammo and some gadgets craft in batches.
function craftYield(item) {
  return item.output_quantity > 0 ? item.output_quantity : 1;
}

// Slots one crafted unit takes, and slots the materials for one unit take.
// Returns null when the item isn't craftable or a stack size is unknown.
function slotCosts(item, recipe) {
  if (!recipe?.length || !(item.stack_size > 0) || recipe.some(r => !(r.material_stack_size > 0))) {
    return null;
  }
  return {
    crafted: 1 / item.stack_size,
    materials: recipe.reduce((total, r) => total + r.quantity / r.material_stack_size, 0) / craftYield(item)
  };
}

// Compare holding an item crafted against holding its materials.
function calculateInventoryEfficiency(item, recipe) {
  const costs = slotCosts(item, recipe);
  if (!costs) return null;
  const details = {
    slotsPerItem: costs.crafted.toFixed(3),
    slotsForMaterials: costs.materials.toFixed(3)
  };
  if (costs.crafted < costs.materials) {
    const ratio = costs.materials / costs.crafted;
    return {
      ...details,
      recommendation: 'craft',
      ratio: ratio.toFixed(2),
      message: `Craft ahead of time. Holding crafted items is ${ratio.toFixed(1)}x more space-efficient than holding materials.`
    };
  }
  if (costs.materials < costs.crafted) {
    const ratio = costs.crafted / costs.materials;
    return {
      ...details,
      recommendation: 'materials',
      ratio: ratio.toFixed(2),
      message: `Hold materials. Keeping materials is ${ratio.toFixed(1)}x more space-efficient than holding crafted items.`
    };
  }
  return {
    ...details,
    recommendation: 'equal',
    ratio: '1.00',
    message: 'No difference. Crafted items and materials take the same inventory space.'
  };
}

// Highest rarity first, then by name.
function byRarityThenName(a, b) {
  return (b.item.rarity_id || 0) - (a.item.rarity_id || 0) || a.item.name.localeCompare(b.item.name);
}

// The smallest stash covering the wanted items, each given in stacks. For each
// craftable item, hold whichever of the item or its materials takes fewer slots.
// getItem(id) and getRecipe(id) look items and recipes up.
// Returns [{ item, stacks, quantity, reasons }], where reasons names the wanted
// items whose materials put the entry there.
function calculateOptimalInventory(wanted, { getItem, getRecipe }) {
  const entries = new Map();
  function hold(item, quantity, reason) {
    const entry = entries.get(item.id) ?? { item, quantity: 0, reasons: [] };
    entry.quantity += quantity;
    if (reason && !entry.reasons.includes(reason)) entry.reasons.push(reason);
    entries.set(item.id, entry);
  }

  for (const { itemId, stacks } of wanted) {
    const item = getItem(itemId);
    if (!item || !(stacks > 0)) continue;
    const quantity = stacks * item.stack_size;
    const recipe = getRecipe(itemId);
    const costs = slotCosts(item, recipe);
    if (!costs || costs.crafted < costs.materials) {
      hold(item, quantity);
      continue;
    }
    const crafts = Math.ceil(quantity / craftYield(item));
    for (const r of recipe) {
      const material = getItem(r.material_id);
      if (material) hold(material, r.quantity * crafts, item.name);
    }
  }

  return [...entries.values()]
    .map(({ item, quantity, reasons }) => ({ item, quantity, stacks: Math.ceil(quantity / item.stack_size), reasons }))
    .sort(byRarityThenName);
}

module.exports = { calculateInventoryEfficiency, calculateOptimalInventory, byRarityThenName };
