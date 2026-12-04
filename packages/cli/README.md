# quarto-wizard

Install, update and remove Quarto extensions from the command line.
It is the command-line companion of the [Quarto Wizard](https://m.canouil.dev/quarto-wizard/) extension for Visual Studio Code and Positron, and it shares the same core.

It needs Node 24 or newer.

## Usage

Run it without installing it:

```bash
npx quarto-wizard@4 --help
```

Or install it once, which gives you two commands, `quarto-wizard` and its short form `qw`:

```bash
npm install --global quarto-wizard
qw --help
```

Use `npx quarto-wizard`, not `npx qw`, because `qw` is the name of another npm package.

## Licence

MIT.
Report bugs and ask questions on [GitHub](https://github.com/mcanouil/quarto-wizard/issues).
