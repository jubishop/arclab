const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

// Production sets ARCLAB_DB to its own database, which must already exist:
// opening a missing file would create an empty one and serve it.
const dbPath = process.env.ARCLAB_DB || path.join(__dirname, 'arclab.db');
if (process.env.ARCLAB_DB && !fs.existsSync(dbPath)) {
  throw new Error(`ARCLAB_DB names ${dbPath}, which does not exist.`);
}
// The timeout lets requests wait out the weekly import's write transaction.
const db = new DatabaseSync(dbPath, { enableForeignKeyConstraints: true, timeout: 5000 });

// Wrap fn so each call runs in one transaction, rolled back if fn throws.
function transaction(fn) {
  return (...args) => {
    db.exec('BEGIN');
    try {
      const result = fn(...args);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
}

// Category enum - IDs stored directly on items
// Note: WEAPON (10) was removed - guns now have their own table
const Category = Object.freeze({
  BASIC_MATERIAL: 1,
  TOPSIDE_MATERIAL: 2,
  ADVANCED_MATERIAL: 3,
  REFINED_MATERIAL: 4,
  QUICK_USE: 5,
  KEY: 6,
  AUGMENT: 7,
  AMMUNITION: 8,
  SHIELD: 9,
  MODIFICATION: 11,
  TRINKET: 12,
  MISC: 13,
  RECYCLABLE: 14,
  NATURE: 15,
  BLUEPRINT: 16,
  RESEARCH_ITEM: 17
});

// Category names for display
const CategoryNames = Object.freeze({
  [Category.BASIC_MATERIAL]: 'Basic Material',
  [Category.TOPSIDE_MATERIAL]: 'Topside Material',
  [Category.ADVANCED_MATERIAL]: 'Advanced Material',
  [Category.REFINED_MATERIAL]: 'Refined Material',
  [Category.QUICK_USE]: 'Quick Use',
  [Category.KEY]: 'Key',
  [Category.AUGMENT]: 'Augment',
  [Category.AMMUNITION]: 'Ammunition',
  [Category.SHIELD]: 'Shield',
  [Category.MODIFICATION]: 'Modification',
  [Category.TRINKET]: 'Trinket',
  [Category.MISC]: 'Misc',
  [Category.RECYCLABLE]: 'Recyclable',
  [Category.NATURE]: 'Nature',
  [Category.BLUEPRINT]: 'Blueprint',
  [Category.RESEARCH_ITEM]: 'Research Item'
});

// Rarity enum - IDs stored directly on items
const Rarity = Object.freeze({
  COMMON: 1,
  UNCOMMON: 2,
  RARE: 3,
  EPIC: 4,
  LEGENDARY: 5,
  AMPLIFIED: 6
});

// Rarity names for display
const RarityNames = Object.freeze({
  [Rarity.COMMON]: 'Common',
  [Rarity.UNCOMMON]: 'Uncommon',
  [Rarity.RARE]: 'Rare',
  [Rarity.EPIC]: 'Epic',
  [Rarity.LEGENDARY]: 'Legendary',
  [Rarity.AMPLIFIED]: 'Amplified'
});

// Array of all categories (for dropdowns, validation, etc.)
const CATEGORIES = Object.entries(CategoryNames).map(([id, name]) => ({
  id: parseInt(id),
  name
}));

// Array of all rarities (for dropdowns, validation, etc.)
const RARITIES = Object.entries(RarityNames).map(([id, name]) => ({
  id: parseInt(id),
  name
}));

// Columns schema.sql gained after databases already existed. CREATE TABLE IF
// NOT EXISTS leaves an existing table alone, so init() adds each missing one.
const ADDED_COLUMNS = {
  items: {
    sell_value: 'INTEGER',
    output_quantity: 'INTEGER NOT NULL DEFAULT 1',
    craft_station: 'TEXT',
    craft_station_level: 'INTEGER',
    craftable_in_raid: 'INTEGER NOT NULL DEFAULT 0',
    blueprint_required: 'INTEGER NOT NULL DEFAULT 0',
    removed: 'INTEGER NOT NULL DEFAULT 0'
  },
  guns: {
    removed: 'INTEGER NOT NULL DEFAULT 0'
  },
  gun_levels: {
    sell_value: 'INTEGER',
    craft_station: 'TEXT',
    craft_station_level: 'INTEGER',
    blueprint_required: 'INTEGER NOT NULL DEFAULT 0'
  }
};

// Create any missing tables and columns; safe to run on every start.
function init() {
  db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
    const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
    for (const [column, definition] of Object.entries(columns)) {
      if (!existing.has(column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    }
  }
  // Databases from before the integer enums keep a categories table that
  // items.category_id references, so every enum value needs a row there.
  const legacyCategories = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'categories'"
  ).get();
  if (legacyCategories) {
    const insert = db.prepare('INSERT OR IGNORE INTO categories (id, name) VALUES (?, ?)');
    for (const { id, name } of CATEGORIES) {
      insert.run(id, name);
    }
  }
}

// When scripts/import-game-data.js last finished an import, or null.
function getGameDataCheckedAt() {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'game_data_checked_at'").get();
  return row ? new Date(row.value) : null;
}

function setGameDataCheckedAt(date) {
  db.prepare(`
    INSERT INTO meta (key, value) VALUES ('game_data_checked_at', ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value
  `).run(date.toISOString());
}

// Get all items with category info
function getAllItems() {
  const items = db.prepare(`
    SELECT i.*,
           EXISTS(SELECT 1 FROM recipes WHERE item_id = i.id) AS is_craftable
    FROM items i
    ORDER BY i.category_id, i.name
  `).all();
  // Add category and rarity names
  return items.map(item => ({
    ...item,
    category: CategoryNames[item.category_id] || 'Unknown',
    rarity: RarityNames[item.rarity_id] || null
  }));
}

// Get single item by ID
function getItemById(id) {
  const item = db.prepare(`
    SELECT i.*,
           EXISTS(SELECT 1 FROM recipes WHERE item_id = i.id) AS is_craftable
    FROM items i
    WHERE i.id = ?
  `).get(id);
  if (item) {
    item.category = CategoryNames[item.category_id] || 'Unknown';
    item.rarity = RarityNames[item.rarity_id] || null;
  }
  return item;
}

// Get recipe for an item (list of materials)
function getRecipeByItemId(itemId) {
  const recipes = db.prepare(`
    SELECT r.*, m.name AS material_name, m.category_id AS material_category_id, m.stack_size AS material_stack_size
    FROM recipes r
    JOIN items m ON r.material_id = m.id
    WHERE r.item_id = ?
  `).all(itemId);
  return recipes.map(r => ({
    ...r,
    material_category: CategoryNames[r.material_category_id] || 'Unknown'
  }));
}

// What recycling or salvaging one unit of an item yields
function getRecyclingByItemId(itemId) {
  return db.prepare(`
    SELECT r.method, r.quantity, r.output_item_id, o.name AS output_name,
           o.stack_size AS output_stack_size, o.image_path AS output_image_path,
           o.sell_value AS output_sell_value
    FROM item_recycling r
    JOIN items o ON r.output_item_id = o.id
    WHERE r.item_id = ?
    ORDER BY r.method, o.name
  `).all(itemId);
}

// Items whose recycling or salvaging yields this item, biggest yield first
function getItemsRecyclingInto(outputItemId) {
  return db.prepare(`
    SELECT r.method, r.quantity, i.id, i.name, i.category_id
    FROM item_recycling r
    JOIN items i ON r.item_id = i.id
    WHERE r.output_item_id = ?
    ORDER BY r.method, r.quantity DESC, i.name
  `).all(outputItemId).map(item => ({
    ...item,
    category: CategoryNames[item.category_id] || 'Unknown'
  }));
}

// Workshop upgrades and quests that take this item
function getItemUses(itemId) {
  return db.prepare(`
    SELECT kind, name, level, quantity
    FROM item_uses
    WHERE item_id = ?
    ORDER BY kind DESC, name, level
  `).all(itemId);
}

// Get all crafting materials (for dropdown) - includes all material types
function getCraftingMaterials() {
  return db.prepare(`
    SELECT id, name FROM items
    WHERE category_id IN (?, ?, ?, ?)
    ORDER BY name
  `).all(Category.BASIC_MATERIAL, Category.TOPSIDE_MATERIAL, Category.ADVANCED_MATERIAL, Category.REFINED_MATERIAL);
}

// Create a new item
function createItem(name, stackSize, categoryId) {
  const stmt = db.prepare(`
    INSERT INTO items (name, stack_size, category_id)
    VALUES (?, ?, ?)
  `);
  const result = stmt.run(name, stackSize, categoryId);
  return result.lastInsertRowid;
}

// Update an item
function updateItem(id, name, stackSize, categoryId) {
  const stmt = db.prepare(`
    UPDATE items SET name = ?, stack_size = ?, category_id = ?
    WHERE id = ?
  `);
  return stmt.run(name, stackSize, categoryId, id);
}

// Delete an item
function deleteItem(id) {
  const stmt = db.prepare('DELETE FROM items WHERE id = ?');
  return stmt.run(id);
}

// Update item image path
function updateItemImage(id, imagePath) {
  const stmt = db.prepare('UPDATE items SET image_path = ? WHERE id = ?');
  return stmt.run(imagePath, id);
}

// Delete all recipes for an item
function deleteRecipesByItemId(itemId) {
  const stmt = db.prepare('DELETE FROM recipes WHERE item_id = ?');
  return stmt.run(itemId);
}

// Add a recipe entry
function addRecipeEntry(itemId, materialId, quantity) {
  const stmt = db.prepare(`
    INSERT INTO recipes (item_id, material_id, quantity)
    VALUES (?, ?, ?)
  `);
  return stmt.run(itemId, materialId, quantity);
}

// Get items that use this material in their recipes
function getItemsUsingMaterial(materialId) {
  const items = db.prepare(`
    SELECT i.id, i.name, i.category_id, i.stack_size, r.quantity
    FROM recipes r
    JOIN items i ON r.item_id = i.id
    WHERE r.material_id = ?
    ORDER BY i.category_id, i.name
  `).all(materialId);
  return items.map(item => ({
    ...item,
    category: CategoryNames[item.category_id] || 'Unknown'
  }));
}

// Save full recipe (delete existing and insert new)
function saveRecipe(itemId, materials) {
  const deleteStmt = db.prepare('DELETE FROM recipes WHERE item_id = ?');
  const insertStmt = db.prepare(`
    INSERT INTO recipes (item_id, material_id, quantity)
    VALUES (?, ?, ?)
  `);

  const saveAll = transaction((itemId, materials) => {
    deleteStmt.run(itemId);
    for (const mat of materials) {
      if (mat.materialId && mat.quantity > 0) {
        insertStmt.run(itemId, mat.materialId, mat.quantity);
      }
    }
  });

  saveAll(itemId, materials);
}

// Get saved stash configuration
function getStash() {
  const stash = db.prepare(`
    SELECT s.item_id, s.quantity, i.name, i.category_id
    FROM stash_items s
    JOIN items i ON s.item_id = i.id
    ORDER BY i.category_id, i.name
  `).all();
  return stash.map(item => ({
    ...item,
    category: CategoryNames[item.category_id] || 'Unknown'
  }));
}

// Save stash configuration (replaces existing)
function saveStash(items) {
  const deleteStmt = db.prepare('DELETE FROM stash_items');
  const insertStmt = db.prepare(`
    INSERT INTO stash_items (item_id, quantity)
    VALUES (?, ?)
  `);

  const saveAll = transaction((items) => {
    deleteStmt.run();
    for (const item of items) {
      if (item.itemId && item.quantity > 0) {
        insertStmt.run(item.itemId, item.quantity);
      }
    }
  });

  saveAll(items);
}

// Helper to get category ID from name (for backwards compatibility)
function getCategoryId(name) {
  const entry = Object.entries(CategoryNames).find(([_, n]) => n.toLowerCase() === name.toLowerCase());
  return entry ? parseInt(entry[0]) : null;
}

// Helper to get rarity ID from name
function getRarityId(name) {
  const entry = Object.entries(RarityNames).find(([_, n]) => n.toLowerCase() === name.toLowerCase());
  return entry ? parseInt(entry[0]) : null;
}

// Update item category and rarity (for scraper)
function updateItemCategoryAndRarity(id, categoryId, rarityId) {
  const stmt = db.prepare('UPDATE items SET category_id = ?, rarity_id = ? WHERE id = ?');
  return stmt.run(categoryId, rarityId, id);
}

// Update item stack size (for scraper)
function updateItemStackSize(id, stackSize) {
  const stmt = db.prepare('UPDATE items SET stack_size = ? WHERE id = ?');
  return stmt.run(stackSize, id);
}

// === GUN FUNCTIONS ===

// Get all guns with their level counts
function getAllGuns() {
  return db.prepare(`
    SELECT g.*,
           COUNT(gl.id) as level_count
    FROM guns g
    LEFT JOIN gun_levels gl ON g.id = gl.gun_id
    GROUP BY g.id
    ORDER BY g.name
  `).all().map(gun => ({
    ...gun,
    rarity: RarityNames[gun.rarity_id] || null,
    is_upgradeable: gun.level_count > 1
  }));
}

// Get a single gun by ID with all its levels
function getGunById(id) {
  const gun = db.prepare(`
    SELECT g.*, COUNT(gl.id) as level_count
    FROM guns g
    LEFT JOIN gun_levels gl ON g.id = gl.gun_id
    WHERE g.id = ?
    GROUP BY g.id
  `).get(id);
  if (!gun) return null;

  gun.rarity = RarityNames[gun.rarity_id] || null;
  gun.is_upgradeable = gun.level_count > 1;
  gun.levels = getGunLevels(id);
  return gun;
}

// Get a gun by name
function getGunByName(name) {
  const gun = db.prepare(`
    SELECT g.*, COUNT(gl.id) as level_count
    FROM guns g
    LEFT JOIN gun_levels gl ON g.id = gl.gun_id
    WHERE g.name = ?
    GROUP BY g.id
  `).get(name);
  if (!gun) return null;

  gun.rarity = RarityNames[gun.rarity_id] || null;
  gun.is_upgradeable = gun.level_count > 1;
  gun.levels = getGunLevels(gun.id);
  return gun;
}

// Get all levels for a gun
function getGunLevels(gunId) {
  return db.prepare(`
    SELECT * FROM gun_levels
    WHERE gun_id = ?
    ORDER BY level
  `).all(gunId);
}

// Get recipe for a specific gun level
// Returns item materials; previous level requirement is inferred (level N requires level N-1)
function getGunLevelRecipe(gunId, level) {
  const gunLevel = db.prepare(`
    SELECT id FROM gun_levels WHERE gun_id = ? AND level = ?
  `).get(gunId, level);

  if (!gunLevel) return null;

  // Get item materials from gun_level_recipes
  return db.prepare(`
    SELECT glr.*,
           i.name as material_name,
           i.stack_size as material_stack_size,
           i.category_id as material_category_id,
           i.image_path as material_image_path
    FROM gun_level_recipes glr
    JOIN items i ON glr.material_item_id = i.id
    WHERE glr.gun_level_id = ?
  `).all(gunLevel.id).map(r => ({
    ...r,
    material_category: CategoryNames[r.material_category_id] || 'Unknown'
  }));
}

// What recycling or salvaging a gun at one level yields
function getGunLevelRecycling(gunId, level) {
  return db.prepare(`
    SELECT r.method, r.quantity, r.output_item_id, o.name AS output_name,
           o.stack_size AS output_stack_size, o.image_path AS output_image_path,
           o.sell_value AS output_sell_value
    FROM gun_level_recycling r
    JOIN gun_levels gl ON r.gun_level_id = gl.id
    JOIN items o ON r.output_item_id = o.id
    WHERE gl.gun_id = ? AND gl.level = ?
    ORDER BY r.method, o.name
  `).all(gunId, level);
}

// Update gun image
function updateGunImage(id, imagePath) {
  const stmt = db.prepare('UPDATE guns SET image_path = ? WHERE id = ?');
  return stmt.run(imagePath, id);
}

module.exports = {
  db,
  init,
  Category,
  CategoryNames,
  CATEGORIES,
  Rarity,
  RarityNames,
  RARITIES,
  getGameDataCheckedAt,
  setGameDataCheckedAt,
  getAllItems,
  getItemById,
  getRecipeByItemId,
  getItemsUsingMaterial,
  getRecyclingByItemId,
  getItemsRecyclingInto,
  getItemUses,
  getCraftingMaterials,
  createItem,
  updateItem,
  updateItemImage,
  updateItemCategoryAndRarity,
  updateItemStackSize,
  deleteItem,
  deleteRecipesByItemId,
  addRecipeEntry,
  saveRecipe,
  getStash,
  saveStash,
  getCategoryId,
  getRarityId,
  // Gun functions
  getAllGuns,
  getGunById,
  getGunByName,
  getGunLevels,
  getGunLevelRecipe,
  getGunLevelRecycling,
  updateGunImage
};
