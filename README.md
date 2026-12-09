# arcmoon-lsp

Language server for ArcMoon (`.arcm` files): errors, completions, hover, go to definition, rename, formatting and colors. Works in Zed, VS Code, Neovim and Vim.

## Install

```sh
npm install -g arcmoon-lsp
arcmoon-lsp init        # sets up your editor
```

Editors run `arcmoon-lsp --stdio`. Needs Node 22.12 or newer.

## What it does

- Errors: syntax, unknown tags, imports, refs, JS rules, missing files. Quick fixes for common ones.
- Completions and hover for tags, props, components, CSS and JavaScript. Type `!` in an empty file for a ready HTML page.
- Go to definition, find references, rename (components and tags with their `[end:name]`).
- Format Document with [arcmoon-format](https://www.npmjs.com/package/arcmoon-format), using your `.arcmoon-format.json`.
- Colors, outline, folding and matching `[end]`.

## License

MIT
