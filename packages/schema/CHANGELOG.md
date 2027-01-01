# Changelog

The extension meta-schemas and the Lua reference validator are versioned apart from the Quarto Wizard extension.
The major version is the major version of the meta-schema, so a `2.x.y` release implements the v2 vocabulary.
A release is tagged `schema-v<version>`.
This is not the changelog of the `@quarto-wizard/schema` npm package, whose version follows the Quarto Wizard extension and whose changes are recorded in the root `CHANGELOG.md`.

## Unreleased

## 2.7.0

### Bug Fixes

- fix: Report a malformed schema or document instead of stopping with a Lua error.
  This covers a fractional `minLength`, a field descriptor such as `foo: true`, a `type` list with an entry that is not a name, a schema section that is not a mapping, and document metadata such as `extensions: true`. (#594)
- fix: Accept a value that is a multiple of a decimal `multipleOf` step, such as `0.3` for a step of `0.1`. (#594)
- fix: Read a hyphen beside a shorthand class in a character class as a literal, so `^[\w-.]+$` matches `a-b.c` as it does in JavaScript. (#594)
- fix: Accept counted quantifiers such as `{6}`, `?` and counted quantifiers on a group, lazy quantifiers, named groups and the word boundary `\b` in `pattern` and `propertyNames`.
  `^#[0-9a-fA-F]{6}$` no longer gives a "cannot compile" error at render. (#594)
- fix: Match `.`, a negated class and `\D`, `\W` and `\S` against one character rather than one byte, so `^.$` accepts `é`, and let a quantifier repeat a whole non-ASCII character.
  `.` no longer matches a line break, as in JavaScript. (#594)
- fix: Read a schema file with CRLF line ends, a UTF-8 byte order mark, a tab after the indentation, or a plain value that runs over several lines.
  Such a file was refused before, and the extension then got none of its defaults. (#594)
- fix: Read schema scalars as js-yaml reads them.
  A `null` in a flow list no longer drops the items after it, `\x`, `\u` and the other double-quoted escapes are decoded, an unknown escape or a duplicate key is refused, and `0x10`, `0o17` and `.inf` are numbers. (#594)
- fix: Warn when a schema uses a v1 keyword such as `min`, `pattern-exact` or `max-length`, which the Lua validator does not enforce, and name the v2 keyword to use. (#594)
- fix: Compare objects and arrays by content in `const`, `enum` and `uniqueItems`, so `[{a: 1}, {a: 2}]` is unique and `const: {a: 1}` accepts `{a: 1}`. (#594)
- fix: Stop reporting a required field as missing when the document writes it and `deprecated.replaceWith` forwards its value. (#594)
- fix: Match `\d`, `\w`, `\s` and `\b` against ASCII characters only, as JavaScript does; under a UTF-8 locale, `\w` matched bytes of accented letters. (#594)
- fix: Open a quoted string only at the start of a YAML value, so `it's` and `say "hi"` read as Pandoc reads them.
  `a: [it's, b]` is no longer refused, a comment after `it's` is no longer kept in the value, and a quoted flow item that runs over two lines keeps its `#`. (#607)
- fix: Read a flow mapping key as Pandoc reads it, so a quoted key such as `{"a: b": c}` keeps its colon and `{a:1}` is the key `a:1` rather than `a` set to `1`.
  An item with no colon, such as `{a}`, is a key with no value instead of an error. (#608)
- fix: Read a sequence that opens on the dash line of its parent, such as `- - a`.
  A longer one was refused, and one with a single item was read as the text `- a`. (#615)
- fix: Accept `\D`, `\S` and `\W` in a character class, so `[\s\S]` matches any character, line breaks included, and `[^\W_]` matches a letter or a digit. (#616)

## 2.6.0

### Features

- feat: Add the `optionsKey` keyword, which names the top-level metadata key that holds an extension's options; `extract_meta_options` takes it as a third argument.

## 2.5.0

### Features

- feat: Add `validate_element`, which checks an element's attributes under the groups of its classes, its identifier prefix, its element type and `_any`, most specific first.
  `validate_attributes` also takes a list of groups, and the first group that declares an attribute owns it.

### Bug Fixes

- fix: Match attribute group names without regard to case, as the specification states.

## 2.4.0

### Features

- feat: Fill an absent `type: object` option that has no `default` from the defaults of its properties, at any depth.
  An object whose properties declare no default stays absent, and an object with its own `default` keeps it. (#544)

## 2.3.4

### Bug Fixes

- fix: Report a schema error when `required`, `uniqueItems`, `enumCaseInsensitive` or `additionalProperties` holds a value other than `true` or `false`.
  A `yes` or `no` there is a string in YAML 1.2, so `required: yes` no longer makes a field required, and the keyword has no effect. (#543)

## 2.3.3

### Bug Fixes

- fix: Read a bare `yes` or `no` in a schema file as a string, as Pandoc does.
  Only `true` and `false` are booleans in YAML 1.2, so `default: yes` on a boolean option is now refused.

## 2.3.2

### Bug Fixes

- fix: Refuse a quoted scalar with a quote inside it that is not escaped, as Pandoc does.
  A `"` must be written `\"` inside double quotes, and a `'` must be doubled inside single quotes.

## 2.3.1

### Bug Fixes

- fix: Keep raw HTML, straight quotes, apostrophes, hyphens and dots as written in string options read from document metadata.

## 2.3.0

### Features

- feat: Add the `cells` section and `validate_cells` for comment-pipe cell options. (#518)
- feat: Warn when a `cells` section declares one language twice. (#519)

## 2.2.0

### Bug Fixes

- fix: Report an unknown key nested inside an option as a warning rather than as an error. (#468)

## 2.1.0

### Features

- feat: Accept `uniqueItems` in a field descriptor. (#378)

### Bug Fixes

- fix: Parse a block sequence at the column of its key. (#375)
- fix: Refuse a pattern that the compiler cannot express. (#376)
- fix: Correct the handling of an empty string, an alias and a dependency. (#377)
- fix: Correct three checks in the validator. (#410)
- fix: Read the options of a format from the top level of the metadata. (#439)
- fix: Accept only `true` and `false` as a boolean. (#460)

### Code Refactoring

- refactor: Report the spellings that a merge consumed. (#415)

## 2.0.0

### Features

- feat: Add the Lua reference validator for the v2 extension schema. (#374)

This version shipped inside the Quarto Wizard extension releases, before the schema had a release train of its own.
