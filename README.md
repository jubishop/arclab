# ARC Lab

A web app for the game ARC Raiders: it tracks items, crafting recipes, and gun
upgrades, and its stash planner works out whether to carry crafted items or
the materials that make them, whichever takes fewer inventory slots.

## Features

- Every item with its category, rarity, stack size, image, and recipe, plus
  the items that use it as a material.
- Guns with each upgrade level's recipe.
- **Stash planner:** pick the items you want and how many stacks; it saves
  the list and shows the smallest stash that covers it.
- Create, edit, and delete items and recipes.

Express 5 serves EJS pages from a SQLite database through Node's built-in
`node:sqlite`. Item data comes from the
[ARC Raiders Wiki](https://arcraiders.wiki/), under CC BY-SA 4.0, and
[arctracker.io](https://arctracker.io/).

## Development

```sh
bin/setup      # tools, Git hooks, search index, and npm dependencies
npm start      # http://localhost:3000
bin/check      # repository checks
```

The [development workflow](docs/development-workflow.md) covers checks and
runtime versions, and [deployment](docs/deployment.md) covers the live site
at https://arclab.jubishop.com.
