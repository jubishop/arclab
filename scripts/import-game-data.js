#!/usr/bin/env node

/**
 * Import ARC Raiders game data into the ARC Lab database.
 *
 * Sources, chosen on December 9, 2026:
 * - The ARC Raiders Wiki (https://arcraiders.wiki/, CC BY-SA 4.0), through
 *   its MediaWiki Cargo API: the item list, categories, rarities, recipes
 *   with output quantity, station, and level, recycling and salvaging,
 *   workshop upgrade and quest requirements, plus weapon infoboxes and item
 *   images. It covers the current patch and every field this app stores.
 * - arctracker.io's public items API (https://arctracker.io/api/items), which
 *   carries values from the game's own data. It wins for stack sizes and sell
 *   values, where the wiki has had stale numbers, fills fields the wiki leaves
 *   blank, and adds the in-raid crafting the wiki doesn't list. Other
 *   disagreements are printed for review, not applied.
 *
 * Items match existing rows by name, so IDs stay stable. Items the wiki no
 * longer lists are flagged `removed`, never deleted. Responses are cached in
 * .cache/game-data/ for 12 hours.
 *
 * Usage: node scripts/import-game-data.js [--dry-run] [--refresh] [--offline] [--no-images]
 *   --dry-run    report what would change, then roll it back
 *   --refresh    ignore cached responses
 *   --offline    use only cached responses, and skip images
 *   --no-images  skip downloading images for items that lack one
 * ARCLAB_DB names the database to update, else db/arclab.db. ARCLAB_IMAGES_DIR
 * and ARCLAB_CACHE_DIR move downloaded images and cached responses.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CACHE_DIR = process.env.ARCLAB_CACHE_DIR || path.join(ROOT, '.cache', 'game-data');
// The release's images; ARCLAB_IMAGES_DIR, which the app also serves, takes
// new downloads where the release is read-only, as on the server.
const RELEASE_IMAGES_DIR = path.join(ROOT, 'public', 'images', 'items');
const IMAGES_DIR = process.env.ARCLAB_IMAGES_DIR || RELEASE_IMAGES_DIR;
const WIKI_API = 'https://arcraiders.wiki/w/api.php';
const TRACKER_ITEMS = 'https://arctracker.io/api/items';
const USER_AGENT = 'arclab-data-import/1.0';
const CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const REQUEST_DELAY_MS = 1000;
const IMAGE_DELAY_MS = 300;
const IMAGE_WIDTH = 348;
// A smaller catalog means the wiki answered badly; importing it would flag
// most items as removed.
const MIN_WIKI_ITEMS = 300;

// Wiki item types to category IDs (db/database.js Category). Types missing
// here, such as Quest Item, aren't stash items and are skipped.
const CATEGORY_BY_TYPE = {
  'Basic Material': 1,
  'Topside Material': 2,
  'Advanced Material': 3,
  'Refined Material': 4,
  'Quick Use': 5,
  'Key': 6,
  'Augment': 7,
  'Ammunition': 8,
  'Shield': 9,
  'Mods': 11,
  'Modification': 11,
  'Trinket': 12,
  'Misc': 13,
  'Recyclable': 14,
  'Nature': 15,
  'Blueprint': 16,
  'Research Item': 17
};

const RARITY_BY_NAME = {
  common: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  legendary: 5,
  amplified: 6
};

const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5 };
// Stations every raider has; a recipe's specialized station names it better.
const GENERAL_STATIONS = new Set(['Workbench', 'Workshop', 'Inventory']);
// Blueprint research spends these points, which take no stash space.
const CURRENCY_INGREDIENTS = new Set(['research points']);

// === Parsing helpers ===

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// Matching key for names that differ only in case, quote style, or spacing.
function nameKey(name) {
  return decodeEntities(name)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function toInt(value) {
  const digits = String(value ?? '').replace(/,/g, '').trim();
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

// "Medical Lab 1, Workbench 1" -> [{ name: 'Medical Lab', level: 1 }, ...]
function parseStations(text) {
  return decodeEntities(text).split(',').map(part => part.trim()).filter(Boolean).map(part => {
    const match = part.match(/^(.*?)\s+(\d+|I|II|III|IV|V)$/);
    if (!match) return { name: part, level: null };
    const level = ROMAN[match[2]] ?? Number(match[2]);
    return { name: match[1], level };
  });
}

// "Chemicals:3,Anvil I:1:Anvil" -> [{ name: 'Chemicals', quantity: 3 }, ...]
function parseIngredients(text) {
  return decodeEntities(text).split(',').map(part => part.trim()).filter(Boolean).map(part => {
    const [name, quantity, page] = part.split(':');
    return { name: name.trim(), quantity: toInt(quantity), page: page?.trim() || null };
  });
}

// Read `| key = value` lines of the first {{name ...}} template in wikitext.
function parseInfobox(wikitext, templateName) {
  const start = wikitext.indexOf(`{{${templateName}`);
  if (start < 0) return null;
  const fields = {};
  let depth = 0;
  let end = start;
  for (; end < wikitext.length - 1; end++) {
    const pair = wikitext.slice(end, end + 2);
    if (pair === '{{') { depth++; end++; } else if (pair === '}}') {
      depth--;
      end++;
      if (depth === 0) break;
    }
  }
  const body = wikitext.slice(start + templateName.length + 2, end - 1);
  for (const line of body.split(/\n\s*\|/)) {
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    fields[line.slice(0, eq).replace(/^\s*\|/, '').trim().toLowerCase()] = line.slice(eq + 1).trim();
  }
  return fields;
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// === Building normalized game data from raw sources ===

/**
 * Turn raw source rows into the records the database stores.
 * @param {object} sources - { wikiItems, crafting, recycling, workshopUpgrades,
 *   questItems, weaponPages: [{ title, content }], trackerItems }
 */
function buildGameData(sources) {
  const warnings = [];
  const conflicts = [];
  const tracker = new Map();
  for (const item of sources.trackerItems || []) {
    const key = nameKey(item.name?.en ?? item.name);
    if (!tracker.has(key)) tracker.set(key, item);
  }

  // Items: wiki names can repeat across pages (Colorful Shoes), so a repeated
  // name falls back to its page title.
  const nameCounts = new Map();
  for (const row of sources.wikiItems) {
    const key = nameKey(row.name);
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }
  const items = new Map();
  const aliases = new Map();
  const skipped = new Set();
  for (const row of sources.wikiItems) {
    const page = decodeEntities(row.page).trim();
    let name = decodeEntities(row.name).trim() || page;
    if (nameCounts.get(nameKey(name)) > 1) name = page;
    const categoryId = CATEGORY_BY_TYPE[decodeEntities(row.type).trim()];
    if (categoryId === undefined) {
      skipped.add(nameKey(name));
      skipped.add(nameKey(page));
      continue;
    }
    const key = nameKey(name);
    const trackerItem = tracker.get(key) || tracker.get(nameKey(page));
    const wikiStack = toInt(row.stacksize);
    const wikiValue = toInt(row.sellprice);
    const wikiRarity = RARITY_BY_NAME[nameKey(row.rarity)] ?? null;
    const trackerStack = Number.isInteger(trackerItem?.stackSize) ? trackerItem.stackSize : null;
    const trackerValue = Number.isInteger(trackerItem?.value) ? trackerItem.value : null;
    const trackerRarity = RARITY_BY_NAME[nameKey(trackerItem?.rarity)] ?? null;
    if (wikiStack !== null && trackerStack !== null && wikiStack !== trackerStack) {
      conflicts.push(`${name}: stack size wiki ${wikiStack}, arctracker ${trackerStack} (used arctracker)`);
    }
    if (wikiValue !== null && trackerValue !== null && wikiValue !== trackerValue) {
      conflicts.push(`${name}: sell value wiki ${wikiValue}, arctracker ${trackerValue} (used arctracker)`);
    }
    if (wikiRarity !== null && trackerRarity !== null && wikiRarity !== trackerRarity) {
      conflicts.push(`${name}: rarity wiki ${row.rarity}, arctracker ${trackerItem.rarity} (used wiki)`);
    }
    items.set(key, {
      name,
      page,
      category_id: categoryId,
      rarity_id: wikiRarity ?? trackerRarity,
      stack_size: trackerStack ?? wikiStack,
      sell_value: trackerValue ?? wikiValue,
      image: decodeEntities(row.image).replace(/^File:/, '').trim() || null,
      recipe: null,
      recycling: [],
      uses: []
    });
    aliases.set(key, key);
    aliases.set(nameKey(page), key);
  }
  const itemKeyOf = name => aliases.get(nameKey(name)) ?? null;

  // Guns come from weapon pages; their levels' names (Anvil I-IV) appear in
  // the crafting and recycling tables.
  const guns = new Map();
  const gunLevelByName = new Map();
  for (const { title, content } of sources.weaponPages) {
    const infobox = parseInfobox(content, 'Infobox weapon') || {};
    const name = decodeEntities(title).trim();
    const sellPrices = (infobox.sellprice || '').split(/<br\s*\/?>/i).map(toInt);
    guns.set(nameKey(name), {
      name,
      rarity_id: RARITY_BY_NAME[nameKey(infobox.rarity)] ?? null,
      image: infobox.image ? decodeEntities(infobox.image).replace(/^File:/, '').trim() : null,
      sellPrices,
      levels: new Map()
    });
    gunLevelByName.set(nameKey(name), { gunKey: nameKey(name), level: 1 });
    for (const [roman, level] of Object.entries(ROMAN)) {
      gunLevelByName.set(nameKey(`${name} ${roman}`), { gunKey: nameKey(name), level });
    }
  }
  const gunLevel = (gunKey, level) => {
    const gun = guns.get(gunKey);
    if (!gun.levels.has(level)) {
      gun.levels.set(level, { level, sell_value: null, craft: null, recycling: [] });
    }
    return gun.levels.get(level);
  };

  // Recipes: an item can have a station row and an in-raid row; the station
  // row is the recipe, and the in-raid row marks it craftable in a raid.
  const craftingByResult = new Map();
  for (const row of sources.crafting) {
    const key = nameKey(row.resultItem);
    if (!craftingByResult.has(key)) craftingByResult.set(key, []);
    craftingByResult.get(key).push(row);
  }
  for (const [resultKey, rows] of craftingByResult) {
    const primary = rows.find(r => parseStations(r.requireStation).some(s => s.name !== 'Inventory')) || rows[0];
    const stations = parseStations(primary.requireStation);
    const station = stations.find(s => !GENERAL_STATIONS.has(s.name)) ||
      stations.find(s => s.name !== 'Inventory') || null;
    const materials = new Map();
    let complete = true;
    for (const ingredient of parseIngredients(primary.ingredients)) {
      const ingredientKey = nameKey(ingredient.name);
      // An upgrade takes the gun's previous level, which gun_levels implies.
      if (CURRENCY_INGREDIENTS.has(ingredientKey) ||
          (gunLevelByName.has(ingredientKey) && gunLevelByName.has(resultKey))) continue;
      const materialKey = itemKeyOf(ingredient.name);
      if (!materialKey || !ingredient.quantity) {
        warnings.push(`Recipe for ${decodeEntities(primary.resultItem)} uses unknown ingredient ${ingredient.name}; skipped the recipe`);
        complete = false;
        break;
      }
      materials.set(materialKey, (materials.get(materialKey) || 0) + ingredient.quantity);
    }
    if (!complete) continue;
    const craft = {
      output_quantity: toInt(primary.resultQty) || 1,
      craft_station: station?.name ?? null,
      craft_station_level: station?.level ?? null,
      craftable_in_raid: rows.some(r => parseStations(r.requireStation).some(s => s.name === 'Inventory')) ? 1 : 0,
      blueprint_required: decodeEntities(primary.requireBlueprint).trim() ? 1 : 0,
      materials
    };
    const itemKey = aliases.get(resultKey);
    const gunRef = gunLevelByName.get(resultKey);
    if (itemKey) {
      items.get(itemKey).recipe = craft;
    } else if (gunRef) {
      gunLevel(gunRef.gunKey, gunRef.level).craft = craft;
    } else if (!skipped.has(resultKey)) {
      warnings.push(`Recipe for ${decodeEntities(primary.resultItem)}, which is neither an item nor a gun; skipped`);
    }
  }

  // Recycling and salvaging, kept only when every output is a known item.
  const yields = new Map();
  for (const row of sources.recycling) {
    const method = row.recipeType === 'salvaging' ? 'salvage' : 'recycle';
    const groupKey = `${nameKey(row.inputItem)}\u0000${method}`;
    if (!yields.has(groupKey)) yields.set(groupKey, { input: decodeEntities(row.inputItem), method, rows: [] });
    yields.get(groupKey).rows.push(row);
  }
  for (const { input, method, rows } of yields.values()) {
    const outputs = new Map();
    const unknown = rows.map(r => decodeEntities(r.outputItem)).filter(name => !itemKeyOf(name));
    if (unknown.length) {
      warnings.push(`${input} ${method}s into unknown ${unknown.join(', ')}; skipped its ${method} yield`);
      continue;
    }
    for (const row of rows) {
      const outputKey = itemKeyOf(row.outputItem);
      outputs.set(outputKey, (outputs.get(outputKey) || 0) + (toInt(row.outputQty) || 0));
    }
    const list = [...outputs].map(([output, quantity]) => ({ output, quantity, method }));
    const itemKey = itemKeyOf(input);
    const gunRef = gunLevelByName.get(nameKey(input));
    if (itemKey) items.get(itemKey).recycling.push(...list);
    else if (gunRef) gunLevel(gunRef.gunKey, gunRef.level).recycling.push(...list);
  }

  // What items are needed for: workshop upgrades and quests.
  const addUse = (name, use) => {
    const key = itemKeyOf(name);
    if (!key) return;
    const uses = items.get(key).uses;
    const same = uses.find(u => u.kind === use.kind && u.name === use.name && u.level === use.level);
    if (same) same.quantity += use.quantity;
    else uses.push(use);
  };
  for (const row of sources.workshopUpgrades) {
    const quantity = toInt(row.qty);
    if (!quantity) continue;
    addUse(row.itemName, {
      kind: 'workshop', name: decodeEntities(row.station).trim(), level: toInt(row.stationLevel), quantity
    });
  }
  for (const row of sources.questItems) {
    const quantity = toInt(row.qty);
    if (row.context !== 'require' || !quantity) continue;
    addUse(row.itemName, { kind: 'quest', name: decodeEntities(row.page).trim(), level: null, quantity });
  }

  // Gun levels' sell values: arctracker by level name, else the infobox.
  for (const [gunKey, gun] of guns) {
    const levelCount = Math.max(gun.sellPrices.length, ...gun.levels.keys(), 1);
    for (let level = 1; level <= levelCount; level++) {
      const entry = gunLevel(gunKey, level);
      const levelName = levelCount === 1 ? gun.name : `${gun.name} ${Object.keys(ROMAN)[level - 1]}`;
      const trackerItem = tracker.get(nameKey(levelName)) ||
        (level === 1 ? tracker.get(nameKey(`${gun.name} I`)) || tracker.get(gunKey) : null);
      const wikiValue = gun.sellPrices[level - 1] ?? null;
      const trackerValue = Number.isInteger(trackerItem?.value) ? trackerItem.value : null;
      if (wikiValue !== null && trackerValue !== null && wikiValue !== trackerValue) {
        conflicts.push(`${levelName}: sell value wiki ${wikiValue}, arctracker ${trackerValue} (used arctracker)`);
      }
      entry.sell_value = trackerValue ?? wikiValue;
    }
  }

  // A missing in-raid row on the wiki is silence, not a no, so either
  // source listing in-raid crafting marks the recipe craftable in a raid.
  for (const [key, item] of items) {
    if (!item.recipe) continue;
    const trackerItem = tracker.get(key);
    const theirs = [].concat(trackerItem?.craftBench ?? []).includes('in_raid');
    const ours = Boolean(item.recipe.craftable_in_raid);
    if (trackerItem?.craftBench && theirs !== ours) item.recipe.inRaidSource = ours ? 'the wiki' : 'arctracker';
    if (theirs) item.recipe.craftable_in_raid = 1;
  }

  conflicts.push(...crossCheckRecipes(items, guns, sources.trackerItems || []));
  return { items, guns, skipped, warnings, conflicts };
}

// Recipe, station, and recycling disagreements with arctracker, for review only.
function crossCheckRecipes(items, guns, trackerItems) {
  const nameById = new Map(trackerItems.map(i => [i.id, nameKey(i.name?.en ?? i.name)]));
  const format = map => [...map].sort().map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing';
  const fromTracker = obj => new Map(Object.entries(obj || {}).map(([id, qty]) => [nameById.get(id) ?? id, qty]));
  const fromOurs = (entries, names) => new Map(entries.map(([key, qty]) => [names(key), qty]));
  const same = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
  const nameOf = key => nameKey(items.get(key)?.name ?? key);
  const found = [];
  const compare = (label, ours, theirs) => {
    if (theirs.size && !same(ours, theirs)) found.push(`${label}: wiki ${format(ours)}, arctracker ${format(theirs)} (used wiki)`);
  };
  const byName = new Map(trackerItems.map(i => [nameKey(i.name?.en ?? i.name), i]));
  const compareYields = (label, recycling, theirs) => {
    for (const method of ['recycle', 'salvage']) {
      const ours = fromOurs(recycling.filter(r => r.method === method).map(r => [r.output, r.quantity]), nameOf);
      compare(`${label} ${method}`, ours, fromTracker(method === 'recycle' ? theirs.recyclesInto : theirs.salvagesInto));
    }
  };
  const compareStation = (label, craft, theirs) => {
    const theirLevel = theirs.stationLevelRequired;
    if (craft.craft_station_level && Number.isInteger(theirLevel) && craft.craft_station_level !== theirLevel) {
      found.push(`${label} station level: wiki ${craft.craft_station} ${craft.craft_station_level}, arctracker ${theirLevel} (used wiki)`);
    }
  };
  for (const item of items.values()) {
    const theirs = byName.get(nameKey(item.name));
    if (!theirs) continue;
    if (item.recipe) {
      compare(`${item.name} recipe`, fromOurs([...item.recipe.materials], nameOf), fromTracker(theirs.recipe));
      compareStation(item.name, item.recipe, theirs);
      if (item.recipe.inRaidSource) {
        found.push(`${item.name} in-raid crafting: only ${item.recipe.inRaidSource} lists it (used yes)`);
      }
    }
    compareYields(item.name, item.recycling, theirs);
  }
  for (const gun of guns.values()) {
    for (const entry of gun.levels.values()) {
      const levelName = gun.levels.size === 1 ? gun.name : `${gun.name} ${Object.keys(ROMAN)[entry.level - 1]}`;
      const theirs = byName.get(nameKey(levelName)) || (entry.level === 1 ? byName.get(nameKey(`${gun.name} I`)) : null);
      if (!theirs) continue;
      if (entry.craft) {
        compare(`${levelName} recipe`, fromOurs([...entry.craft.materials], nameOf),
          fromTracker(entry.level === 1 ? theirs.recipe : theirs.upgradeCost));
        if (entry.level === 1) compareStation(levelName, entry.craft, theirs);
      }
      compareYields(levelName, entry.recycling, theirs);
    }
  }
  return found;
}

// === Applying game data to a database ===

// Replace an owner's rows in a child table when they differ; returns whether
// anything changed.
function syncRows(database, table, ownerColumn, ownerId, columns, desired) {
  const current = database.prepare(
    `SELECT ${columns.join(', ')} FROM ${table} WHERE ${ownerColumn} = ?`
  ).all(ownerId).map(row => JSON.stringify(columns.map(c => row[c])));
  const wanted = desired.map(row => JSON.stringify(columns.map(c => row[c] ?? null)));
  if (JSON.stringify(current.sort()) === JSON.stringify([...wanted].sort())) return false;
  database.prepare(`DELETE FROM ${table} WHERE ${ownerColumn} = ?`).run(ownerId);
  const insert = database.prepare(
    `INSERT INTO ${table} (${ownerColumn}, ${columns.join(', ')}) VALUES (?, ${columns.map(() => '?').join(', ')})`
  );
  for (const row of desired) insert.run(ownerId, ...columns.map(c => row[c] ?? null));
  return true;
}

// Set the given columns on a row when any differs; returns whether it did.
function syncColumns(database, table, row, values) {
  const changed = Object.keys(values).filter(c => row[c] !== values[c]);
  if (!changed.length) return false;
  database.prepare(`UPDATE ${table} SET ${changed.map(c => `${c} = ?`).join(', ')} WHERE id = ?`)
    .run(...changed.map(c => values[c]), row.id);
  return true;
}

const CRAFT_COLUMNS = ['output_quantity', 'craft_station', 'craft_station_level', 'craftable_in_raid', 'blueprint_required'];

function craftValues(craft, columns = CRAFT_COLUMNS) {
  const values = {
    output_quantity: craft?.output_quantity ?? 1,
    craft_station: craft?.craft_station ?? null,
    craft_station_level: craft?.craft_station_level ?? null,
    craftable_in_raid: craft?.craftable_in_raid ?? 0,
    blueprint_required: craft?.blueprint_required ?? 0
  };
  return Object.fromEntries(columns.map(c => [c, values[c]]));
}

/**
 * Write built game data into a database whose schema db/database.js init()
 * has brought up to date. Runs in one transaction; dryRun rolls it back.
 * @returns {object} counts and names of what changed
 */
function applyGameData(database, data, { dryRun = false } = {}) {
  const summary = {
    itemsAdded: [], itemsUpdated: [], itemsFlagged: [], itemsSkipped: [],
    recipesChanged: 0, recyclingChanged: 0, usesChanged: 0,
    gunsAdded: [], gunsUpdated: [], gunsFlagged: [], gunLevelsAdded: 0,
    gunRecipesChanged: 0, gunRecyclingChanged: 0, warnings: []
  };
  database.exec('BEGIN');
  try {
    const existing = new Map(database.prepare('SELECT * FROM items').all().map(row => [nameKey(row.name), row]));
    const insertItem = database.prepare(
      'INSERT INTO items (name, stack_size, category_id, rarity_id, sell_value) VALUES (?, ?, ?, ?, ?)'
    );
    const idByKey = new Map();
    const matched = new Set();
    for (const [key, item] of data.items) {
      const row = existing.get(key) || existing.get(nameKey(item.page));
      if (row && !matched.has(row.id)) {
        matched.add(row.id);
        const values = {
          name: item.name,
          stack_size: item.stack_size ?? row.stack_size,
          category_id: item.category_id,
          rarity_id: item.rarity_id,
          sell_value: item.sell_value,
          removed: 0
        };
        if (syncColumns(database, 'items', row, values)) summary.itemsUpdated.push(item.name);
        idByKey.set(key, row.id);
      } else if (item.stack_size === null) {
        summary.itemsSkipped.push(item.name);
      } else {
        const result = insertItem.run(item.name, item.stack_size, item.category_id, item.rarity_id, item.sell_value);
        idByKey.set(key, Number(result.lastInsertRowid));
        summary.itemsAdded.push(item.name);
      }
    }
    for (const [key, row] of existing) {
      if (!matched.has(row.id) && !data.skipped.has(key) && !row.removed) {
        database.prepare('UPDATE items SET removed = 1 WHERE id = ?').run(row.id);
        summary.itemsFlagged.push(row.name);
      }
    }

    // Recipe materials and yields by item ID, or null when one names an item
    // this run couldn't add, so nothing is written half complete.
    const resolve = (owner, entries, toRow) => {
      const missing = entries.filter(([key]) => !idByKey.has(key));
      if (!missing.length) return entries.map(([key, ...rest]) => toRow(idByKey.get(key), ...rest));
      summary.warnings.push(`${owner} needs ${missing.map(([key]) => data.items.get(key)?.name ?? key).join(', ')}, which wasn't added; left as it was`);
      return null;
    };
    const recipeRows = (owner, craft, column) => resolve(owner, craft ? [...craft.materials] : [],
      (id, quantity) => ({ [column]: id, quantity }));
    const yieldRows = (owner, recycling) => resolve(owner, recycling.map(r => [r.output, r.quantity, r.method]),
      (id, quantity, method) => ({ output_item_id: id, quantity, method }));

    // Recipes, recycling, and uses of every imported item, replaced to match.
    const items = new Map(database.prepare('SELECT * FROM items').all().map(row => [row.id, row]));
    for (const [key, item] of data.items) {
      const id = idByKey.get(key);
      if (!id) continue;
      const materials = recipeRows(item.name, item.recipe, 'material_id');
      if (materials) {
        const recipeChanged = syncRows(database, 'recipes', 'item_id', id, ['material_id', 'quantity'], materials);
        const detailsChanged = syncColumns(database, 'items', items.get(id), craftValues(item.recipe));
        if (recipeChanged || detailsChanged) summary.recipesChanged++;
      }
      const recycling = yieldRows(item.name, item.recycling);
      if (recycling && syncRows(database, 'item_recycling', 'item_id', id, ['output_item_id', 'quantity', 'method'], recycling)) {
        summary.recyclingChanged++;
      }
      if (syncRows(database, 'item_uses', 'item_id', id, ['kind', 'name', 'level', 'quantity'], item.uses)) {
        summary.usesChanged++;
      }
    }

    // Guns and their levels.
    const existingGuns = new Map(database.prepare('SELECT * FROM guns').all().map(row => [nameKey(row.name), row]));
    for (const [key, gun] of data.guns) {
      let row = existingGuns.get(key);
      if (row) {
        if (syncColumns(database, 'guns', row, { name: gun.name, rarity_id: gun.rarity_id, removed: 0 })) {
          summary.gunsUpdated.push(gun.name);
        }
      } else {
        const result = database.prepare('INSERT INTO guns (name, rarity_id) VALUES (?, ?)').run(gun.name, gun.rarity_id);
        row = { id: Number(result.lastInsertRowid) };
        summary.gunsAdded.push(gun.name);
      }
      for (const entry of gun.levels.values()) {
        let levelRow = database.prepare('SELECT * FROM gun_levels WHERE gun_id = ? AND level = ?').get(row.id, entry.level);
        if (!levelRow) {
          const result = database.prepare('INSERT INTO gun_levels (gun_id, level) VALUES (?, ?)').run(row.id, entry.level);
          levelRow = database.prepare('SELECT * FROM gun_levels WHERE id = ?').get(Number(result.lastInsertRowid));
          summary.gunLevelsAdded++;
        }
        const owner = `${gun.name} level ${entry.level}`;
        const materials = recipeRows(owner, entry.craft, 'material_item_id');
        if (materials) {
          const recipeChanged = syncRows(database, 'gun_level_recipes', 'gun_level_id', levelRow.id, ['material_item_id', 'quantity'], materials);
          const details = { sell_value: entry.sell_value, ...craftValues(entry.craft, ['craft_station', 'craft_station_level', 'blueprint_required']) };
          const detailsChanged = syncColumns(database, 'gun_levels', levelRow, details);
          if (recipeChanged || detailsChanged) summary.gunRecipesChanged++;
        }
        const recycling = yieldRows(owner, entry.recycling);
        if (recycling && syncRows(database, 'gun_level_recycling', 'gun_level_id', levelRow.id, ['output_item_id', 'quantity', 'method'], recycling)) {
          summary.gunRecyclingChanged++;
        }
      }
    }
    for (const [key, row] of existingGuns) {
      if (!data.guns.has(key) && !row.removed) {
        database.prepare('UPDATE guns SET removed = 1 WHERE id = ?').run(row.id);
        summary.gunsFlagged.push(row.name);
      }
    }
    database.prepare(`
      INSERT INTO meta (key, value) VALUES ('game_data_checked_at', ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value
    `).run(new Date().toISOString());
    database.exec(dryRun ? 'ROLLBACK' : 'COMMIT');
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
  return summary;
}

// === Fetching, with a polite delay and a cache ===

let lastRequestAt = 0;
const usedCacheFiles = new Set();

async function politeFetch(url, delayMs) {
  const wait = lastRequestAt + delayMs - Date.now();
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(60_000)
  });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return response;
}

async function fetchJson(url, options) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const file = path.join(CACHE_DIR, `${crypto.createHash('sha256').update(url).digest('hex').slice(0, 20)}.json`);
  usedCacheFiles.add(file);
  if (!options.refresh && fs.existsSync(file) &&
      (options.offline || Date.now() - fs.statSync(file).mtimeMs < CACHE_MAX_AGE_MS)) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  if (options.offline) throw new Error(`--offline: no cached copy of ${url}`);
  const data = await (await politeFetch(url, REQUEST_DELAY_MS)).json();
  if (data.error) throw new Error(`${url} answered ${data.error.code}: ${data.error.info}`);
  fs.writeFileSync(file, JSON.stringify(data));
  return data;
}

function wikiUrl(params) {
  return `${WIKI_API}?${new URLSearchParams({ format: 'json', ...params })}`;
}

async function cargoQuery(table, fields, options, where) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const params = { action: 'cargoquery', tables: table, fields, limit: '500', offset: String(offset) };
    if (where) params.where = where;
    const page = (await fetchJson(wikiUrl(params), options)).cargoquery.map(r => r.title);
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}

async function fetchSources(options) {
  const wikiItems = await cargoQuery('items', '_pageName=page,name,rarity,type,stacksize,sellprice,image', options);
  if (wikiItems.length < MIN_WIKI_ITEMS) {
    throw new Error(`The wiki listed only ${wikiItems.length} items; refusing to import`);
  }
  const crafting = await cargoQuery('crafting',
    '_pageName=page,resultItem,resultQty,ingredients,requireBlueprint,requireStation,requireSkill', options);
  const recycling = await cargoQuery('recycling', 'recipeType,inputItem,outputItem,outputQty', options);
  const workshopUpgrades = await cargoQuery('workshopUpgrades', 'station,stationLevel,itemName,qty', options);
  const questItems = await cargoQuery('questItems', '_pageName=page,context,itemName,qty', options, 'context="require"');
  const embedded = await fetchJson(wikiUrl({
    action: 'query', list: 'embeddedin', eititle: 'Template:Infobox weapon', einamespace: '0', eilimit: '500', formatversion: '2'
  }), options);
  const titles = embedded.query.embeddedin.map(p => p.title).sort();
  const weaponPages = [];
  for (let i = 0; i < titles.length; i += 50) {
    const batch = await fetchJson(wikiUrl({
      action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', formatversion: '2',
      titles: titles.slice(i, i + 50).join('|')
    }), options);
    for (const page of batch.query.pages) {
      weaponPages.push({ title: page.title, content: page.revisions?.[0]?.slots?.main?.content ?? '' });
    }
  }
  const trackerItems = (await fetchJson(TRACKER_ITEMS, options)).items;
  return { wikiItems, crafting, recycling, workshopUpgrades, questItems, weaponPages, trackerItems };
}

// Download wiki images for imported items and guns that lack a usable one.
// An item's file takes the wiki image's name, which several items can share
// (every blueprint has the same image); a gun's takes the gun's name.
async function syncImages(database, data, options) {
  const imageFileExists = filename =>
    fs.existsSync(path.join(RELEASE_IMAGES_DIR, filename)) || fs.existsSync(path.join(IMAGES_DIR, filename));
  const fileExists = imagePath => imagePath && imageFileExists(path.basename(imagePath));
  const wanted = [];
  for (const [table, records] of [['items', data.items], ['guns', data.guns]]) {
    for (const record of records.values()) {
      if (!record.image) continue;
      const row = database.prepare(`SELECT id, image_path FROM ${table} WHERE name = ?`).get(record.name);
      const base = table === 'guns' ? record.name : record.image.replace(/\.[a-z]+$/i, '');
      if (row && !fileExists(row.image_path)) wanted.push({ table, id: row.id, file: record.image, slug: slugify(base) });
    }
  }
  const files = [...new Set(wanted.map(w => w.file))];
  const thumbs = new Map();
  for (let i = 0; i < files.length; i += 50) {
    const info = await fetchJson(wikiUrl({
      action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: String(IMAGE_WIDTH), formatversion: '2',
      titles: files.slice(i, i + 50).map(f => `File:${f}`).join('|')
    }), options);
    const normalized = new Map((info.query.normalized || []).map(n => [n.to, n.from]));
    for (const page of info.query.pages) {
      const url = page.imageinfo?.[0]?.thumburl;
      const asked = (normalized.get(page.title) || page.title).replace(/^File:/, '');
      if (url) thumbs.set(asked, url);
    }
  }
  let downloaded = 0;
  const missing = [];
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  for (const { table, id, file, slug } of wanted) {
    const url = thumbs.get(file);
    if (!url) { missing.push(file); continue; }
    const extension = (url.match(/\.(webp|png|jpe?g|gif)$/i)?.[1] || 'webp').toLowerCase();
    const filename = `${slug}.${extension}`;
    if (!imageFileExists(filename)) {
      const response = await politeFetch(url, IMAGE_DELAY_MS);
      fs.writeFileSync(path.join(IMAGES_DIR, filename), Buffer.from(await response.arrayBuffer()));
      downloaded++;
    }
    database.prepare(`UPDATE ${table} SET image_path = ? WHERE id = ?`).run(`/images/items/${filename}`, id);
  }
  return { linked: wanted.length - missing.length, downloaded, missing: [...new Set(missing)] };
}

// Drop cached responses this run didn't use, so the cache stays bounded.
function pruneCache() {
  if (!fs.existsSync(CACHE_DIR)) return;
  for (const name of fs.readdirSync(CACHE_DIR)) {
    const file = path.join(CACHE_DIR, name);
    if (!usedCacheFiles.has(file)) fs.rmSync(file, { force: true });
  }
}

function printList(label, names) {
  console.log(`${label}: ${names.length}`);
  if (names.length) console.log(`  ${names.join(', ')}`);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const known = ['--dry-run', '--refresh', '--offline', '--no-images'];
  const unknown = [...args].filter(a => !known.includes(a));
  if (unknown.length) {
    console.error(`Unknown option ${unknown.join(', ')}; use ${known.join(', ')}`);
    process.exit(2);
  }
  const options = { refresh: args.has('--refresh'), offline: args.has('--offline') };
  const dryRun = args.has('--dry-run');

  const sources = await fetchSources(options);
  const data = buildGameData(sources);
  const db = require('../db/database');
  db.init();
  console.log(`Database: ${db.db.prepare('PRAGMA database_list').get().file}${dryRun ? ' (dry run)' : ''}`);
  const summary = applyGameData(db.db, data, { dryRun });

  printList('Items added', summary.itemsAdded);
  console.log(`Items updated: ${summary.itemsUpdated.length}`);
  printList('Items flagged removed', summary.itemsFlagged);
  printList('New items skipped for lack of a stack size', summary.itemsSkipped);
  console.log(`Item recipes changed: ${summary.recipesChanged}`);
  console.log(`Item recycling yields changed: ${summary.recyclingChanged}`);
  console.log(`Item uses changed: ${summary.usesChanged}`);
  printList('Guns added', summary.gunsAdded);
  printList('Guns updated', summary.gunsUpdated);
  printList('Guns flagged removed', summary.gunsFlagged);
  console.log(`Gun levels added: ${summary.gunLevelsAdded}`);
  console.log(`Gun level recipes changed: ${summary.gunRecipesChanged}`);
  console.log(`Gun level recycling yields changed: ${summary.gunRecyclingChanged}`);
  if (data.conflicts.length) {
    console.log(`\nSource disagreements (${data.conflicts.length}):`);
    for (const line of data.conflicts) console.log(`  - ${line}`);
  }
  const warnings = [...data.warnings, ...summary.warnings];
  if (warnings.length) {
    console.log(`\nWarnings (${warnings.length}):`);
    for (const line of warnings) console.log(`  - ${line}`);
  }
  if (options.offline && !args.has('--no-images')) {
    console.log('\nSkipped images: finding them needs the wiki.');
  } else if (!dryRun && !args.has('--no-images')) {
    const images = await syncImages(db.db, data, options);
    console.log(`\nImages linked: ${images.linked}, downloaded: ${images.downloaded}`);
    if (images.missing.length) console.log(`  No wiki image found for: ${images.missing.join(', ')}`);
  }
  if (!options.offline) pruneCache();
  db.db.close();
}

if (require.main === module) {
  main().catch(err => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = {
  CATEGORY_BY_TYPE,
  applyGameData,
  buildGameData,
  decodeEntities,
  nameKey,
  parseIngredients,
  parseInfobox,
  parseStations
};
