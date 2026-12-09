const express = require('express');
const router = express.Router();
const db = require('../db/database');

router.get('/:id', (req, res) => {
  const gun = db.getGunById(parseInt(req.params.id));
  if (!gun) {
    return res.status(404).render('error', { title: 'Not found', message: 'No gun has that ID.' });
  }
  const levelRecipes = {};
  const levelRecycling = {};
  for (const level of gun.levels) {
    levelRecipes[level.level] = db.getGunLevelRecipe(gun.id, level.level);
    levelRecycling[level.level] = db.getGunLevelRecycling(gun.id, level.level);
  }
  res.render('guns/show', { title: gun.name, section: 'items', gun, levelRecipes, levelRecycling });
});

module.exports = router;
