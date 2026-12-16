# Changelog

## Unreleased

### Breaking Changes

- feat: Resolve every update to the latest GitHub tag, the highest version among the releases and tags, and never to a lower version. In `@quarto-wizard/core`, `checkForUpdates()` takes `projectDirs`, checks GitHub when a token is set and returns its failures, while `crossSource` and `getLatestRelease()` are removed. (#476)
- feat: Install the highest semantic version among the releases and tags of `owner/repo`, and no longer the release that GitHub marks as latest. Tag names that are not versions are ignored, and a repository that has only prereleases installs its default branch. (#476)
- refactor: Return an `UpdateCheckResult` object from `checkForUpdates()` in `@quarto-wizard/core`, with `updates`, `repositoryFailures`, `extensionFailures` and `checkFailure`, in place of an array of updates. Each `UpdateInfo` now also carries `projectDir`, `latestRef`, `refKind` and `checkedOn`. (#476)
- refactor: Remove the `projectDir` and `crossSource` options of `update()` and `applyUpdates()` in `@quarto-wizard/core`. Both now take `projectDirs`, and each update installs in the project directory that its `UpdateInfo` names. (#476)
- feat: Remove the `quartoWizard.update.crossSource` setting. Every update now installs the latest GitHub tag, so the setting had no effect. (#477)
- refactor: Remove the folder variants of the install and template commands, `quartoWizard.extensionsInstalled.install` and `quartoWizard.extensionsInstalled.useTemplate`. The main commands, `quartoWizard.installExtension` and `quartoWizard.useTemplate`, now accept a tree item. (#478)
- feat: Remove the `quartoWizard.autoProjectDetection` setting. Quarto Wizard now detects every project down to two folder levels, and `.quartoignore` matches start hidden. (#521)
- feat: Record where an extension came from in `.quarto-source.yml`, the Quarto 2 format, and stop writing `source` and `source-type` into `_extension.yml`. Records written by Quarto Wizard 3 are still read. (#532)
- refactor: Make `InstallOptions.force` in `@quarto-wizard/core` replace a locally edited copy and reinstall the same version, as replacing an installed copy no longer needs it. A 3.x caller that passes `force: true` now skips the local-edit protection. (#532)
- refactor: Remove `sourceDisplay` from `InstallOptions` and `UseOptions` in `@quarto-wizard/core`, and remove `updateManifestSource()` and `installSingleExtension()`. Set the recorded source with `InstallOptions.recordSource`. (#532)
- refactor: Add `record` and `recordStatus` to `InstalledExtension`, `edits` to the `UpdateResult.skipped` entries, `unchanged` and `replacedUntracked` to `InstallResult`, `replaceSameVersion` to `InstallOptions`, and `LocalEditsError` in `@quarto-wizard/core`. (#532)
- refactor: Add the update source to `@quarto-wizard/core`: `InstallTrack` (`tag`, `branch` or `commit`), `recordedTrack()`, `track` in `InstallOptions` and `UseOptions`, `InstallTarget`, `reinstallTarget()` and `planSourceChange()`. `UpdateInfo.target` replaces `UpdateInfo.source`, a resolved `commitSha` is now the full commit, and `DownloadResult` has `fromTag`. (#533)
- refactor: Make `checkForUpdates()` in `@quarto-wizard/core` check GitHub first in `auto` mode, with the registry as a fallback when GitHub refuses. `fallbackReason` names why GitHub refused, and the `registry-unavailable` kind of `UpdateCheckFailure` is removed. (#539)
- refactor: Remove the `defaultBranch` and `latestCommit` options of `ResolveVersionOptions` and `DownloadOptions` in `@quarto-wizard/core`. `resolveVersion()` now reads the head of the default branch from GitHub itself. (#540)
- feat: Require VS Code 1.109 or later. (#552)
- feat: Keep an extension installed from a commit on that commit. Update no longer offers it a version, and Change Update Source moves it to the latest tag or the default branch. (#552)
- feat: Record the update source and the installed commit under the `quarto-wizard` key of `.quarto-source.yml`, which the Quarto 2 specification sets aside for Quarto Wizard. (#552)
- feat: Read `QUARTO_WIZARD_TOKEN` first, then `GH_TOKEN`, then `GITHUB_TOKEN`. `GITHUB_TOKEN` no longer takes precedence. (#554)
- refactor: Require `./`, `../` or an absolute path for a local source in `parseInstallSource()` of `@quarto-wizard/core`, which no longer checks the file system and rejects a bare name such as `lightbox`. The new `resolveInstallSource()` resolves a bare name through the registry. (#558)
- refactor: Remove the proxy module from `@quarto-wizard/core`: `proxyFetch()`, `clearProxyAgentCache()`, `getProxyConfig()`, `shouldBypassProxy()`, `getProxyForUrl()`, `ProxyConfig` and `ProxyFetchOptions`. Core now calls the global `fetch`, so a library consumer sets its own proxy, for example with `http.setGlobalProxyFromEnv()`. (#581)
- feat: Require Node.js 24.14 or later for the command-line tool, which reads the proxy variables through Node.js. A lowercase proxy variable such as `https_proxy` now takes precedence over its uppercase form. (#581)
- feat: Follow the proxy configuration of the editor in the extension. With `http.proxySupport` set to `off`, the extension no longer reads the proxy variables. (#581)
- refactor: Keep `owner/repo` only in `RepositoryFailure` of `@quarto-wizard/core`, and report an unreadable manifest or an ambiguous target in the new `extensionFailures` list, with one `ExtensionFailure` for each project. In the JSON output of `quarto-wizard update`, each `unchecked` entry now has a `kind` and the fields `repository`, `extension` and `directory`. (#582)
- refactor: Remove the `extension` option of `downloadArchive()` in `@quarto-wizard/core`, which now names the file from its content and takes a `maxSize` option, 200 MB by default. (#590)
- refactor: Remove `auth` from `RegistryOptions` in `@quarto-wizard/core`, so `fetchRegistry()`, `search()`, `listAvailable()`, `getExtension()`, `getExtensionsByOwner()` and `resolveInstallSource()` no longer accept it. `install()`, `use()`, `useBrand()` and `checkForUpdates()` keep their own `auth`. (#597)

### New Features

- feat: Show where the update check looked, in a message at the top of the Extensions Installed view and in the tooltip and details of each extension. Update and Update All now check GitHub when you click them, and install the tag that their messages name. (#477)
- feat: Add a Use Brand link to the welcome message of the Extensions Installed view, next to Install Extensions and Use Template. (#479)
- feat: Add a `cells` schema section for comment-pipe cell options, with completion, hover and diagnostics in executable cells. (#518)
- feat: Add `discoverProjectDirs()` to `@quarto-wizard/core`, which finds Quarto projects and extensions that embed other extensions. (#521)
- feat: Add a Detected Projects view, collapsed by default, to show or hide projects, with the `quartoWizard.projectVisibility` setting to share the choice. Extensions that hold other extensions now appear as projects, and those of an installed parent are read-only. (#526)
- feat: Add `pluralise()` to `@quarto-wizard/core`, which writes a count with the singular or the plural of its noun. (#527)
- feat: Install, use and update extensions from a repository subdirectory, written `owner/repo/subdirectory` as with `quarto add`. (#530)
- feat: Refuse to replace an extension with local changes unless you choose Replace anyway, and leave an extension untouched when the same version is installed again. An update still replaces an extension at the same version. (#532)
- feat: Choose where a GitHub extension updates from, the latest version tag or the default branch. The setting `quartoWizard.install.updateSource` sets the choice for new installs, Update follows the choice saved in the install record, and Change Update Source switches an installed extension. (#533)
- feat: Check updates on GitHub first, with or without a token, so a new tag shows as soon as it is published. When GitHub refuses the check, each extension that the registry lists falls back to the registry, and the others are logged as not checked. (#539)
- feat: Complete, describe and check an extension's options under the top-level key that its schema names in `optionsKey`. (#547)
- feat: Say why Quarto Wizard asks for GitHub sign-in, in the sign-in prompt of VS Code. (#552)
- feat: Open `_quarto.yml` or `_quarto.yaml` when you open the source folder of a local extension in a new window. (#552)
- feat: Keep the whitespace of a snippet as written when you insert it, and show an icon on the Typst preview tab. (#552)
- feat: Show file icons and key hints in the file and project pickers, with one Expand/Collapse toggle. (#552)
- feat: Read the update policy of a project from `.quarto-wizard.yml`, and hide the updates that it skips in the Extensions Installed view and in Update All. (#560)
- feat: Add the `quarto-wizard` command-line tool, also available as `qw`, to install, update and remove extensions from a terminal. (#566)
- feat: Say when the GitHub rate limit resets, when it stops the update check of `quarto-wizard update`. (#567)
- feat: Add `confirmLocalEdits` to `InstallOptions` and `UseOptions` in `@quarto-wizard/core`, with the `EditedExtension` type that it receives. It is called once with every selected extension that has local changes, before any of them is replaced, and without it `LocalEditsError` is thrown as before. (#576)
- feat: Add `extensionIds` to `InstallOptions`, and `validateQuartoVersion` to `UseOptions` and `UpdateOptions`, in `@quarto-wizard/core`. `applyUpdates()` skips an update refused for `quarto-required` with the reason `quarto-version`. (#587)
- feat: Add the `filter` option to `checkForUpdates()` in `@quarto-wizard/core`, and `projectDirs` to `RepositoryFailure` and `UpdateCheckFailure`, which name the projects that each failure or registry fallback concerns.
- feat: Add the `skipFile` argument to `copyDirectory()` and the `extensionsDir` field to `ExtensionInstallPlan` in `@quarto-wizard/core`. (#603)
- feat: Make `writeSourceRecord()` in `@quarto-wizard/core` refuse an empty source, and make `readSourceRecord()` report a record whose `version` is below 1 as unreadable. (#603)
- feat: Create `_extensions/.gitattributes` with `* -text` when an install writes an extension and the file is missing, so Git keeps extension files byte for byte. A line ending change no longer makes every file look edited. (#603)

### Bug Fixes

- fix: Check YAML options and inline attribute values the same way as the Lua validator. The diagnostic codes `schema-enum-invalid`, `schema-range` and `schema-length` are now `schema-enum`, `schema-min` or `schema-max`, and `schema-min-length` or `schema-max-length`. (#482)
- fix: Recognise a full commit of 40 characters as a commit pin. (#494)
- fix: Discover installed extensions in a stable order on every filesystem. An extension installed without an owner keeps its short name. (#499)
- fix: Say that the GitHub rate limit was reached when an install or a use hits it, instead of asking to sign in, and stop retrying the request. (#509)
- fix: Refuse to remove or update an extension by a short name that two owners share, and resolve a short name to the extension installed without an owner first. (#510)
- fix: Install the default branch of a registry extension that has no version tag, and never offer an update to the tag "none". (#511)
- fix: Stop a running download when an install or an update is cancelled, and stop Update All without an error when it is cancelled. (#512)
- fix: Read numeric Typst options in the preview as the Typst filter does, so values such as `-0x10` or `1_000` give the same result as a render. (#513)
- fix: Accept a required attribute or option written with `_` for `-`, through an alias, through a deprecated name, or filled by its default, as the Lua validator does. (#519)
- fix: Check an attribute or a cell option against every extension that declares it, and name the extension when more than one declares it. (#520)
- fix: Use the singular or the plural that a count needs in messages, so "1 extension" and "2 extensions" replace "extension(s)". (#527)
- fix: Keep a Typst preview brand switch or reload that was still compiling when the cursor moved to a place with nothing to preview. The switch was dropped, and the panel kept the other side. (#529)
- fix: Update only the extension an update names when its source holds several, in Update, Update All and Reinstall. (#530)
- fix: Update, reinstall or change the update source of an extension installed without an owner in its own folder, instead of adding a second copy under the owner of its source. (#534)
- fix: Keep the keys of `.quarto-source.yml` that Quarto Wizard does not write when it replaces an extension, so the data of Quarto 2 and other tools survives an update. (#537)
- fix: Install and update the default branch of an extension from the archive GitHub serves for it, so the real default branch is installed and its commit recorded, even when the GitHub API is not available. Quarto Wizard no longer guesses `main`. (#540)
- fix: Report `required`, `uniqueItems`, `enumCaseInsensitive` or `additionalProperties` in a schema file when the value is not `true` or `false`. A `yes` or `no` there is a string in YAML 1.2, and `required: yes` no longer makes a field required. (#543)
- fix: Update tar to version 8, which fixes the advisories on archive extraction. (#552)
- fix: Refuse an extension owner or name that is `.` or `..`, so installing, using or removing an extension cannot write or delete files outside `_extensions`. (#557)
- fix: Refuse to replace an installed extension with its own folder, which deleted the extension and reported success. (#571)
- fix: Refuse a template target folder outside the project, and check the `-C` folder before running a command. (#572)
- fix: Report an extension whose manifest cannot be read when checking for updates, and exit the command-line `update` with 4. (#575)
- fix: Show an error when a template use fails, and when an install or a template use opened from a link fails. Before, both ended without a message. (#578)
- fix: Refuse a brand file that a brand extension declares outside its own folder, so Use Brand cannot copy a file from elsewhere on the computer into the project. (#584)
- fix: Retry a request that cannot connect or that is cut while its answer is read, and name the host and the error code, such as `ENOTFOUND`, in place of a bare "fetch failed". (#584)
- fix: Stop an install from a tar archive when a file cannot be written, instead of installing part of the extension and reporting success. (#584)
- fix: Leave the release notes file and local tool files out of the published extension package. (#585)
- fix: Refuse a link that names a local path in place of a GitHub repository, such as `repo=../x`, so a link installs or uses a template from GitHub only. (#586)
- fix: Show the diagnostics of every open document, and check a document as soon as it opens. Before, a sweep kept the findings of the last document only, and a document showed nothing until its first edit. (#586)
- fix: Check `quarto-required` for every extension that an install or a template use selects, and ask once for a requirement that several extensions share. Before, only the first extension was checked, and Use Template never checked. (#587)
- fix: Time out and cancel a registry or GitHub API request while its body is read. Before, a reply that stalled after its headers hung for ever, and Cancel had no effect. (#590)
- fix: Stop a download only when no data arrives for 60 seconds. Before, any download that took longer than 60 seconds failed, so a large extension could not be installed over a slow connection. (#590)
- fix: Say that the GitHub rate limit was reached when the archive download of an install hits it. Before, the download failed with HTTP 403 and asked to check the connection. (#590)
- fix: Save a downloaded archive so that only its owner can read it, and refuse a download that redirects to a URL that is not https. (#590)
- fix: Send the custom `httpHeaders` of `@quarto-wizard/core` only to the host of a URL source, and drop them on a redirect to another host. Before, they went to GitHub, the registry and every redirect target. (#590)
- fix: Refuse a download larger than 200 MB, and a URL source that serves an HTML page or another file that is not an archive. A URL source is now read as a ZIP or TAR archive from its content, whatever its URL ends with. (#590)
- fix: Count the real size of each ZIP entry as it is extracted, and stop it at the size and compression limits. Before, an entry that declared a false size was inflated whole in memory, so a small archive could use gigabytes of memory. (#590)
- fix: Report a download that cannot be saved to disk as a write error, with the reason. (#590)
- fix: Stop an install or an update that is cancelled after its download, before the extension is extracted or replaced. Before, the extension was still replaced. (#590)
- fix: Read a schema key or a snippet named `__proto__` as an ordinary entry. Before, it replaced the prototype of the map that held it. (#591)
- fix: Report a missing shortcode attribute that the shortcode-level `required` list of a schema names, as the Lua validator does at render. (#591)
- fix: Report a schema keyword whose value has the wrong type, such as `enum: light` or `minLength: 2.5`, and ignore it when checking values. Before, `enum: light` stopped the diagnostics of every document that used the option. (#591)
- fix: Ignore a v1 spelling such as `min`, `pattern-exact` or `max-length` in a v2 schema, as the Lua validator does. Before, the editor enforced a constraint that a render did not. (#591)
- fix: Refuse a YAML alias in a schema file, as the Lua validator does. A small schema file with chained aliases ran the extension host out of memory, and an alias that refers to itself stopped the schema diagnostics. (#591)
- fix: Compare an option value with an array or an object in `enum` or `const` by its content. Before, `const: {a: 1}` refused the value `{a: 1}`. (#591)
- fix: Check `multipleOf`, `uniqueItems`, `propertyNames`, `dependentRequired` and `additionalProperties` in the editor, as the Lua validator does at render. (#591)
- fix: Report a schema `pattern` or `propertyNames` that the Lua validator cannot compile, such as a lookahead or `(a+)+`, and match the others without backtracking. Before, a pattern such as `^(a+)+$` could hold the editor for many seconds on a short value. (#591)
- fix: Accept a schema `$schema` URI that ends with a slash without logging it as an unknown version. (#591)
- fix: Keep the installed copy of an extension when an install or an update over it fails. Before, the copy was deleted first, so a failed copy left no extension. (#592)
- fix: Remove an extension whose manifest cannot be read, and report it when an update check names it. Before, the removal failed and the check stopped with an error. (#592)
- fix: Stop offering the installed tag again as an update when the manifest version of the extension is lower than its tag. (#592)
- fix: Report an install source with an invalid owner or repository name, such as `owner/re po`, as an extension error with a code, instead of an untyped internal error. (#592)
- fix: Check the shape of the extension registry when it is downloaded, and use the cached registry when it is malformed. Before, an entry without a title or an owner was cached and made every search fail until the cache expired. (#592)
- fix: Ignore a `.DS_Store`, `Thumbs.db` or `desktop.ini` file that the operating system adds to an installed extension, so Update no longer skips the extension for local changes. (#592)
- fix: Name an extension whose manifest is at the root of its repository or archive after the repository, or after the archive folder without its version, so each version installs into the same folder. Before, the folder took the name of the archive wrapper, such as `repo-v1.0.0`, and an extension installed that way is still updated in its own folder. (#592)
- fix: Copy the logos and fonts of a brand extension from the folder of its brand file, as Quarto reads them, and report each referenced file that does not exist. Before, a brand file in a subfolder lost its assets without a message. (#592)
- fix: Install a ref that names a branch but looks like a version, such as `owner/repo@v2-dev`, or a tag that looks like a branch, such as `owner/repo@stable`, and a tag that the first pages of the tag list do not reach. The install record states whether the ref is a tag or a branch. (#592)
- fix: Keep checking for updates after a Reinstall of an extension that Quarto Wizard 3 installed at a commit. Before, the Reinstall recorded the commit as a pin, and the update checks stopped without a message. (#592)
- fix: Install from a local folder or archive inside a folder whose name starts with a dot, such as `.dev/myext`, instead of reading it as a GitHub repository. (#593)
- fix: Open only an HTTP or HTTPS address from the repository button of the extension picker, as Open Source already does, so a custom registry cannot open a local file. (#593)
- fix: Ask for confirmation before Remove deletes an extension, as Remove Multiple does. (#593)
- fix: Hide Remove Multiple Extensions from the Command Palette, where it failed with an error, and hide Update All and the Detected Projects commands when no folder is open. (#593)
- fix: Stop the download when Use Template or Use Brand is cancelled, instead of applying the template or brand and reporting success. (#593)
- fix: Say that a folder must be open when an install, template, brand or link command runs in an empty window, and show an error for a link with a missing or invalid repository. Before, these did nothing and said nothing. (#593)
- fix: Say that GitHub refused the token from `QUARTO_WIZARD_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN` when it did, and offer Set Token, instead of a sign-in that the next operation would ignore. Sign In from Use Brand or from a link is now remembered, as it is elsewhere. (#593)
- fix: Update the Extensions Installed view when an extension is added or removed outside Quarto Wizard, for example with `quarto add` or a Git checkout, and clear the update of each extension that Update All installs. Before, the view kept the old list or the old update until a manual Refresh. (#593)
- fix: End an inline code span at its paragraph, as Pandoc does. A lone backtick, as in "Press the ` key", no longer turns the next paragraphs into code, so their attributes are checked again. (#595)
- fix: Accept a line of three dots as the end of the front matter, as Pandoc and Quarto do. Before, completion, hover and checks of the YAML read past it, or found no front matter at all. (#595)
- fix: Skip an escaped shortcode such as `{{{< var name >}}}` in the checks of a document. Quarto shows it as text, so it no longer gets a missing attribute or a type error. (#595)
- fix: Scan a document for attributes, shortcodes and code spans in one pass. A document with many unclosed braces, shortcode openings or code blocks no longer stalls the editor on each edit. (#595)
- fix: Check the attributes, shortcodes and cell options of open documents again when an extension schema changes, as after an install, an update or a removal. Before, their findings stayed as they were until the next edit. (#595)
- fix: Read the shortcode, attribute, cell option and snippet completions of a document, and its checks, from the project that owns it, as YAML completion does. Before, a document in one project got completion and errors from an extension that only another project installs. (#595)
- fix: Compile the Typst preview again after an edit of an imported `.typ` file, and once a missing file such as an image appears. Before, the preview kept the old image or the old error. (#595)
- fix: Give the Typst preview hover a compiler of its own. Before, a hover during a panel compile stopped it, and the panel kept the image from before the edit. (#595)
- fix: Hide the Typst preview code lens and command in an untrusted workspace, and say why the preview cannot run each time you ask for it. Before, a second click did nothing visible. (#595)
- fix: Write the `path` of each extension in the JSON of `qw install` and `qw remove`, and the project label of `qw update -r`, with forward slashes on every platform. Before, Windows wrote backslashes. (#596)
- fix: Read `~\` as the home folder on Windows, and `~` alone as the home folder on every platform, in a local install source. Before, `qw install ~\my-extension` failed as an invalid GitHub name. (#596)
- fix: Leave `.DS_Store`, `Thumbs.db` and `desktop.ini` out of an install and out of its checksums, in any folder and in any case, as the Quarto 2 specification asks. A replace over a record that Quarto Wizard cannot read now writes a clean record. (#603)
- fix: Refuse to install an extension, a template or a brand into a folder inside an installed extension. The next update of that extension would replace those files. (#611)
- fix: Refuse a template folder inside any selected extension in a dry run of `use()` in `@quarto-wizard/core`, as the real run does. A dry run of `install()` now lists every selected extension after the first in `additionalInstalls`. (#612)

### Performance

- perf: Check every project of `qw update -r` in one pass, so each repository is looked up once. Every update check, in the extension and in the command-line tool, now runs at most eight GitHub lookups at a time and stops asking the GitHub API after a rate limit or a rejected token.

### Documentation

- docs: Refresh the Getting Started walkthrough with steps to sign in to GitHub, write with extensions and use a brand, and link each step to its page on the documentation website. (#480)
- docs: List Reinstall Extension, Change Update Source and Insert Snippet in the commands reference. (#585)

### Build System

- build: Publish the Lua reference validator on its own release, tagged `schema-v<version>`. An extension now pins the version of the validator and not the version of the editor extension. (#461)

## 3.6.3 (2026-09-12)

### Documentation

- docs: Fix changelog headings not being properly nested.

## 3.6.2 (2026-09-12)

### Documentation

- docs: Update the homepage URL to the documentation site.
- docs: Enable 'gitlink' linking in changelog.

## 3.6.1 (2026-09-12)

### Bug Fixes

- fix: Activate the extension again. Version 3.6.0 did not start, so no command worked and the extension found no project. (#457)

## 3.6.0 (2026-09-11)

### New Features

- feat: Show the Typst preview in the panel and in a hover at the same time. (#420)
- feat: Preview an inline Typst cell, written as `` `{typst} ...` ``. (#423)
- feat: Show a Typst hover image as a raster of the height the hover displays. A plot whose vector is too long for a data URI now appears in the hover, and the panel still shows the vector. (#443)

### Bug Fixes

- fix: Pin the golden Typst fixtures to `typst-render` 0.22.1, the version they actually reproduce. The old pin named `0.21.0`, but that release's own manifest already carries the document brand feature that shipped in `0.22.0`. (#424)
- fix: Show the diagnostics for a Pandoc attribute that is written between two code fences with the same number of backticks. (#428)
- fix: Offer the panel when a compiled Typst image is too large for a hover. The hover measured the image and not the text it carries, so a large image printed as unreadable markup. (#436)
- fix: Read the options of an output format from the top level of the metadata in the Lua reference validator. The format name is never a metadata key, so `validate_format` collected nothing and passed whatever the document wrote. (#439)
- docs: Point the social card of the documentation website at the image that exists, so a link to the site shows a card. (#441)
- fix: Centre the image in a Typst hover. It sat against the left edge of a box that is wider than the image, because the hover keeps room for its copy button and merges the hovers of several providers into one. (#442)
- fix: Read an inline span carrying the `.typst` class as plain code, the way the block form of that class is read. The span no longer needs the `typst-render` extension installed, and no option of a cell applies to it. (#445)

## 3.5.0 (2026-09-06)

### New Features

- feat: Attach the Lua reference validator to each release as a plain asset. An extension can now pin it to a release rather than to a repository path that a refactor can move. (#418)

## 3.4.0 (2026-09-04)

### New Features

- feat: Report a spelling that two attributes both declare in the Lua reference validator. One declaring it as its own name and the other as an alias leaves no way to say which accepts it, so the schema author is told instead of the validator choosing one and the choice changing between runs. (#415)

### Bug Fixes

- fix: Read a document again when it takes the name of an untitled document that closed. The new document was shown the Typst blocks of the one before it. (#407)
- fix: Point a YAML diagnostic at the key or the value it is about, instead of at the whole line. An option written in flow style, such as `format: {html: {toc: 3}}`, is now checked as well. (#408)
- fix: Read a fenced block that a tab indents inside a blockquote. A tab is now measured from the start of the line, so the block is found and a body line keeps the indent the author wrote. (#409)
- fix: Correct two checks in the Lua reference validator. A dependent that holds only a default no longer satisfies `dependentRequired`, and a shortcode `required` name is now read from the merged attributes when the entry declares an `attributes` block. (#410)
- fix: Accept a name written with a hyphen where the schema declares it with an underscore. The Lua reference validator raised an error instead of resolving the name, so that spelling never worked. (#410)

## 3.3.0 (2026-09-03)

### New Features

- feat: preview a Typst block from a Quarto document. The block under the cursor is shown in a panel beside the editor or in a hover. (#395)
- feat: open the file that a `file:` or a `preamble:` option names. A path that leads to no file carries a warning. (#402)
- feat: publish the Lua reference validator of the v2 extension schema vocabulary, so an extension can resolve the module by URL. (#374)
- feat: accept `uniqueItems` in a field descriptor, which the Lua reference validator already enforced. (#378)
- docs: add a reference page on how an extension loads and calls the Lua reference validator. (#383)

### Bug Fixes

- fix: show every keyword of the vocabulary in the published example schemas. (#381)
- fix: teach the canonical v2 vocabulary in the schema generation prompt, which named 15 spellings the v2 meta-schema rejects. (#382)
- fix: read the default branch from GitHub for a repository that has no release, no tag and no registry entry. An extension in a repository whose default branch is `master` failed to install. (#385)
- fix: find a Typst block written between two `---` lines that open no front matter. (#397)
- fix: compile a Typst preview under the root a render uses, so a block that reads a file beside its own document no longer fails. (#401)
- fix: stop the search for Quarto projects from collecting search processes. The search now applies the `files.exclude` and `search.exclude` settings, and it stops when a newer search replaces it. (#404)

## 3.2.0 (2026-08-02)

### New Features

- feat: start files and directories matched by a template repository's `.quartoignore` unselected in the file picker shown by **Use Template**. They stay in the list and can be ticked back on; the ignore file states an intent, not a prohibition. When no picker is involved, they are excluded outright, matching `quarto use template`.

### Bug Fixes

- fix: record `source` and `source-type` without rewriting the rest of an extension's `_extension.yml`. Installing, updating or using a template re-serialised the whole manifest from a fixed set of known keys, which dropped comments and any other top-level key the author had added, coerced `version: 1.0` to `'1'`, flipped quoting style, and reordered keys. The two fields are now patched line by line, so everything else stays byte for byte identical.
- fix: stop **Use Template** from deleting a local template folder. The command removed whatever directory it had read the template from, and for a local source that directory is the user's own folder rather than a temporary copy. Only the temporary directory extracted from a downloaded archive is removed now.
- fix: copy template files from the template's own folder when the repository is itself an extension, that is when `_extension.yml` sits at the top level rather than under `_extensions/`. The folder above the template was used instead, so **Use Template** pulled in that folder's unrelated contents.
- fix: remove the whole temporary directory extracted from an archive. The wrapper directory that a downloaded archive unpacks into was left behind in the system temporary folder after every template use.
- fix: treat the workspace folder's `_extensions/` as the primary host. When the folder itself holds at least one installed extension, it is now the only install, update, template and brand target, and the only entry in the Extensions Installed view. Subfolders are no longer offered, so an extension development repository can no longer install into a copy such as `docs/_extensions/`. This already happened by accident for `quartoWizard.autoProjectDetection` set to `true` or `subFolders`; it now also holds for `openEditors`, and for workspaces that exclude `_extensions` through `files.exclude` or `search.exclude`.
- fix: skip paths matched by the workspace folder's `.quartoignore` when detecting Quarto project roots. Listing `docs` there keeps a documentation website out of the Extensions Installed view and out of the folder pickers.
- fix: narrow what a source offers to install, using the same two rules that apply to the workspace. When a downloaded repository has extensions in its own `_extensions/`, copies found elsewhere in the archive, typically the vendored `docs/_extensions/` of a documentation site, are no longer offered, and paths matched by the repository's `.quartoignore` are dropped. Installing such a repository no longer opens a "This repository contains multiple extensions" picker when the repository ships a single extension. Neither rule can empty the list, so an archive that only ships extensions in ignored locations still installs.

### API Changes

These affect consumers of the `@quarto-wizard/core` package only. Its version tracks the extension, so the removals below are breaking for library consumers despite the minor bump; neither removed symbol is used by [`quarto-extensions-updater`](https://github.com/mcanouil/quarto-extensions-updater).

- refactor!: replace `findAllExtensionRoots()` with `readArchiveExtensions()`, which returns the discovered extensions together with the resolved repository root as an `ArchiveExtensions` object. Callers no longer derive the root by splitting the extension path on `_extensions`, which pointed outside the source for a repository that is itself an extension.
- refactor!: remove `writeManifest()`. `updateManifestSource()` now patches the `source` and `source-type` lines in place instead of re-serialising the manifest, so a whole-file writer no longer has a caller.
- feat: export `readQuartoIgnore()`, `isQuartoIgnored()`, `quartoIgnoreGlobs()`, and `QUARTOIGNORE_FILENAME` from `filesystem`, alongside the `toRelativePosixPath()` and `isInside()` path helpers.
- feat: add `temporaryDir` to `InstallResult`. It is set only when the extraction directory is a temporary one the call created, so a local directory source, which belongs to the user, is never mistaken for something safe to delete.

### Internal

- test: build the link-rejection tar fixtures byte by byte instead of archiving a real link with node-tar, whose writer emits a late unhandled stream error when it walks a hard link. That error failed the suite intermittently (6 of 15 local runs, and the macOS CI job). The fixtures no longer skip themselves on platforms without link support.
- build: extend the Prettier globs to `packages/*/tests`, which the formatter skipped entirely.
- docs: generate the Project Detection, Update Behaviour and Linting sections of the configuration reference instead of hand-editing the generated page, and drop the Logging group, which matched no setting. `configGroups` entries in `scripts/docs-config.json` accept an optional `notes` block, and setting defaults are serialised with `JSON.stringify`, which fixes the unquoted `subFolders` in the example configuration.

### Dependency Updates

- chore(deps): upgrade `@vscode/test-electron` from 3.0.0 to 3.1.0. VS Code 1.131 dropped the `Contents/MacOS/Electron` alias from its macOS bundle, which made the test suite fail with `spawn .../Contents/MacOS/Electron ENOENT`.
- chore(deps): add `minimatch` to `@quarto-wizard/core` for `.quartoignore` pattern matching. It was already present in the tree as a dependency of `glob`.

## 3.1.3 (2026-07-24)

### Dependency Updates

- chore(deps): upgrade npm dependencies to latest, including js-yaml 4.x to 5.x (YAML 1.2 core schema for parsing) and archiver 7.x to 8.x (class API in tests). `tar` is unpinned from 7.5.15 to `^7.5.21`, picking up upstream security fixes; the previously worked-around abort regression no longer reproduces. Overrides force patched `diff` and `serialize-javascript` under mocha, bringing `npm audit` to zero findings. TypeScript stays on 6.x until typescript-eslint and typedoc support 7.x; `@types/vscode` stays aligned with the `^1.96.0` engine.

### Bug Fixes

- fix: stop installing the extension when the confirmation dialog opened by a `vscode://mcanouil.quarto-wizard/install` or `/use` link is dismissed. Cancelling the dialog, or pressing <kbd>Esc</kbd>, now aborts the operation as intended. The dialog no longer shows a redundant "No" button alongside the built-in Cancel, and it now states the destination folder so the target of the install is visible before confirming.

## 3.1.2 (2026-06-16)

### Bug Fixes

- fix: stop reporting valid attributes such as `width` on `.column` as `Unknown attribute` by default. The `schema-unknown-attribute` diagnostic is now opt-in via the new `quartoWizard.lint.unknownAttributes` setting (default `false`), since Quarto Wizard has no built-in schema for Quarto/Pandoc internals ([#356](https://github.com/mcanouil/quarto-wizard/issues/356)).

## 3.1.1 (2026-06-14)

### Bug Fixes

- fix: do not flag spaces around `=` inside math such as `\text{X = Y}` as needing whitespace removal. Braces in LaTeX math are no longer treated as Pandoc attribute blocks, so inline attribute diagnostics only run in genuine attribute contexts (spans, links/images, code, divs, headers).

## 3.1.0 (2026-05-17)

### New Features

- feat: support a v2 extension schema vocabulary at `https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json`. v2 uses JSON Schema canonical names exclusively (`minimum`, `maximum`, `multipleOf`, `additionalProperties`, `propertyNames`, `dependentRequired`, `contentEncoding`, `contentMediaType`, `replaceWith`, ...), drops `pattern-exact` in favour of `^...$` anchors in the pattern itself, and lets shortcode entries declare a parent-level `required: [name1, ...]` array. v1 schemas keep working under the v1 URI; the runtime dispatches on the instance `$schema` URI.
- feat: extend the v1 schema vocabulary with new optional field properties: `title`, `examples`, `format`, `null` type, `multiple-of`, `additional-properties`, `property-names`, `dependent-required`, `content-encoding`, `content-media-type`. `completion.type: directory` is now recognised alongside `file` / `color` / ... .
- feat: `$schema:` completion in `_schema.yml` offers both the v1 and v2 URIs (v2 preferred).
- feat: extend schema completion, diagnostics, and hover to YAML files included via `metadata-files:`. Secondary configuration files declared in `_quarto.yml`, `_metadata.yml`, or `.qmd` front-matter now receive the same IntelliSense as canonical Quarto config files.

### Bug Fixes

- fix: discover extension schemas across nested Quarto projects. YAML completion, hover, diagnostics, shortcode completion, element attribute completion, and snippet completion now resolve schemas through each document's nearest enclosing project root instead of only the workspace folder, so extensions installed in sub-projects (for example `repo/subProj/_extensions/...`) populate IntelliSense for documents inside that sub-project.
- fix: report an `unknown-schema-version` warning when a `_schema.yml` declares a `$schema` URI that is not one of the supported versions, and an `invalid-schema-uri-type` error when `$schema` is set to a non-string value, instead of silently validating against v1.
- fix: flag stray `name:` on a field descriptor outside a shortcode argument (previously silently accepted); flag unknown keys on `classes.*` entries; report the camelCase keyPath in `invalid-property-names` when the author used `propertyNames` rather than `property-names`; warn when a single descriptor sets both the camelCase and kebab-case form of the same keyword (v1 only); reject `type: content` outside shortcode arguments; require shortcode positional arguments to declare a `name`.

## 3.0.1 (2026-05-12)

### Bug Fixes

- fix: do not flag `{key="value"}` inside inline code spans as needing whitespace removal. Backtick-wrapped attribute syntax in prose (for example, when documenting Pandoc attribute rules) is now correctly recognised as code and skipped by the inline attribute diagnostics.
- fix: do not extract `{...}` patterns from YAML front matter as Pandoc attribute blocks. Curly braces inside literal block scalars (for example, Typst code under `include-before-body`) no longer trigger false-positive inline attribute diagnostics.

## 3.0.0 (2026-04-29)

### New Features

- feat!: narrow the default scope of `quartoWizard.autoProjectDetection`. The default is now `"subFolders"`, which scans only direct children of the workspace folder. Set the value to `true` for the previous recursive behaviour.
- feat!: `quartoWizard.autoProjectDetection: true` now means "recursive subfolder scan only". It no longer also walks up from open files; set the value to `"openEditors"` for that behaviour.
- feat: render auto-detected project roots hierarchically in the Extensions Installed view. Sibling sub-projects under a shared parent (for example `docs/A` and `docs/B`) are grouped under that parent; projects without shared parents stay flat.

### Bug Fixes

- fix: log a warning and fall back to `"subFolders"` when `quartoWizard.autoProjectDetection` is set to an unknown value, instead of silently using the workspace-folder fallback.

## 2.5.0 (2026-04-23)

### New Features

- feat: auto-detect Quarto project roots in workspace subfolders via the new `quartoWizard.autoProjectDetection` setting, modelled on VSCode's `git.autoRepositoryDetection`.
  A folder qualifies when it contains `_quarto.yml`/`_quarto.yaml` or an `_extensions/` directory with at least one installed extension.
  Detected roots populate the Extensions Installed view and every folder-targeted command (Install, Use Template, Use Brand, ...).
  The setting accepts `true` (default), `false`, `"subFolders"`, and `"openEditors"` with the same semantics as the Git extension.

## 2.4.1 (2026-04-19)

- chore: no user-facing changes.

## 2.4.0 (2026-04-19)

### Fixes

- fix: update checks now respect each extension's recorded `source-type` instead of always querying the Quarto registry.
  Registry-sourced extensions resolve against the registry; GitHub-sourced extensions resolve against GitHub releases and tags directly, with prerelease tags (e.g. `v2.0.0-beta.1`) skipped.
  By default there is no fallback between sources; set `quartoWizard.update.crossSource` to `true` to let GitHub-sourced extensions fall back to the registry when GitHub returns no release or tag.

## 2.3.1 (2026-04-15)

### Dependency Updates

- chore(deps): upgrade npm dependencies to latest, including undici 7.x to 8.x.

### Fixes

- fix: allow backticks inside quoted values in fence info strings, preventing false "Remove spaces around =" diagnostics.

## 2.3.0 (2026-04-13)

### New Features

- feat: add `Quarto Wizard: Sign In with GitHub Session` command to authorise Quarto Wizard to use your VSCode GitHub session for installing from private repositories.
- feat: installing an extension or template from GitHub that returns a "not found" error now offers a sign-in prompt, covering private repositories that GitHub reports as 404 to unauthenticated requests.
- feat: detect GitHub SAML SSO enforcement on 403 responses and offer an "Authorise" action that opens the organisation's authorisation URL so the token can be granted SSO access.

### Fixes

- fix: signing in via the 401/403 authentication dialog now also persists the session opt-in flag so subsequent installs silently reuse the VSCode GitHub session without re-prompting.

### Breaking Changes

- breaking: rename `Quarto Wizard: Clear GitHub Token (Manual)` → `Quarto Wizard: Clear GitHub Authentication`. The new command clears both the manually set token and the VSCode session opt-in. Command id changes from `quartoWizard.clearGitHubToken` to `quartoWizard.clearGitHubAuth`, so any keybindings bound to the old id must be updated.

## 2.2.2 (2026-03-23)

### Fixes

- fix: guard against false linting diagnostics with indented fenced code blocks.

## 2.2.1 (2026-03-12)

### Fixes

- fix: guard against false linting diagnostics inside code blocks with CRLF line endings (#301).

## 2.2.0 (2026-02-25)

### New Features

- feat: add schema-aware authoring support for extensions, including smarter completions and validation for YAML, shortcodes, and inline attributes.
- feat: add extension-provided snippets with richer descriptions and previews.
- feat: add compatibility details in the extensions tree, including required Quarto versions and compatibility status.
- feat: improve extension source workflows and actions, including support for `quarto use brand`.

### Fixes

- fix: improve extension update reliability for commit-based sources and reduce refresh race conditions.
- fix: resolve hangs during stream/drain operations to keep extension actions responsive.
- fix: improve completion behaviour while typing, including better suggestion handling and fewer duplicate entries.
- fix: harden security checks and provider robustness in extension workflows.

### Documentation

- docs: expand documentation for schema, snippets, and brand workflows.

## 2.1.3 (2026-02-05)

- docs: update website theme and display proper license.

## 2.1.2 (2026-02-05)

### Dependency Updates

- chore(deps-dev): bump prettier from 3.7.4 to 3.8.1 (#244)
- chore(deps): bump the npm_and_yarn group across 1 directory with 2 updates (#246)
- chore(deps): bump undici from 7.18.2 to 7.19.2 (#243)
- chore(deps): bump lodash from 4.17.21 to 4.17.23 in the npm_and_yarn group across 1 directory (#241)

## 2.1.1 (2026-01-23)

### Dependency Updates

- chore(deps): bump tar from 7.5.3 to 7.5.4 in the npm_and_yarn group across 1 directory (#239)

## 2.1.0 (2026-01-20)

### New Features

- feat: add `Quarto Wizard: Install Extension from GitHub` command for direct GitHub installation with version specifiers (e.g., `owner/repo@v2` or `owner/repo@branch`).

### Refactoring

- refactor: replace auto-detection with explicit source picker in "Install Extension" and "Use Template" commands.
  Users now choose the installation source (Registry, GitHub, URL, or Local) as the first step, enabling direct GitHub installation with version specifiers (e.g., `owner/repo@v2` or `owner/repo@branch`) even for extensions in the registry.

## 2.0.1 (2026-01-19)

### Dependency Updates

- chore(deps): bump tar from 7.5.2 to 7.5.3 in the npm_and_yarn group across 1 directory (#234)
- chore(deps): bump undici from 7.16.0 to 7.18.2 in the npm_and_yarn group across 1 directory (#233)

## 2.0.0 (2026-01-09)

### Breaking Changes

- removed: `quartoWizard.quarto.path` setting is no longer available.
- removed: Quarto CLI is no longer required; extension management is now handled natively.

### New Features

#### Core

- feat: add `@quarto-wizard/core` package with platform-agnostic extension management logic.
- feat: add proxy support via environment variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`).

#### Templates

- feat: add interactive file selection for templates with tree view, allowing users to select which files to copy.
- feat: add target subdirectory option for template files when using `Quarto Wizard: Use Template` functionality.
  Users can now specify a subdirectory within the project where template files should be copied, while extensions always install to the project root.

#### Extensions

- feat: add multi-extension selection when installing from sources containing multiple extensions.
- feat: add extension type filtering in the picker UI for easier browsing.
- feat: add Quarto version requirement validation using the `quarto.quarto` extension API.
- feat: support discovery and removal of extensions without owner in path (e.g., `_extensions/myext`).

#### Commands

- feat: add `Quarto Wizard: Install Extension from Registry` command for direct registry installation.
- feat: add `Quarto Wizard: Install Extension from URL` command for archive URL installation.
- feat: add `Quarto Wizard: Install Extension from Local` command for local path installation.
- feat: add `Quarto Wizard: Update All Extensions` command to batch update outdated extensions.
- feat: add `Quarto Wizard: Remove Multiple Extensions` command for batch removal.
- feat: add `Quarto Wizard: Clear Extension Cache` command to force registry refresh.
- feat: add `Quarto Wizard: Set GitHub Token (Manual)` command for explicit token configuration.
- feat: add `Quarto Wizard: Clear GitHub Token` command to remove stored token.
- feat: add command descriptions to all commands for improved discoverability.

#### Settings

- feat: add `quartoWizard.cache.ttlMinutes` setting to configure cache duration.
- feat: add `quartoWizard.registry.url` setting to configure custom registry URL.

### Documentation

- docs: add Quarto-based documentation website with user guide and API reference.
- docs: add API reference documentation generated from TypeDoc.
- docs: add reference pages for commands, configuration, and environment variables.

### Refactoring

- refactor: replace Quarto CLI calls with native archive extraction and GitHub API integration.
- refactor: migrate extension lifecycle operations (install, update, remove) to `@quarto-wizard/core`.
- refactor: add single-pass installation with callbacks for overwrite confirmation and version validation.
- refactor: improve authentication priority (manual token > VSCode session > environment variables).
- refactor: centralise error handling with typed error classes.
- refactor: use `InstalledExtension` type from core library instead of custom `ExtensionData` interface.
- refactor: consolidate tree provider caching into single structured cache object.
- refactor: extract reusable path resolution and source type detection utilities.
- refactor: remove sync/async function duplication in extensions utilities.

## 1.0.2 (2025-12-06)

- fix: ensure Quarto path validation properly awaits version check, add clear error messages with actionable buttons when Quarto CLI is not found, and implement detailed diagnostic logging for troubleshooting configuration issues.

## 1.0.1 (2025-10-27)

- fix: update is using "version" instead of tag.

## 1.0.0 (2025-10-20)

**Stable Release** - This project has reached stable status!

- No breaking changes from previous version.
- All existing functionality remains unchanged.

## 0.20.1 (2025-10-19)

- fix: prevent overwriting existing "source:" field in `_extension.yml` file (as it will come from `quarto add` command in the future).

## 0.20.0 (2025-10-14)

- feat: add "Reveal in Explorer" command for installed extensions.
- chore: polish code, comments, and documentation.

## 0.19.1 (2025-10-04)

- docs: add walkthroughs for Quarto Wizard features.

## 0.19.0 (2025-09-29)

- feat: add progress notification when updating or removing an extension from the Quarto Wizard Explorer view.
- feat: implement timeout handling for network and Quarto version checks.
- fix: drop `markdownlint` related code and settings.
- fix: enable extensions caching with 30-minute TTL for improved performance and reduced network requests.
- fix: migrate from `child_process.exec()` to `child_process.spawn()` for enhanced security and elimination of command injection risks.
- fix: optimise tree view refresh operations to eliminate duplicate calls and ensure automatic updates after all actions.
- fix: resolve promise properly when workspace folder is empty in `installQuartoExtension()` function.
- refactor: Convert remaining forEach to functional array methods.
- chore: polish code, comments, and documentation.
- chore: update dependencies to latest versions.
- chore: optimise `README.md` images.
- chore: remove outdated test verification script.

## 0.18.6 (2025-05-02)

- fix: ensure update check occurs after installing, updating, or removing an extension.

## 0.18.5 (2025-04-25)

- feat: use error code from Quarto CLI >= 1.7.23 when installing an extension.

## 0.18.4 (2025-04-17)

- fix: handle undefined source in repository field for extension tree

## 0.18.3 (2025-04-12)

- chore: no user-facing changes.

## 0.18.2 (2025-04-12)

- fix: proper handling of extension source with default tag

## 0.18.1 (2025-04-03)

- fix: strip tag from source URL in `/use?repo=<repository>` handler.

## 0.18.0 (2025-04-03)

- feat: add `/use?repo=<repository>` URI handler for installing Quarto extensions templates from the browser.
- feat: enhance URI handling for Quarto extensions.
- feat: enhance Quarto extension installation and template handling.
- feat: documentation for Quarto commands.
- feat: support extension tags in default Quarto installation.

## 0.17.0 (2025-03-31)

- feat: support installing/using Quarto extensions templates.
- fix: correct typo in short title of the `quartoWizard.installExtension` command.

## 0.16.2 (2025-03-22)

- refactor: update to reflect changes in <https://github.com/mcanouil/quarto-extensions>.

## 0.16.1 (2025-03-17)

- fix: GitHub icon / "open source" visibility for tree elements without source.

## 0.16.0 (2025-03-15)

## 0.15.2 (2025-03-12)

- feat: add a welcome view in the Quarto Wizard Explorer.
- feat: handle empty workspace(s) in the explorer view.
- feat: add workspace folder install context command.
- fix: disable "blanks-around-fenced-divs" rule by default.
- refactor(src/utils/workspace.ts): use `vscode.WorkspaceFolderPickOptions()` for workspace folder selection.
- docs: add a note about the "blanks-around-fenced-divs" rule in the README.

## 0.15.1 (2025-03-10)

- fix: tweak `markdownlint` extension activation and trigger to avoid linting issues.

## 0.15.0 (2025-03-09)

- feat: add support for multi-root workspaces ([#102](https://github.com/mcanouil/quarto-wizard/issues/102)).
- feat: implement workspace folder selection utility ([#100](https://github.com/mcanouil/quarto-wizard/issues/100), [#101](https://github.com/mcanouil/quarto-wizard/issues/101)).

## 0.14.2 (2025-03-06)

- feat: add custom "markdownlint" rules: "blanks-around-fenced-divs".
- fix: set "markdownlint" linting to "on type" by default.
- chore: remove a `console.log()` statement.

## 0.14.1 (2025-02-23)

- feat: improve the SVG icon.

## 0.14.0 (2025-02-22)

- feat: add URI handler for installing Quarto extensions from the browser.  
  `vscode://mcanouil.quarto-wizard/install?repo=mcanouil/quarto-iconify`

## 0.13.0 (2025-02-22)

- feat: allow to disable the automatic markdown linting via `markdownlint` with a "never" option.
- refactor(lintOnEvent): use `switch` instead of `if`.
- refactor: Use truthy checks instead for better readability..

## 0.12.0 (2025-02-21)

- feat: automatic markdown linting via `markdownlint`.
- feat: lazy extension dependencies.

## 0.11.0 (2025-02-20)

- feat: first release of the Quarto Wizard extension, but not yet 1.0.0.

## 0.10.1 (2025-02-20)

- chore: no user-facing changes.

## 0.10.0 (2025-02-20)

- refactor: no longer use `quarto remove` to uninstall an extension.

## 0.9.0 (2025-02-20)

- refactor: use a pre-fetched list of Quarto extensions for the QuickPick UI.
- refactor: drop GitHub authentication requirement for the extension details.
- refactor: change log level for cached extensions messages.
- refactor: implement debounced logging for extension fetching via fetchExtensions()
- feat: add activation log message for Quarto Wizard.

## 0.8.1 (2025-02-20)

- fix: prevent error notification when extension details cannot be retrieved.

## 0.8.0 (2025-02-18)

- feat: retrieve and display extensions details from GitHub API.
- feat: add more details in QuickPick UI for extensions.
- feat: set `log` to `true` for output channel, allowing colouring.
- feat: add Quarto extensions update check.
- fix: activate `quarto-wizard-explorer` view only in a workspace.
- refactor: use constants variables for cache name and expiration time.
- refactor: use `logMessage` function to log messages.
- refactor: add a log level parameter to `logMessage` function.
- docs: add GitHub account authentication as a requirement.
- docs: update README.md with new features and usage instructions.
- chore(CITATION.cff): add citation file.
- chore: update TypeScript configuration settings.
- chore: add basic Dev Container setup.
- ci: bump version via GitHub Actions input.
- docs: add JSDoc comments for utility functions and commands.

## 0.7.2 (2025-02-06)

- fix(src/ui/extensionsQuickPick.ts): broken extensions install by updating description handling in QuickPick UI.
- deps: update dependencies to latest.

## 0.7.1 (2025-02-02)

- feat: add "activationEvents" to `package.json` to avoid unnecessary activation.
- fix: GitHub button in QuickPick UI opens again the repository in the default browser.

## 0.7.0 (2025-01-30)

- refactor(src/utils/network.ts): internal logging.
- refactor(src/utils/extensions.ts): externalise Quick Pick UI tools.
- refactor: use constants for log messages target.
- fix(src/utils/extensions.ts): caching of the list of available Quarto extensions.
- fix(src/utils/extensions.ts): update cache expiration time for extensions list and display in log as ISO string.
- fix: harmonise log and notification messages.
- chore: use webpack to bundle the extension.

## 0.6.0 (2025-01-24)

- feat(package.json): add a "Quarto Wizard" menu in Explorer and Editor context menus.
- fix(src/utils/reprex.ts): `Quarto Wizard: Quarto Reproducible Document` command no longer set filename.
- fix(README.md): update commands and usage instructions.

## 0.5.5 (2025-01-21)

- chore: no changes.

## 0.5.4 (2025-01-21)

- chore: no changes.

## 0.5.3 (2025-01-21)

- fix: duplication of recently installed extensions in search results.
- fix: add information and error notifications when updating and removing an extension.
- refactor: add `showLogsCommand()` function to display a link to the output log in the notification.

## 0.5.2 (2025-01-19)

- fix: add source after updating an extension.
- refactor: add `installQuartoExtensionSource` to contain the logic to install an extension and add the source.

## 0.5.1 (2025-01-19)

- fix(.vscodeignore): remove wrong entry.

## 0.5.0 (2025-01-19)

- feat: add view to display and to manage the Quarto extensions installed.
- feat(checkQuartoPath): better check for the Quarto CLI path.
- refactor(utils/extensions.ts): externalise user prompts to a separate module (`utils/ask.ts`).
- refactor: update and correct trust authors and confirm installations prompts option value, _i.e._, `Yes, always trust`.
- refactor(extension.ts): don't use temporary variables for commands.

## 0.4.2 (2025-01-05)

- feat: add command `Quarto Wizard: New Reproducible Document` to create a new Quarto document in "new File" menu.
- refactor: use "category" instead of hardcoding `Quarto Wizard:` in the command title.

## 0.4.1 (2025-01-04)

- feat(assets/templates): add bibliography reference to the templates.

## 0.4.0 (2025-01-04)

- feat(README.md): add usage instructions for `Quarto Wizard: New Reproducible Document`.
- feat: add settings to specify the Quarto CLI path (`quartoWizard.quarto.path`).
- feat: add settings to control user prompts for trusting authors and confirming installations (`quartoWizard.ask.trustAuthors`, `quartoWizard.ask.confirmInstall`).
- feat: introduce prompts for users to trust authors and confirm installations, with a "Never ask again" option to update settings accordingly.
- feat: enhance the extension installation process to update `_extension.yml` with the source repository (i.e., `source: <repository>`), ensuring future updates.
- fix(README.md): remove duplicated command prefix.
- style: format code with Prettier.
- ci: allow anything after version number header in CHANGELOG.md.

## 0.3.0 (2024-11-19)

- feat: add command `Quarto Wizard: New Reproducible Document` to create a new Quarto document. ([#6](https://github.com/mcanouil/quarto-wizard/pull/6))
- refactor: replace "see details" with "show logs" in notification messages. ([#5](https://github.com/mcanouil/quarto-wizard/pull/5))

## 0.2.1 (2024-11-18)

- docs: update README.md with updated usage instructions.

## 0.2.0 (2024-11-18)

- feat: cache the list of available Quarto extensions (CSV) for twelve hours.
- feat: add command `Quarto Wizard: Clear Recently Installed Extensions` to remove the list of recently installed extensions.
- fix: `Quarto Wizard: Install Extension(s)` errors if no workspace/folder is open. ([#4](https://github.com/mcanouil/quarto-wizard/pull/4))
- refactor: split `extension.ts` into multiple files.
- refactor: rename `quartoExtensions` to `quartoWizard`.
- refactor: update commands prefix from `Quarto` to `Quarto Wizard`.
- ci: publish to Open VSX Registry. ([#3](https://github.com/mcanouil/quarto-wizard/pull/3))

## 0.1.0 (2024-11-16)

- Initial release of Quarto Wizard extension.
- feat: add command `Quarto: Install Extension(s)` to open the extension installer interface.
- feat: add command `Quarto: Show Quarto Wizard Output` to display the output log for the extension.
