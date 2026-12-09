const express = require('express');
const path = require('path');
const db = require('./db/database');
const itemsRouter = require('./routes/items');
const stashRouter = require('./routes/stash');
const gunsRouter = require('./routes/guns');

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || 'localhost';

// View engine setup
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Middleware
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Routes
app.get('/', (req, res) => {
  const items = db.getAllItems();
  const guns = db.getAllGuns();
  res.render('index', { items, guns });
});

app.use('/items', itemsRouter);
app.use('/stash', stashRouter);
app.use('/guns', gunsRouter);

db.init();

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Server running at http://${HOST}:${PORT}`);
  });
}

module.exports = app;
