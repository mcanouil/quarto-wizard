
## Install the command-line tool

A pre-release of the command-line tool is not on npm.
It needs Node.js 24.14 or later, and it installs the `quarto-wizard` and `qw` commands from the tarball of this release.

```bash
gh release download "${WIZARD_VERSION}" --repo ${REPO} --pattern "quarto-wizard-${WIZARD_VERSION}.tgz"
gh attestation verify "quarto-wizard-${WIZARD_VERSION}.tgz" --repo ${REPO}
npm install --global "./quarto-wizard-${WIZARD_VERSION}.tgz"
qw --help
```
