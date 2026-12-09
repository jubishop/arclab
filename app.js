const express = require('express');
const path = require('path');
const db = require('./db/database');
const itemsRouter = require('./routes/items');
const stashRouter = require('./routes/stash');
const gunsRouter = require('./routes/guns');

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || 'localhost';

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.disable('x-powered-by');

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
// Item images the server's weekly import downloaded after this release.
if (process.env.ARCLAB_IMAGES_DIR) {
  app.use('/images/items', express.static(process.env.ARCLAB_IMAGES_DIR));
}

// Every view reads these: the page title and the nav section to highlight.
app.use((req, res, next) => {
  res.locals.title = null;
  res.locals.section = null;
  // The weekly import refreshes the data; two missed runs mark it stale.
  const checkedAt = db.getGameDataCheckedAt();
  res.locals.gameData = checkedAt && {
    checked: checkedAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' }),
    stale: Date.now() - checkedAt.getTime() > 15 * 24 * 60 * 60 * 1000
  };
  next();
});

app.get('/', (req, res) => {
  res.render('index', { items: db.getAllItems(), guns: db.getAllGuns(), section: 'items' });
});

app.use('/items', itemsRouter);
app.use('/stash', stashRouter);
app.use('/guns', gunsRouter);

app.use((req, res) => {
  res.status(404).render('error', { title: 'Not found', message: "That page doesn't exist." });
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).render('error', { title: 'Something went wrong', message: err.message });
});

db.init();

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Server running at http://${HOST}:${PORT}`);
  });
}

module.exports = app;
