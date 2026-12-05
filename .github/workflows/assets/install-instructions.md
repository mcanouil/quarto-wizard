## Install from GitHub Release

For detailed installation instructions, see the [Installation Guide](${DOCS_URL}/getting-started/installation.html).

```powershell
gh release download "${WIZARD_VERSION}" --repo ${REPO} --pattern "*.vsix"
gh attestation verify "quarto-wizard-${WIZARD_VERSION}.vsix" --repo ${REPO}

# VS Code
code --install-extension "quarto-wizard-${WIZARD_VERSION}.vsix"
# Positron
positron --install-extension "quarto-wizard-${WIZARD_VERSION}.vsix"
```

## Install the command-line tool

The command-line tool needs Node.js 24 or later.
It installs the `quarto-wizard` and `qw` commands.

```bash
npm install --global "quarto-wizard@${WIZARD_VERSION}"
qw --help
```

To run it once without an installation:

```bash
npx "quarto-wizard@${WIZARD_VERSION}" --help
```
