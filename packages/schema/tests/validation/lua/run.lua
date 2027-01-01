--- Test suite for src/validation/schema.lua
---
--- Run with the Pandoc that Quarto ships, so the tests exercise the real
--- `pandoc.read` typing rules rather than a stub:
---
---     quarto pandoc lua tests/validation/lua/run.lua
---
--- Every test named after a defect asserts the behaviour that defect denied.

local script = (arg and arg[0]) or 'tests/validation/lua/run.lua'
local here = script:match('(.*[/\\])') or './'
package.path = here .. '../../../src/validation/?.lua;' .. package.path

local schema = require('schema')

-- ============================================================================
-- HARNESS
-- ============================================================================

local passed, failed = 0, 0
local failures = {}
local logged = {}

schema._env.warn = function(message) logged[#logged + 1] = message end
schema._env.report_error = function(message) logged[#logged + 1] = message end

local function test(name, body)
  logged = {}
  local ok, err = pcall(body)
  if ok then
    passed = passed + 1
  else
    failed = failed + 1
    failures[#failures + 1] = string.format('%s\n    %s', name, tostring(err))
  end
end

local function fail(message)
  error(message, 3)
end

local function assert_true(value, message)
  if not value then
    fail(message or 'expected a truthy value')
  end
end

local function assert_false(value, message)
  if value then
    fail(message or 'expected a falsy value')
  end
end

local function assert_eq(actual, expected, message)
  if actual ~= expected then
    fail(string.format('%s: expected %s, got %s',
      message or 'mismatch', tostring(expected), tostring(actual)))
  end
end

local function assert_contains(haystack, needle, message)
  if type(haystack) == 'table' then
    haystack = table.concat(haystack, ' | ')
  end
  if not tostring(haystack):find(needle, 1, true) then
    fail(string.format('%s: %q not found in %q',
      message or 'missing text', needle, tostring(haystack)))
  end
end

local function assert_valid(valid, errors, message)
  if not valid then
    fail(string.format('%s: %s', message or 'expected valid',
      table.concat(errors, ' | ')))
  end
end

--- Write a schema to a temporary file, load it, and hand it to the body.
local function with_schema(yaml, body)
  local path = os.tmpname()
  local handle = assert(io.open(path, 'w'))
  handle:write(yaml)
  handle:close()
  local ok, err = pcall(body, path)
  os.remove(path)
  if not ok then
    error(err, 0)
  end
end

--- Load a schema from YAML text.
local function load_schema(yaml)
  local result
  with_schema(yaml, function(path)
    local loaded, err = schema.load_schema(path)
    if err then
      fail('schema did not load: ' .. tostring(err))
    end
    result = loaded
  end)
  return result
end

--- Build document metadata the way Pandoc really delivers it.
local function doc_options(yaml)
  local meta = pandoc.read('---\nextensions:\n  demo:\n' .. yaml .. '\n---\n', 'markdown').meta
  return schema.extract_meta_options(meta, 'demo')
end

--- Report whether a regex compiles and matches a value.
local function pattern_matches(regex, value)
  local branches, reason = schema._compile_pattern(regex)
  if not branches then
    fail(string.format('pattern %q did not compile: %s', regex, tostring(reason)))
  end
  for _, branch in ipairs(branches) do
    if value:match(branch) then
      return true
    end
  end
  return false
end

-- ============================================================================
-- CORRECTNESS DEFECTS
-- ============================================================================

test('C1: deprecated.replaceWith forwards the value and names the replacement', function()
  local loaded = load_schema([[
options:
  old-name:
    type: string
    deprecated:
      since: "1.2.0"
      replaceWith: new-name
  new-name:
    type: string
]])
  local valid, errors, warnings, merged =
    schema.validate({ ['old-name'] = 'carried' }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged['new-name'], 'carried', 'value forwarded')
  assert_eq(merged['old-name'], nil, 'deprecated key removed')
  assert_contains(warnings, 'new-name', 'warning names the replacement')
  assert_contains(warnings, '1.2.0', 'warning names the version')
end)

test('C2: type integer accepts a whole number and rejects a fractional one', function()
  local loaded = load_schema([[
options:
  dpi:
    type: integer
    exclusiveMinimum: 0
]])
  local valid, errors, _, merged = schema.validate({ dpi = '300' }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.dpi, 300, 'coerced to a number')
  assert_eq(type(merged.dpi), 'number', 'stored as a number')

  local fractional_valid, fractional_errors = schema.validate({ dpi = '1.5' }, loaded.options)
  assert_false(fractional_valid, 'a fractional value is not an integer')
  assert_contains(fractional_errors, 'integer')
end)

test('C3: a null member of a union does not reject the other members', function()
  local loaded = load_schema([[
options:
  maybe:
    type: [string, "null"]
]])
  local valid, errors = schema.validate({ maybe = 'present' }, loaded.options)
  assert_valid(valid, errors)
end)

test('C4: a numeric default survives its own type check', function()
  local loaded = load_schema([[
options:
  typst-cache-max-age:
    type: number
    default: 30
  typst-cache-max-entries:
    type: number
    default: 0
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged['typst-cache-max-age'], 30, 'default applied')
  assert_eq(type(merged['typst-cache-max-age']), 'number', 'default is a number')
  assert_eq(merged['typst-cache-max-entries'], 0, 'zero default applied')
end)

test('C5: numeric and boolean enum entries match a coerced value', function()
  local loaded = load_schema([[
options:
  echo:
    type: [boolean, string]
    enum: [true, false, fenced]
  level:
    type: number
    enum: [1, 2, 3]
]])
  local boolean_valid, boolean_errors = schema.validate({ echo = true }, loaded.options)
  assert_valid(boolean_valid, boolean_errors)

  local string_valid, string_errors = schema.validate({ echo = 'fenced' }, loaded.options)
  assert_valid(string_valid, string_errors)

  local number_valid, number_errors, _, merged = schema.validate({ level = '2' }, loaded.options)
  assert_valid(number_valid, number_errors)
  assert_eq(merged.level, 2, 'numeric enum value coerced')
end)

test('C6: a mixed-type enum reports instead of crashing', function()
  local loaded = load_schema([[
options:
  echo:
    type: [boolean, string]
    enum: [true, false, fenced]
]])
  local valid, errors = schema.validate({ echo = 'nope' }, loaded.options)
  assert_false(valid, 'an unlisted value is rejected')
  assert_contains(errors, 'true, false, fenced', 'every enum entry is listed')
end)

test('C7: a deprecated field with a default is not resurrected', function()
  local loaded = load_schema([[
options:
  old-name:
    type: string
    default: fallback
    deprecated:
      replaceWith: new-name
  new-name:
    type: string
]])
  local _, _, warnings, merged = schema.validate({ ['old-name'] = 'carried' }, loaded.options)
  assert_eq(merged['old-name'], nil, 'deprecated key stays removed')
  assert_eq(merged['new-name'], 'carried', 'value forwarded')
  assert_eq(#warnings, 1, 'the deprecation is reported once')
end)

test('C8: hyphenated keys survive loading in every section', function()
  local loaded = load_schema([[
classes:
  no-cascade:
    description: "A class whose name contains a hyphen."
  executive-summary:
    description: "Another one."
attributes:
  callout-note:
    fig-alt:
      type: string
cells:
  my-lang:
    options:
      fig-cap:
        type: string
options:
  typst-cache:
    type: string
    default: ".quarto/iconify-svg"
]])
  assert_true(loaded.classes['no-cascade'] ~= nil, 'class name kept verbatim')
  assert_true(loaded.classes['executive-summary'] ~= nil, 'second class name kept verbatim')
  assert_true(loaded.attributes['callout-note'] ~= nil, 'attribute group kept verbatim')
  assert_true(loaded.attributes['callout-note']['fig-alt'] ~= nil, 'attribute kept verbatim')
  assert_true(loaded.cells['my-lang'].options['fig-cap'] ~= nil, 'cell option kept verbatim')

  local _, _, _, merged = schema.validate({}, loaded.options)
  assert_eq(merged['typst-cache'], '.quarto/iconify-svg', 'merged uses the authored spelling')
end)

test('C8: a hyphenated shortcode attribute is matched, not reported unknown', function()
  local loaded = load_schema([[
shortcodes:
  iconify:
    attributes:
      aria-hidden:
        type: string
        enum: ["true", "false"]
]])
  local valid, errors, warnings, merged = schema.validate_shortcode(
    'iconify', {}, { ['aria-hidden'] = 'true' }, loaded.shortcodes.iconify)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'a declared attribute is not unknown')
  assert_eq(merged.attributes['aria-hidden'], 'true')
end)

test('C9: a shorthand class inside a character class translates correctly', function()
  assert_true(pattern_matches('^[\\w-]+$', 'a-b'), 'hyphen inside the class')
  assert_true(pattern_matches('^[\\w-]+$', 'abc'), 'word characters')
  assert_false(pattern_matches('^[\\w-]+$', 'a b'), 'a space is excluded')
end)

test('a hyphen after a shorthand class in a character class is literal', function()
  assert_true(pattern_matches('^[\\w-.]+$', 'a-b.c'), 'hyphen and dot are members')
  assert_false(pattern_matches('^[\\w-.]+$', 'a,b'), 'a comma is not a member')
  assert_true(pattern_matches('^[.-\\d]+$', '1-2.3'), 'a hyphen before a shorthand is literal too')
  assert_false(pattern_matches('^[.-\\d]+$', '/'), 'no range runs from the dot')
end)

test('C10: a counted quantifier with nothing to repeat is refused', function()
  local leading, leading_reason = schema._compile_pattern('{2,3}x')
  assert_eq(leading, nil, 'a leading counted quantifier is refused')
  assert_contains(leading_reason, 'counted quantifier')
end)

test('a counted quantifier repeats the atom before it', function()
  local colour = '^#[0-9a-fA-F]{6}$'
  assert_true(pattern_matches(colour, '#a1B2c3'), 'six hex digits')
  assert_false(pattern_matches(colour, '#a1B2c'), 'five hex digits')
  assert_false(pattern_matches(colour, '#a1B2c3d'), 'seven hex digits')
  assert_true(pattern_matches('^a{2,3}$', 'aa'))
  assert_true(pattern_matches('^a{2,3}$', 'aaa'))
  assert_false(pattern_matches('^a{2,3}$', 'a'))
  assert_false(pattern_matches('^a{2,3}$', 'aaaa'))
  assert_true(pattern_matches('^\\d{2,}$', '12345'))
  assert_false(pattern_matches('^\\d{2,}$', '1'))
  assert_true(pattern_matches('^x{0}y$', 'y'))
end)

test('a wide counted range stays fast on a value that does not match', function()
  local started = os.clock()
  assert_false(pattern_matches('^[a-z]{1,60}$', string.rep('a', 61)))
  assert_true(pattern_matches('^[a-z]{1,60}$', string.rep('a', 60)))
  assert_true(os.clock() - started < 1, 'the match took longer than one second')
end)

test('a brace that does not form a counted quantifier is a literal', function()
  assert_true(pattern_matches('^a{b}$', 'a{b}'))
  assert_true(pattern_matches('^{x}$', '{x}'))
end)

test('a counted quantifier out of order or too large is refused', function()
  local branches, reason = schema._compile_pattern('a{3,2}')
  assert_eq(branches, nil)
  assert_contains(reason, 'out of order')
  branches, reason = schema._compile_pattern('a{1000}')
  assert_eq(branches, nil)
  assert_contains(reason, 'counted quantifier above')
end)

test('a bounded quantifier applies to a group', function()
  assert_true(pattern_matches('^(ab)?c$', 'c'))
  assert_true(pattern_matches('^(ab)?c$', 'abc'))
  assert_false(pattern_matches('^(ab)?c$', 'ababc'))
  assert_true(pattern_matches('^(ab|cd){2}$', 'abcd'))
  assert_false(pattern_matches('^(ab|cd){2}$', 'ab'))
  assert_true(pattern_matches('^v(\\.\\d){1,2}$', 'v.1.2'))
  assert_false(pattern_matches('^v(\\.\\d){1,2}$', 'v.1.2.3'))
end)

test('an unbounded quantifier on a group is refused', function()
  for _, regex in ipairs({ '^(ab)+$', '^(ab)*$', '^(ab){2,}$' }) do
    local branches, reason = schema._compile_pattern(regex)
    assert_eq(branches, nil, regex .. ' should not compile')
    assert_contains(reason, 'group')
  end
end)

test('a lazy quantifier is read as its greedy form', function()
  assert_true(pattern_matches('^a+?b$', 'aaab'))
  assert_true(pattern_matches('^a*?b$', 'b'))
  assert_true(pattern_matches('^a??b$', 'ab'))
  assert_true(pattern_matches('^a{1,2}?b$', 'aab'))
  assert_false(pattern_matches('^a+?b$', 'b'))
end)

test('a word boundary matches at either edge of a word', function()
  assert_true(pattern_matches('\\bcat\\b', 'a cat sat'))
  assert_true(pattern_matches('\\bcat\\b', 'cat'))
  assert_false(pattern_matches('\\bcat\\b', 'concatenate'))
  assert_false(pattern_matches('\\bcat\\b', 'cats'))
  local branches, reason = schema._compile_pattern('\\b+')
  assert_eq(branches, nil, 'a quantified boundary is refused')
  assert_contains(reason, 'nothing to repeat')
end)

test('a named group is a group', function()
  assert_true(pattern_matches('^(?<year>\\d\\d)-x$', '24-x'))
end)

test('a lookahead and a lookbehind are still refused', function()
  for _, regex in ipairs({ '^(?=a)a$', '^(?!a)b$', '(?<=a)b', '(?<!a)b' }) do
    local branches, reason = schema._compile_pattern(regex)
    assert_eq(branches, nil, regex .. ' should not compile')
    assert_contains(reason, 'lookahead or lookbehind')
  end
end)

test('a dot and a negated class match one character, not one byte', function()
  assert_true(pattern_matches('^.$', 'é'), '^.$ matches one two-byte character')
  assert_true(pattern_matches('^.$', '€'), '^.$ matches one three-byte character')
  assert_false(pattern_matches('^.$', 'éé'), '^.$ refuses two characters')
  assert_true(pattern_matches('^[^a]$', 'é'), '^[^a]$ matches é')
  assert_false(pattern_matches('^[^a]$', 'a'))
  assert_true(pattern_matches('^\\D$', 'é'), '^\\D$ matches é')
  assert_true(pattern_matches('^\\W$', 'é'), '^\\W$ matches é')
  assert_true(pattern_matches('^\\S$', 'é'), '^\\S$ matches é')
  assert_false(pattern_matches('^\\S$', ' '))
end)

test('a dot does not match a line break', function()
  assert_false(pattern_matches('^a.b$', 'a\nb'))
  assert_false(pattern_matches('^a.*b$', 'a\r\nb'))
end)

test('a quantified dot or negated class counts characters', function()
  assert_true(pattern_matches('^.{2}$', 'éa'))
  assert_false(pattern_matches('^.{2}$', 'é'), 'one character is fewer than two')
  assert_false(pattern_matches('^[^a]{2}$', 'é'))
  assert_true(pattern_matches('^.?$', 'é'))
  assert_true(pattern_matches('^.+$', 'éè'))
  assert_true(pattern_matches('^.*x$', 'ééx'))
  assert_false(pattern_matches('^[^a]+[^b]+$', 'é'), 'two runs need two characters')
  assert_true(pattern_matches('^[^a]+[^b]+$', 'éè'))
  assert_true(pattern_matches('^.{2,}$', 'éè'))
  assert_false(pattern_matches('^.{2,}$', 'é'))
end)

test('a shorthand class matches ASCII characters only, whatever the locale', function()
  assert_false(pattern_matches('\\w', 'é'), '\\w does not match a byte of é')
  assert_false(pattern_matches('[\\w]', 'é'), '[\\w] does not match a byte of é')
  assert_true(pattern_matches('^\\W$', 'é'), '\\W matches é')
  assert_false(pattern_matches('^\\bé', 'é'), 'é is not a word character, so no boundary precedes it')
end)

test('a dot or negated class is one pattern, so several of them stay one branch', function()
  local branches = schema._compile_pattern('^[^a][^b][^c][^d][^e][^f][^g]$')
  assert_eq(#branches, 1, 'seven negated classes give one branch')
  assert_true(pattern_matches('^[^a][^b][^c][^d][^e][^f][^g]$', 'éèàùçêx'))
  assert_eq(#schema._compile_pattern('^.{1,6}$'), 6, 'one branch per count')
  assert_true(pattern_matches('^.{1,6}$', 'éèàùçê'))
  assert_false(pattern_matches('^.{1,6}$', 'éèàùçêx'))
  assert_true(pattern_matches('^\\W{2}$', 'é!'))
end)

test('a non-ASCII literal takes a bounded quantifier as one character', function()
  assert_true(pattern_matches('^café?$', 'caf'), 'the accent is optional')
  assert_true(pattern_matches('^café?$', 'café'))
  assert_false(pattern_matches('^café?$', 'cafe'))
  assert_true(pattern_matches('^é{2}$', 'éé'))
  assert_false(pattern_matches('^é{2}$', 'é'))
end)

test('a two-byte literal takes an unbounded quantifier', function()
  assert_true(pattern_matches('^é+$', 'éé'))
  assert_false(pattern_matches('^é+$', ''))
  assert_false(pattern_matches('^é+$', 'éè'), 'è shares the lead byte of é')
  assert_true(pattern_matches('^é*è$', 'è'))
  assert_true(pattern_matches('^xé*$', 'x'))
end)

test('a class of a shorthand and its opposite matches any one character', function()
  for _, class in ipairs({ '[\\s\\S]', '[\\S\\s]', '[\\d\\D]', '[\\D\\d]', '[\\w\\W]', '[\\W\\w]' }) do
    for byte = 0, 127 do
      assert_true(pattern_matches('^' .. class .. '$', string.char(byte)), class .. ' matches byte ' .. byte)
    end
    for _, char in ipairs({ 'é', '€', '😀' }) do
      assert_true(pattern_matches('^' .. class .. '$', char), class .. ' matches ' .. char)
      assert_false(pattern_matches('^' .. class .. '{2}$', char), class .. ' counts characters, not bytes')
      assert_true(pattern_matches('^a' .. class .. '+b$', 'a\n' .. char .. '\r\nb'))
    end
    assert_false(pattern_matches('^' .. class .. '$', ''))
    assert_true(pattern_matches('^a' .. class .. '*?b$', 'ab'))
  end
end)

test('a negated class of a shorthand and its opposite matches nothing', function()
  for _, class in ipairs({ '[^\\s\\S]', '[^\\d\\D]', '[^\\w\\W]' }) do
    for byte = 0, 127 do
      assert_false(pattern_matches(class, string.char(byte)), class .. ' refuses byte ' .. byte)
    end
    assert_false(pattern_matches(class, 'é€😀'))
  end
end)

test('a negated shorthand inside a class takes its exact members', function()
  local members = {
    ['\\d'] = '[0-9]', ['\\s'] = '[ \t\n\r\f\v]', ['\\w'] = '[A-Za-z0-9_]',
  }
  for shorthand, set in pairs(members) do
    for byte = 0, 127 do
      local char = string.char(byte)
      local member = char:find(set) ~= nil
      local name = shorthand:upper() .. ' and byte ' .. byte
      assert_eq(pattern_matches('^[' .. shorthand:upper() .. ']$', char), not member, name)
      assert_eq(pattern_matches('^[^' .. shorthand:upper() .. ']$', char), member, name .. ', negated')
    end
    assert_true(pattern_matches('^[' .. shorthand:upper() .. ']$', 'é'))
    assert_false(pattern_matches('[^' .. shorthand:upper() .. ']', 'é'))
  end
  assert_true(pattern_matches('^[\\D5]+$', 'a5é'))
  assert_false(pattern_matches('^[\\D5]+$', 'a6'))
  assert_true(pattern_matches('^[^\\W_]+$', 'aZ9'))
  assert_false(pattern_matches('[^\\W_]', '_é-'))
  assert_true(pattern_matches('^[\\S-]{2}$', '-é'), 'a last hyphen is a literal')
end)

test('a construct that cannot count characters is refused', function()
  for _, regex in ipairs({ '^€+$', '^€*$', '[é]', '[^é]' }) do
    local branches = schema._compile_pattern(regex)
    assert_eq(branches, nil, regex .. ' should not compile')
  end
end)

test('C11: alternation compiles and is enforced', function()
  assert_true(pattern_matches('^(svg|style|bg|mask)$', 'svg'))
  assert_true(pattern_matches('^(svg|style|bg|mask)$', 'mask'))
  assert_false(pattern_matches('^(svg|style|bg|mask)$', 'nope'))
end)

test('C11: an uncompilable pattern fails closed', function()
  local loaded = load_schema([[
options:
  weird:
    type: string
    pattern: "^(?=x)a$"
]])
  local valid, errors = schema.validate({ weird = 'anything' }, loaded.options)
  assert_false(valid, 'an uncompilable pattern is reported, not accepted')
  assert_contains(errors, 'cannot compile')
end)

test('C12: anchors bind to the whole value', function()
  assert_true(pattern_matches('^abc$', 'abc'))
  assert_false(pattern_matches('^abc$', 'xabcx'), 'anchored pattern does not match a substring')
  assert_true(pattern_matches('abc', 'xabcx'), 'unanchored pattern searches')
end)

test('the only pattern used in the corpus still works', function()
  local regex = '^\\d+\\.?\\d*m?s$'
  assert_true(pattern_matches(regex, '3s'))
  assert_true(pattern_matches(regex, '0.5s'))
  assert_true(pattern_matches(regex, '250ms'))
  assert_false(pattern_matches(regex, 'abc'))
  assert_false(pattern_matches(regex, '3'))
end)

test('an anchor across an alternation is refused rather than misapplied', function()
  local branches, reason = schema._compile_pattern('^abc|def$')
  assert_eq(branches, nil, 'an anchored alternation should not compile')
  assert_true(
    reason ~= nil and reason:find('alternation', 1, true) ~= nil,
    'the reason should name the alternation, got: ' .. tostring(reason)
  )
end)

test('an anchor on a single branch still compiles', function()
  assert_true(pattern_matches('^abc$', 'abc'), '^abc$ should match abc')
  assert_false(pattern_matches('^abc$', 'xabc'), '^abc$ should not match xabc')
end)

test('an unanchored alternation still compiles', function()
  assert_true(pattern_matches('abc|def', 'def'), 'abc|def should match def')
end)

test('a control escape maps to its character', function()
  assert_true(pattern_matches('a\\nb', 'a\nb'), '\\n should match a newline')
  assert_true(pattern_matches('a\\tb', 'a\tb'), '\\t should match a tab')
end)

test('an escape this compiler cannot express is refused', function()
  local branches, reason = schema._compile_pattern('a\\Bc')
  assert_eq(branches, nil, '\\B should not compile to the letter B')
  assert_true(
    reason ~= nil and reason:find('escape', 1, true) ~= nil,
    'the reason should name the escape, got: ' .. tostring(reason)
  )
end)

test('a refused escape inside a character class is reported too', function()
  local branches, reason = schema._compile_pattern('[\\b]')
  assert_eq(branches, nil, '\\b inside a class should not compile')
  assert_true(reason ~= nil, 'a reason should be given')
end)

test('a zero escape inside a character class is named an escape, not a backreference', function()
  local branches, reason = schema._compile_pattern('[\\0]')
  assert_eq(branches, nil, '[\\0] should not compile')
  assert_contains(reason, 'unsupported escape "\\0"')
end)

test('a control escape inside a character class matches its character', function()
  assert_true(pattern_matches('[\\n]', '\n'), '[\\n] should match a newline')
  assert_false(pattern_matches('[\\n]', 'n'), '[\\n] should not match the letter n')
end)

test('an ordinary pattern still compiles', function()
  assert_true(pattern_matches('abc', 'abc'), 'abc should match abc')
end)

-- ============================================================================
-- KEYWORD COVERAGE
-- ============================================================================

test('S4: exclusiveMinimum and exclusiveMaximum are enforced', function()
  local loaded = load_schema([[
options:
  dpi:
    type: integer
    exclusiveMinimum: 0
    exclusiveMaximum: 1000
]])
  assert_false((schema.validate({ dpi = '0' }, loaded.options)), 'zero is excluded')
  assert_false((schema.validate({ dpi = '1000' }, loaded.options)), 'the upper bound is excluded')
  local valid, errors = schema.validate({ dpi = '300' }, loaded.options)
  assert_valid(valid, errors)
end)

test('S4: multipleOf is enforced', function()
  local loaded = load_schema([[
options:
  step:
    type: number
    multipleOf: 5
]])
  assert_false((schema.validate({ step = '7' }, loaded.options)))
  local valid, errors = schema.validate({ step = '15' }, loaded.options)
  assert_valid(valid, errors)
end)

test('S4: minLength and maxLength apply to strings', function()
  local loaded = load_schema([[
options:
  code:
    type: string
    minLength: 2
    maxLength: 4
]])
  assert_false((schema.validate({ code = 'a' }, loaded.options)), 'too short')
  assert_false((schema.validate({ code = 'abcde' }, loaded.options)), 'too long')
  local valid, errors = schema.validate({ code = 'abc' }, loaded.options)
  assert_valid(valid, errors)
end)

test('S4: minItems, maxItems and uniqueItems apply to arrays', function()
  local loaded = load_schema([[
options:
  preload:
    type: array
    minItems: 1
    maxItems: 3
    uniqueItems: true
    items:
      type: string
]])
  assert_false((schema.validate({ preload = {} }, loaded.options)), 'too few items')
  assert_false((schema.validate({ preload = { 'a', 'b', 'c', 'd' } }, loaded.options)), 'too many items')
  assert_false((schema.validate({ preload = { 'a', 'a' } }, loaded.options)), 'repeated item')
  local valid, errors = schema.validate({ preload = { 'a', 'b' } }, loaded.options)
  assert_valid(valid, errors)
end)

test('S4: items validates every element', function()
  local loaded = load_schema([[
options:
  levels:
    type: array
    items:
      type: number
      minimum: 1
]])
  local valid, errors, _, merged = schema.validate({ levels = { '2', '3' } }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.levels[1], 2, 'elements are coerced')

  local bad_valid, bad_errors = schema.validate({ levels = { '2', '0' } }, loaded.options)
  assert_false(bad_valid)
  assert_contains(bad_errors, 'levels[2]', 'the failing index is named')
end)

test('S4: const is enforced', function()
  local loaded = load_schema([[
options:
  version:
    type: number
    const: 2
]])
  assert_false((schema.validate({ version = '3' }, loaded.options)))
  local valid, errors = schema.validate({ version = '2' }, loaded.options)
  assert_valid(valid, errors)
end)

test('S4: additionalProperties false warns on a surplus key', function()
  local loaded = load_schema([[
options:
  layout:
    type: object
    additionalProperties: false
    properties:
      columns:
        type: number
]])
  local valid, errors, warnings = schema.validate(
    { layout = { columns = '2', rows = '3' } }, loaded.options)
  assert_true(valid, 'a surplus key is advice, not an error')
  assert_eq(#errors, 0)
  assert_contains(warnings, 'layout.rows')
end)

test('S4: additionalProperties false on a nested object is a warning, not an error', function()
  -- The extension owns the whole of `extensions.<name>`, and an ignored key
  -- changes no output, so an unknown key is advice at any depth.
  local loaded = load_schema([[
options:
  widget:
    type: object
    additionalProperties: false
    properties:
      sponsor:
        type: boolean
]])
  local valid, errors, warnings = schema.validate(
    { widget = { sponsr = true } }, loaded.options)
  assert_true(valid, 'a nested unknown key is advice, not an error')
  assert_eq(#errors, 0, 'no error is raised for the nested unknown key')
  assert_eq(#warnings, 1, 'the nested unknown key is reported once')
  assert_contains(warnings, 'widget.sponsr: is not a recognised key and was ignored.')
end)

test('S4: additionalProperties as a descriptor validates surplus keys', function()
  local loaded = load_schema([[
options:
  input:
    type: object
    additionalProperties:
      type: string
]])
  local valid, errors = schema.validate(
    { input = { name = 'value' } }, loaded.options)
  assert_valid(valid, errors)

  local bad_valid, bad_errors = schema.validate(
    { input = { name = { 'a', 'b' } } }, loaded.options)
  assert_false(bad_valid, 'an array is not a string')
  assert_contains(bad_errors, 'input.name')
end)

test('S4: propertyNames constrains object keys', function()
  local loaded = load_schema([[
options:
  mapping:
    type: object
    propertyNames: "^[a-z]+$"
]])
  local valid, errors, _, _, findings = schema.validate({ mapping = { Bad = 'x' } }, loaded.options)
  assert_false(valid)
  assert_contains(errors, 'mapping.Bad')
  assert_eq(findings[1].keyword, 'propertyNames', 'the keyword is recorded structurally')
end)

test('S4: dependentRequired is enforced', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    dependentRequired:
      user:
        - password
    properties:
      user:
        type: string
      password:
        type: string
]])
  local valid, errors = schema.validate({ auth = { user = 'me' } }, loaded.options)
  assert_false(valid)
  assert_contains(errors, 'password')

  local ok_valid, ok_errors = schema.validate(
    { auth = { user = 'me', password = 'secret' } }, loaded.options)
  assert_valid(ok_valid, ok_errors)
end)

test('dependentRequired sees a value supplied under an alias', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    dependentRequired:
      user:
        - password
    properties:
      user:
        type: string
      password:
        type: string
        aliases:
          - pass
]])
  local valid, errors = schema.validate(
    { auth = { user = 'me', pass = 'secret' } }, loaded.options)
  assert_valid(valid, errors)
end)

test('dependentRequired still reports a genuinely missing dependent', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    dependentRequired:
      user:
        - password
    properties:
      user:
        type: string
      password:
        type: string
]])
  local valid, errors = schema.validate({ auth = { user = 'me' } }, loaded.options)
  assert_false(valid, 'a missing dependent should be reported')
  assert_contains(errors, 'password')
end)

test('a trigger key filled by its own default does not fire dependentRequired', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    dependentRequired:
      user:
        - password
    properties:
      user:
        type: string
        default: anonymous
      password:
        type: string
]])
  local valid, errors, _, merged = schema.validate({ auth = {} }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.auth.user, 'anonymous', 'the default is still applied')
end)

test('a trigger key the author supplied still fires dependentRequired', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    dependentRequired:
      user:
        - password
    properties:
      user:
        type: string
        default: anonymous
      password:
        type: string
]])
  local valid, errors = schema.validate({ auth = { user = 'me' } }, loaded.options)
  assert_false(valid, 'a supplied trigger fires even when the field has a default')
  assert_contains(errors, 'password')
end)

test('a dependent filled only by its own default does not satisfy the requirement', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    dependentRequired:
      user:
        - password
    properties:
      user:
        type: string
      password:
        type: string
        default: letmein
]])
  local valid, errors = schema.validate({ auth = { user = 'me' } }, loaded.options)
  assert_false(valid, 'a dependent that holds only a default is not present')
  assert_contains(errors, 'password')
end)

test('a dependent the author supplied satisfies the requirement', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    dependentRequired:
      user:
        - password
    properties:
      user:
        type: string
      password:
        type: string
        default: letmein
]])
  local valid, errors = schema.validate(
    { auth = { user = 'me', password = 'secret' } }, loaded.options)
  assert_valid(valid, errors)
end)

test('nested properties contribute defaults and coercion to merged', function()
  local loaded = load_schema([[
options:
  layout:
    type: object
    properties:
      columns:
        type: number
        default: 2
      gap:
        type: number
]])
  local valid, errors, _, merged = schema.validate({ layout = {} }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.layout.columns, 2, 'a nested default is applied')

  local ok, errs, _, coerced = schema.validate({ layout = { gap = '3' } }, loaded.options)
  assert_valid(ok, errs)
  assert_eq(coerced.layout.gap, 3, 'a nested value is coerced')
  assert_eq(type(coerced.layout.gap), 'number', 'and stored as a number')
end)

local NESTED_DEFAULTS = [[
options:
  hotfix:
    type: object
    additionalProperties: false
    properties:
      code-annotations:
        type: [boolean, object]
        default: true
        properties:
          enabled:
            type: boolean
      skylighting:
        type: [boolean, object]
        default: true
        properties:
          enabled:
            type: boolean
]]

test('an absent object without a default is built from its property defaults', function()
  local loaded = load_schema(NESTED_DEFAULTS)
  local valid, errors, warnings, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'filling defaults reports nothing')
  assert_eq(type(merged.hotfix), 'table', 'the object is filled')
  assert_eq(merged.hotfix['code-annotations'], true, 'first nested default')
  assert_eq(merged.hotfix.skylighting, true, 'second nested default')
end)

test('a written object still takes the defaults of the properties it omits', function()
  local loaded = load_schema(NESTED_DEFAULTS)
  local valid, errors, _, merged = schema.validate({ hotfix = { skylighting = false } }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.hotfix['code-annotations'], true, 'omitted property takes its default')
  assert_eq(merged.hotfix.skylighting, false, 'written property is kept')
end)

test('an absent object whose properties declare no default stays absent', function()
  local loaded = load_schema([[
options:
  layout:
    type: object
    properties:
      columns:
        type: number
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.layout, nil, 'no default, no object')
end)

test('an absent object with its own default keeps that default', function()
  local loaded = load_schema([[
options:
  layout:
    type: object
    default:
      columns: 4
    properties:
      columns:
        type: number
        default: 2
      gap:
        type: number
        default: 1
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.layout.columns, 4, 'the own default wins')
  assert_eq(merged.layout.gap, 1, 'a key the own default omits takes its property default')
end)

test('a built object is not checked against keywords of the object itself', function()
  local loaded = load_schema([[
options:
  layout:
    type: object
    propertyNames: "^[a-z]+$"
    properties:
      Gap:
        type: number
        default: 1
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.layout.Gap, 1, 'the object is built')

  local written = schema.validate({ layout = { Gap = 2 } }, loaded.options)
  assert_false(written, 'a written object is checked')
end)

test('defaults deeper down build every absent object on the way', function()
  local loaded = load_schema([[
options:
  outer:
    type: object
    properties:
      inner:
        type: object
        properties:
          depth:
            type: number
            default: 3
      empty:
        type: object
        properties:
          nothing:
            type: string
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.outer.inner.depth, 3, 'the deep default is reached')
  assert_eq(merged.outer.empty, nil, 'a branch without defaults stays absent')
end)

test('a required property inside an object built from defaults is not reported', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    properties:
      user:
        type: string
        default: anonymous
      token:
        type: string
        required: true
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.auth.user, 'anonymous', 'the default is applied')

  local written = schema.validate({ auth = { user = 'me' } }, loaded.options)
  assert_false(written, 'a written object is still checked for required properties')
end)

test('a required member under an object default inside a built object is not reported', function()
  local loaded = load_schema([[
options:
  outer:
    type: object
    properties:
      inner:
        type: object
        default: {}
        properties:
          token:
            type: string
            required: true
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(type(merged.outer.inner), 'table', 'the object default is applied')
end)

test('a descriptor whose type does not admit an object is not built from defaults', function()
  local loaded = load_schema([[
options:
  label:
    type: string
    properties:
      inner:
        type: number
        default: 1
]])
  local valid, errors, warnings, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'nothing is reported')
  assert_eq(merged.label, nil, 'the string option stays absent')
end)

test('only a descriptor of type object is built from defaults', function()
  local loaded = load_schema([[
options:
  either:
    type: [boolean, object]
    properties:
      enabled:
        type: boolean
        default: true
  untyped:
    properties:
      enabled:
        type: boolean
        default: true
  listed:
    type: [object]
    properties:
      enabled:
        type: boolean
        default: true
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.either, nil, 'a type that admits another type stays absent')
  assert_eq(merged.untyped, nil, 'a descriptor without a type stays absent')
  assert_eq(merged.listed.enabled, true, 'a list that names object alone is built')
end)

test('an object attribute built from defaults does not satisfy a shortcode required list', function()
  local loaded = load_schema([[
shortcodes:
  demo:
    required:
      - opts
    attributes:
      opts:
        type: object
        properties:
          size:
            type: string
            default: small
]])
  local valid, errors, _, merged = schema.validate_shortcode('demo', {}, {}, loaded.shortcodes.demo)
  assert_false(valid, 'the required attribute is missing')
  assert_contains(errors, 'opts', 'the attribute is named')
  assert_eq(merged.attributes.opts.size, 'small', 'the built object is still handed over')
end)

test('a required object built only from property defaults is still missing', function()
  local loaded = load_schema([[
options:
  auth:
    type: object
    required: true
    properties:
      user:
        type: string
        default: anonymous
]])
  local valid, errors = schema.validate({}, loaded.options)
  assert_false(valid, 'property defaults do not stand for the object')
  assert_contains(errors, 'auth', 'the object is named')
end)

test('a bad property default is reported when the object is built from defaults', function()
  local loaded = load_schema([[
options:
  layout:
    type: object
    properties:
      columns:
        type: number
        minimum: 1
        default: 0
]])
  local valid, errors = schema.validate({}, loaded.options)
  assert_false(valid, 'the default breaks its own minimum')
  assert_contains(errors, 'layout.columns', 'the nested path is named')
end)

test('a value given under an alias leaves only the canonical key', function()
  local loaded = load_schema([[
options:
  colour:
    type: number
    aliases:
      - color
]])
  local _, _, _, merged = schema.validate({ color = '30' }, loaded.options)
  assert_eq(merged.colour, 30, 'canonical key holds the coerced value')
  assert_eq(merged.color, nil, 'the alias key is not left behind')
end)

test('a value given under the other spelling leaves only the canonical key', function()
  local loaded = load_schema([[
options:
  typst-cache-max-age:
    type: number
]])
  local _, _, _, merged = schema.validate({ ['typst_cache_max_age'] = '30' }, loaded.options)
  assert_eq(merged['typst-cache-max-age'], 30, 'canonical key holds the value')
  assert_eq(merged['typst_cache_max_age'], nil, 'the variant spelling is not left behind')
end)

test('a value given under the hyphen spelling of an underscore-declared name still merges', function()
  -- `_lookup` only parses its underscore-to-hyphen replacement string once a
  -- match is found, which only happens when the key it is given contains an
  -- underscore. Before the fix that replacement string was invalid, so this
  -- direction raised instead of returning nil.
  local loaded = load_schema([[
options:
  typst_cache_max_age:
    type: number
]])
  local valid, errors, _, merged = schema.validate({ ['typst-cache-max-age'] = '30' }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.typst_cache_max_age, 30, 'canonical key holds the value')
  assert_eq(merged['typst-cache-max-age'], nil, 'the variant spelling is not left behind')
end)

test('a leading YAML document marker is accepted', function()
  local loaded = load_schema([[
---
options:
  a:
    type: string
    default: set
]])
  local _, _, _, merged = schema.validate({}, loaded.options)
  assert_eq(merged.a, 'set', 'the single document is parsed')
end)

test('a second YAML document is refused', function()
  local path = os.tmpname()
  local handle = assert(io.open(path, 'w'))
  handle:write('options:\n  a:\n    type: string\n---\noptions:\n  b:\n    type: string\n')
  handle:close()
  local loaded, err = schema.load_schema(path)
  os.remove(path)
  assert_eq(loaded, nil, 'a second document is refused')
  assert_contains(tostring(err), 'document')
end)

test('type object rejects an array but accepts an empty table', function()
  local loaded = load_schema([[
options:
  thing:
    type: object
]])
  assert_false((schema.validate({ thing = { 'a', 'b' } }, loaded.options)), 'an array is not an object')
  local valid, errors = schema.validate({ thing = {} }, loaded.options)
  assert_valid(valid, errors, 'an empty table is still an object')
end)

test('uniqueItems distinguishes a number from its string form', function()
  local loaded = load_schema([[
options:
  mixed:
    type: array
    uniqueItems: true
]])
  local valid, errors = schema.validate({ mixed = { 1, '1' } }, loaded.options)
  assert_valid(valid, errors, '1 and "1" are different items')
end)

test('the duplicate item message names the value alone', function()
  local loaded = load_schema([[
options:
  preload:
    type: array
    uniqueItems: true
    items:
      type: string
]])
  local valid, errors = schema.validate({ preload = { 'a', 'a' } }, loaded.options)
  assert_false(valid, 'a repeated item should be reported')
  local joined = table.concat(errors, ' | ')
  assert_true(joined:find('\0', 1, true) == nil, 'the message must not hold a NUL byte')
  assert_true(joined:find('string', 1, true) == nil, 'the message must not name the Lua type')
  assert_contains(errors, 'a')
end)

test('uniqueItems distinguishes an empty string from a pair of quote characters', function()
  local loaded = load_schema([[
options:
  marks:
    type: array
    uniqueItems: true
    items:
      type: string
]])
  local valid, errors = schema.validate({ marks = { '', '""' } }, loaded.options)
  assert_valid(valid, errors, 'an empty string and the string \'""\' are different items')
end)

test('uniqueItems reports a repeated empty string as ""', function()
  local loaded = load_schema([[
options:
  marks:
    type: array
    uniqueItems: true
    items:
      type: string
]])
  local valid, errors = schema.validate({ marks = { '', '' } }, loaded.options)
  assert_false(valid, 'a repeated empty string should be reported')
  assert_contains(errors, 'but "" appears more than once')
end)

test('minLength and maxLength count characters, not bytes', function()
  local loaded = load_schema([[
options:
  glyph:
    type: string
    maxLength: 1
]])
  local valid, errors = schema.validate({ glyph = '\u{25CF}' }, loaded.options)
  assert_valid(valid, errors, 'a single multi-byte character is one character')
end)

test('a block scalar with an indentation indicator is refused, not swallowed', function()
  local path = os.tmpname()
  local handle = assert(io.open(path, 'w'))
  handle:write('options:\n  a:\n    description: |2\n      text\n    type: string\n')
  handle:close()
  local loaded, err = schema.load_schema(path)
  os.remove(path)
  assert_eq(loaded, nil, 'the indicator is reported')
  assert_contains(tostring(err), 'indentation indicator')
end)

test('an empty sequence item is refused rather than shifting later items', function()
  local path = os.tmpname()
  local handle = assert(io.open(path, 'w'))
  handle:write('options:\n  a:\n    type: string\n    aliases:\n      -\n      - second\n')
  handle:close()
  local loaded, err = schema.load_schema(path)
  os.remove(path)
  assert_eq(loaded, nil, 'an empty item is reported')
  assert_contains(tostring(err), 'empty')
end)

test('a block sequence may sit at the column of its key', function()
  local loaded = load_schema([[
options:
  colour:
    type: string
    aliases:
    - color
]])
  local aliases = loaded.options.colour.aliases
  assert_eq(type(aliases), 'table', 'aliases should parse to a table')
  assert_eq(#aliases, 1, 'aliases should hold one entry')
  assert_eq(aliases[1], 'color', 'the alias should be "color"')
end)

test('an indented block sequence still parses', function()
  local loaded = load_schema([[
options:
  colour:
    type: string
    aliases:
      - color
]])
  assert_eq(loaded.options.colour.aliases[1], 'color', 'the alias should be "color"')
end)

-- ============================================================================
-- STRUCTURE AND ENTRY POINTS
-- ============================================================================

test('S5: an unknown option is reported by default', function()
  local loaded = load_schema([[
options:
  mode:
    type: string
]])
  local valid, _, warnings = schema.validate({ mod = 'svg' }, loaded.options)
  assert_true(valid, 'an unknown key is a warning, not an error')
  assert_contains(warnings, 'mod')
end)

test('S5: aliases claim their key and resolve the value', function()
  local loaded = load_schema([[
options:
  colour:
    type: string
    aliases:
      - color
]])
  local valid, errors, warnings, merged = schema.validate({ color = 'red' }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.colour, 'red', 'alias resolved')
  assert_eq(#warnings, 0, 'an alias is not an unknown key')
end)

test('S6: validate_shortcode covers arguments, attributes and required', function()
  local loaded = load_schema([[
shortcodes:
  iconify:
    required:
      - size
    arguments:
      - name: set-or-icon
        type: string
        required: true
      - name: icon
        type: string
    attributes:
      size:
        type: string
      mode:
        type: string
        enum: [svg, style, bg, mask]
]])
  local entry = loaded.shortcodes.iconify

  local valid, errors, _, merged = schema.validate_shortcode(
    'iconify', { 'mdi:home' }, { size = '2x', mode = 'svg' }, entry)
  assert_valid(valid, errors)
  assert_eq(merged.arguments['set-or-icon'], 'mdi:home')
  assert_eq(merged.attributes.size, '2x')

  local missing_valid, missing_errors = schema.validate_shortcode(
    'iconify', {}, { size = '2x' }, entry)
  assert_false(missing_valid, 'a required argument is enforced')
  assert_contains(missing_errors, 'set-or-icon')

  local required_valid, required_errors = schema.validate_shortcode(
    'iconify', { 'mdi:home' }, {}, entry)
  assert_false(required_valid, 'the parent-level required list is enforced')
  assert_contains(required_errors, 'iconify.size')

  local enum_valid, enum_errors = schema.validate_shortcode(
    'iconify', { 'mdi:home' }, { size = '2x', mode = 'nope' }, entry)
  assert_false(enum_valid)
  assert_contains(enum_errors, 'iconify.mode')
end)

test('S6: an unknown shortcode attribute is reported', function()
  local loaded = load_schema([[
shortcodes:
  iconify:
    attributes:
      aria-hidden:
        type: string
]])
  local _, _, warnings = schema.validate_shortcode(
    'iconify', {}, { ['arai-hidden'] = 'true' }, loaded.shortcodes.iconify)
  assert_contains(warnings, 'arai-hidden', 'the typo is surfaced')
end)

test('shortcode required works without an attributes block', function()
  local loaded = load_schema([[
shortcodes:
  demo:
    required:
      - icon
]])
  local valid, errors = schema.validate_shortcode(
    'demo', {}, { icon = 'star' }, loaded.shortcodes.demo)
  assert_valid(valid, errors)
end)

test('shortcode required still reports a missing attribute', function()
  local loaded = load_schema([[
shortcodes:
  demo:
    required:
      - icon
]])
  local valid, errors = schema.validate_shortcode('demo', {}, {}, loaded.shortcodes.demo)
  assert_false(valid, 'a missing required attribute should be reported')
  assert_contains(errors, 'icon')
end)

test('shortcode required reads the merged attributes when the entry declares them', function()
  -- `replaceWith` forwards the value and clears the old key, so the old
  -- spelling is genuinely absent once the attributes are merged. Reading the
  -- caller's raw arguments instead let it satisfy the requirement.
  local loaded = load_schema([[
shortcodes:
  demo:
    attributes:
      old-name:
        type: string
        deprecated:
          since: "1.2.0"
          replaceWith: new-name
      new-name:
        type: string
    required:
      - old-name
]])
  local valid, errors = schema.validate_shortcode(
    'demo', {}, { ['old-name'] = 'carried' }, loaded.shortcodes.demo)
  assert_false(valid, 'a key cleared by replaceWith no longer satisfies required')
  assert_contains(errors, 'old-name')
end)

test('shortcode required accepts a value supplied under a declared alias', function()
  -- An alias resolves to its canonical field and the alias spelling is
  -- cleared from the merged attributes, the way `_validate_map` clears a
  -- deprecated key. Unlike `replaceWith`, the value is still present, under
  -- the canonical name, so `required` must find it there.
  local loaded = load_schema([[
shortcodes:
  demo:
    attributes:
      new-name:
        type: string
        aliases:
          - legacy-name
    required:
      - legacy-name
]])
  local valid, errors = schema.validate_shortcode(
    'demo', {}, { ['legacy-name'] = 'carried' }, loaded.shortcodes.demo)
  assert_valid(valid, errors)
end)

test('shortcode required matches an alias under its other spelling too', function()
  -- `required` is read from the schema author, and a caller's raw argument
  -- carries its own spelling. The match between them has to go through
  -- `_lookup`, the same way every other name comparison in this module does,
  -- so a hyphen in one and an underscore in the other still match.
  local loaded = load_schema([[
shortcodes:
  demo:
    attributes:
      new-name:
        type: string
        aliases:
          - legacy-name
    required:
      - legacy_name
]])
  local valid, errors = schema.validate_shortcode(
    'demo', {}, { ['legacy-name'] = 'carried' }, loaded.shortcodes.demo)
  assert_valid(valid, errors)
end)

test('shortcode required still reports a missing alias name', function()
  -- Matching the spelling is not enough: `_required_satisfied` also has to
  -- confirm the canonical field actually holds a value, not merely that the
  -- required name is one of its declared aliases.
  local loaded = load_schema([[
shortcodes:
  demo:
    attributes:
      new-name:
        type: string
        aliases:
          - legacy-name
    required:
      - legacy-name
]])
  local valid, errors = schema.validate_shortcode('demo', {}, {}, loaded.shortcodes.demo)
  assert_false(valid, 'an alias name with no supplied value is still missing')
  assert_contains(errors, 'legacy-name')
end)

test('a required name follows the value when another attribute claims it', function()
  -- Two attributes name the same spelling: `colour` is declared, and `shade`
  -- lists `colour` among its aliases. Whichever order `pairs` yields them in,
  -- `shade` claims the supplied value and the merge empties `colour`, so a
  -- required `colour` has to resolve to `shade` to find it. A spelling map
  -- that let the declaration outrank the claim would send the check to the
  -- field the merge had just emptied and report a supplied value as missing.
  local loaded = load_schema([[
shortcodes:
  demo:
    attributes:
      colour:
        type: string
      shade:
        type: string
        aliases:
          - colour
    required:
      - colour
]])
  local valid, errors, warnings = schema.validate_shortcode(
    'demo', {}, { colour = 'red' }, loaded.shortcodes.demo)
  assert_valid(valid, errors)
  -- The schema is what is wrong here, so the author is told. Which of the two
  -- accepts the spelling is not decidable from the schema, and resolving it in
  -- silence would hide that.
  assert_contains(warnings, 'is declared by both')
  assert_contains(warnings, 'colour')
end)

test('a spelling declared by two attributes with no value is reported', function()
  -- The same contested schema with nothing supplied. The warning does not
  -- depend on a value arriving, because the schema is ambiguous either way.
  local loaded = load_schema([[
shortcodes:
  demo:
    attributes:
      colour:
        type: string
      shade:
        type: string
        aliases:
          - colour
]])
  local _, _, warnings = schema.validate_shortcode('demo', {}, {}, loaded.shortcodes.demo)
  assert_contains(warnings, 'is declared by both')
end)

test('a contest between the two spellings of one name is reported', function()
  -- `line_width` and `line-width` sit under different keys, so a raw index
  -- would see no contest. They reach the same document key at merge time,
  -- because every name in this module resolves through both spellings, so
  -- they contest as directly as an exact match does.
  local loaded = load_schema([[
shortcodes:
  demo:
    attributes:
      line_width:
        type: string
      stroke:
        type: string
        aliases:
          - line-width
]])
  local _, _, warnings = schema.validate_shortcode('demo', {}, {}, loaded.shortcodes.demo)
  assert_contains(warnings, 'is declared by both')
end)

test('S7: validate_attributes checks declared keys and ignores the rest', function()
  local loaded = load_schema([[
attributes:
  typst:
    format:
      type: string
      enum: [png, svg, pdf, html]
    dpi:
      type: integer
      exclusiveMinimum: 0
]])
  local valid, errors, warnings, merged = schema.validate_attributes(
    { format = 'png', dpi = '300', ['layout-ncol'] = '2' }, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'a foreign Pandoc attribute is not reported')
  assert_eq(merged.dpi, 300, 'a declared attribute is coerced')

  local bad_valid, bad_errors = schema.validate_attributes(
    { format = 'gif' }, 'typst', loaded)
  assert_false(bad_valid)
  assert_contains(bad_errors, 'typst.format')
end)

test('S7: validate_attributes on an undeclared group is a no-op', function()
  local loaded = load_schema([[
attributes:
  typst:
    format:
      type: string
]])
  local valid, errors = schema.validate_attributes({ anything = 'goes' }, 'other', loaded)
  assert_valid(valid, errors)
end)

local element_schema_yaml = [[
attributes:
  _any:
    shared:
      type: boolean
      default: false
  Div:
    kind:
      type: string
      default: div
  panel-tabset:
    tab-active:
      type: integer
      default: 0
  other:
    size:
      type: integer
classes:
  panel-tabset: {}
  other: {}
  bare: {}
]]

test('E1: validate_element checks _any, the element type and each declared class', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors, warnings, merged = schema.validate_element(
    'Div', { 'panel-tabset' }, nil, { ['tab-active'] = '2' }, loaded)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'no warnings')
  assert_eq(merged['tab-active'], 2, 'the class group coerces its attribute')
  assert_eq(merged.kind, 'div', 'the element type group applies its default')
  assert_eq(merged.shared, false, 'the _any group applies its default')
end)

test('E2: a wrongly typed attribute under a class group is an error', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors = schema.validate_element(
    'Div', { 'panel-tabset' }, nil, { ['tab-active'] = 'x' }, loaded)
  assert_false(valid)
  assert_eq(#errors, 1, 'one error')
  assert_contains(errors, 'tab-active')
end)

test('E3: two declared classes apply in the element\'s order', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors, _, merged = schema.validate_element(
    'Div', { 'other', 'panel-tabset' }, nil, { size = '3', ['tab-active'] = '1' }, loaded)
  assert_valid(valid, errors)
  assert_eq(merged.size, 3, 'the first class group applies')
  assert_eq(merged['tab-active'], 1, 'the second class group applies')
end)

test('E4: a later group\'s default does not overwrite a set value', function()
  local loaded = load_schema([[
attributes:
  Div:
    mode:
      type: string
      default: a
  panel-tabset:
    mode:
      type: string
      default: b
classes:
  panel-tabset: {}
]])
  local valid, errors, _, merged = schema.validate_element(
    'Div', { 'panel-tabset' }, nil, { mode = 'z' }, loaded)
  assert_valid(valid, errors)
  assert_eq(merged.mode, 'z', 'the value the element set is kept')
end)

test('E5: a declared class with no group, and an undeclared class, check _any and the type only', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors, warnings, merged = schema.validate_element(
    'Div', { 'bare', 'unknown-class' }, nil, {}, loaded)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'no warnings')
  assert_eq(merged.kind, 'div', 'the element type group applies')
  assert_eq(merged['tab-active'], nil, 'no class group applies')
end)

test('E6: an unknown attribute is ignored', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors, warnings, merged = schema.validate_element(
    'Div', { 'panel-tabset' }, nil, { ['data-x'] = '1' }, loaded)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'an undeclared attribute is not reported')
  assert_eq(merged['data-x'], '1', 'an undeclared attribute is kept as written')
end)

test('E7: unknown = warn reports only a key that no applied group declares', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors, warnings = schema.validate_element(
    'Div', { 'panel-tabset' }, nil, { kind = 'x', ['tab-active'] = '1', ['data-x'] = '1' }, loaded,
    { unknown = 'warn' })
  assert_valid(valid, errors)
  assert_eq(#warnings, 1, 'one warning')
  assert_eq(warnings[1], 'panel-tabset.data-x: is not a recognised key and was ignored.',
    'the most specific applied group prefixes the key')
end)

test('E8: an alias that a later group declares is not reported as unknown', function()
  local loaded = load_schema([[
attributes:
  _any:
    shared:
      type: boolean
  panel-tabset:
    tab-active:
      type: integer
      aliases:
        - active
classes:
  panel-tabset: {}
]])
  local valid, errors, warnings, merged = schema.validate_element(
    'Div', { 'panel-tabset' }, nil, { active = '2' }, loaded, { unknown = 'warn' })
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'the alias is claimed by the class group')
  assert_eq(merged['tab-active'], 2, 'the alias moves to the declared name')
  assert_eq(merged.active, nil, 'the alias spelling is cleared')
end)

test('E9: validate_attributes takes a list of groups and applies each once', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors, _, merged = schema.validate_attributes(
    { size = '3' }, { 'other', 'Div', 'other' }, loaded)
  assert_valid(valid, errors)
  assert_eq(merged.size, 3, 'the first group applies')
  assert_eq(merged.kind, 'div', 'the second group applies')
end)

test('E11: the most specific group owns a field it shares with _any', function()
  local loaded = load_schema([[
attributes:
  _any:
    width:
      type: integer
      default: 0
    mode:
      type: string
      default: a
      deprecated: true
  Div:
    width:
      type: integer
      minimum: 1
  panel-tabset:
    mode:
      type: string
      default: b
]])
  local valid, errors, warnings, merged = schema.validate_element('Div', { 'panel-tabset' }, nil, {}, loaded)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'a field owned by a specific group is not checked again by _any')
  assert_eq(merged.width, nil, 'the default of _any does not fill a field the element type owns')
  assert_eq(merged.mode, 'b', 'the class group default wins over the _any default')

  local bad_valid, bad_errors = schema.validate_element('Div', {}, nil, { width = '0' }, loaded)
  assert_false(bad_valid)
  assert_eq(#bad_errors, 1, 'one finding for one attribute')
  assert_contains(bad_errors, 'Div.width')
end)

test('E14: a later group\'s alias does not take a field an earlier group owns', function()
  local loaded = load_schema([[
attributes:
  _any:
    colour:
      type: string
      enum: [blue]
      aliases:
        - color
  panel:
    color:
      type: string
]])
  local valid, errors, warnings, merged = schema.validate_element('Div', { 'panel' }, nil, { color = 'red' }, loaded)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'no warnings')
  assert_eq(merged.color, 'red', 'the owning group keeps the value under its name')
  assert_eq(merged.colour, nil, 'the later group does not move the value')
end)

test('E15: a field skipped for a shared alias is still a known key', function()
  local loaded = load_schema([[
attributes:
  panel:
    f1:
      type: string
      aliases:
        - shared
  Div:
    f2:
      type: integer
      aliases:
        - shared
]])
  local valid, errors, warnings, merged = schema.validate_element(
    'Div', { 'panel' }, nil, { f2 = 'x' }, loaded, { unknown = 'warn' })
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'the skipped field is not reported as unknown')
  assert_eq(merged.f2, 'x', 'the skipped field keeps the written value')
end)

test('E16: a later deprecated field does not forward to a field an earlier group owns', function()
  local loaded = load_schema([[
attributes:
  panel:
    color:
      type: string
      enum: [blue]
  _any:
    old-color:
      type: string
      deprecated:
        replaceWith: color
]])
  local valid, errors, warnings, merged = schema.validate_element(
    'Div', { 'panel' }, nil, { ['old-color'] = 'red' }, loaded, { unknown = 'warn' })
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'the later group skips the deprecated field entirely')
  assert_eq(merged.color, nil, 'the owned field is not filled without its checks')
  assert_eq(merged['old-color'], 'red', 'the written value stays where the author put it')
end)

test('E17: findings name the schema group key, not the document casing', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors, warnings = schema.validate_element(
    'Div', { 'Panel-Tabset' }, nil, { ['tab-active'] = 'x', ['data-x'] = '1' }, loaded, { unknown = 'warn' })
  assert_false(valid)
  assert_contains(errors, 'panel-tabset.tab-active')
  assert_eq(#warnings, 1, 'one warning')
  assert_eq(warnings[1], 'panel-tabset.data-x: is not a recognised key and was ignored.',
    'the unknown key is prefixed with the schema key')
end)

test('E12: the identifier prefix selects a group before the element type', function()
  local loaded = load_schema([[
attributes:
  Div:
    size:
      type: string
  modal:
    size:
      type: integer
      default: 1
]])
  local valid, errors, _, merged = schema.validate_element('Div', {}, 'modal-example', { size = '3' }, loaded)
  assert_valid(valid, errors)
  assert_eq(merged.size, 3, 'the identifier prefix group owns the field')

  local _, _, _, plain = schema.validate_element('Div', {}, 'modal', {}, loaded)
  assert_eq(plain.size, nil, 'an identifier with no hyphen has no prefix')
end)

test('E13: group keys match without regard to case', function()
  local loaded = load_schema([[
attributes:
  codeblock:
    lines:
      type: integer
      default: 5
]])
  local _, _, _, merged = schema.validate_element('CodeBlock', {}, nil, {}, loaded)
  assert_eq(merged.lines, 5, 'the lower-case group applies to CodeBlock')
  local valid, errors = schema.validate_element('CodeBlock', {}, nil, { lines = 'x' }, loaded)
  assert_false(valid)
  assert_contains(errors, 'lines')
end)

test('E10: unknown = error reports nothing when no group applies', function()
  local loaded = load_schema(element_schema_yaml)
  local valid, errors = schema.validate_element(
    nil, { 'bare' }, nil, { ['data-x'] = '1' }, load_schema('attributes: {}\n'), { unknown = 'error' })
  assert_valid(valid, errors)
  local _, any_errors = schema.validate_element(
    nil, {}, nil, { ['data-x'] = '1' }, loaded, { unknown = 'error' })
  assert_eq(#any_errors, 1, 'the _any group applies, so the key is reported')
  assert_contains(any_errors, 'data-x')
end)

test('validate_cells coerces and checks the options of one cell language', function()
  local loaded = load_schema([[
cells:
  typst:
    options:
      format:
        type: string
        enum: [png, svg]
      dpi:
        type: integer
]])
  local valid, errors, _, merged = schema.validate_cells({ dpi = '300' }, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(merged.dpi, 300, 'a cell option is coerced')

  local bad_valid, bad_errors = schema.validate_cells({ format = 'gif' }, 'typst', loaded)
  assert_false(bad_valid)
  assert_contains(bad_errors, 'typst.format')
end)

test('validate_cells finds a group by hyphen or underscore spelling', function()
  local loaded = load_schema([[
cells:
  my-lang:
    options:
      dpi:
        type: integer
]])
  local _, _, _, merged = schema.validate_cells({ dpi = '300' }, 'my_lang', loaded)
  assert_eq(merged.dpi, 300, 'the hyphenated group applies')
end)

test('validate_cells prefers the exact language over a case-insensitive match', function()
  local loaded = load_schema([[
cells:
  Typst:
    options:
      dpi:
        type: string
  typst:
    options:
      dpi:
        type: integer
]])
  local _, _, _, merged = schema.validate_cells({ dpi = '300' }, 'typst', loaded)
  assert_eq(merged.dpi, 300, 'the exact entry applies')
end)

test('validate_cells treats an alias and a deprecated option as validate_attributes does', function()
  local loaded = load_schema([[
cells:
  typst:
    options:
      fig-width:
        type: number
        aliases: [width]
      old:
        type: string
        deprecated: true
attributes:
  typst:
    fig-width:
      type: number
      aliases: [width]
    old:
      type: string
      deprecated: true
]])
  local values = { width = '4', old = 'x' }
  local _, cell_errors, cell_warnings, cell_merged = schema.validate_cells(values, 'typst', loaded)
  local _, attr_errors, attr_warnings, attr_merged = schema.validate_attributes(values, 'typst', loaded)
  assert_eq(cell_merged['fig-width'], 4, 'the alias moves to the declared name')
  assert_eq(cell_merged['fig-width'], attr_merged['fig-width'])
  assert_eq(#cell_errors, #attr_errors)
  assert_eq(#cell_warnings, #attr_warnings)
  assert_true(#cell_warnings > 0, 'the deprecation is reported')
end)

test('validate_cells reports a required option that is absent', function()
  local loaded = load_schema([[
cells:
  typst:
    options:
      label:
        type: string
        required: true
]])
  local valid, errors = schema.validate_cells({}, 'typst', loaded)
  assert_false(valid)
  assert_contains(errors, 'typst.label')
end)

test('validate_cells on an undeclared language is a no-op', function()
  local loaded = load_schema([[
cells:
  typst:
    options:
      dpi:
        type: integer
]])
  local valid, errors, _, merged = schema.validate_cells({ echo = 'false' }, 'python', loaded)
  assert_valid(valid, errors)
  assert_eq(merged.echo, 'false', 'the values are returned unchanged')

  local declared_valid, declared_errors = schema.validate_cells({ echo = 'false' }, 'typst', loaded)
  assert_valid(declared_valid, declared_errors)
end)

test('validate_cells matches the language case-insensitively', function()
  local loaded = load_schema([[
cells:
  typst:
    options:
      dpi:
        type: integer
]])
  local _, _, _, merged = schema.validate_cells({ dpi = '300' }, 'Typst', loaded)
  assert_eq(merged.dpi, 300, 'the lower-case entry applies to Typst')
end)

test('validate_attributes does not read the cells section', function()
  local loaded = load_schema([[
cells:
  typst:
    options:
      dpi:
        type: integer
]])
  local valid, errors, _, merged = schema.validate_attributes({ dpi = 'abc' }, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(merged.dpi, 'abc', 'no coercion happens')
end)

test('S7: validate_format checks one output format', function()
  local loaded = load_schema([[
formats:
  typst:
    paper:
      type: string
      enum: [a4, letter]
]])
  -- Quarto merges the options of the selected format into the top level of
  -- the metadata, so that is where the values are read from.
  local meta = pandoc.read('---\npaper: a4\n---\n', 'markdown').meta
  local valid, errors, _, merged = schema.validate_format(meta, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(merged.paper, 'a4')

  local bad_meta = pandoc.read('---\npaper: a3\n---\n', 'markdown').meta
  local bad_valid, bad_errors = schema.validate_format(bad_meta, 'typst', loaded)
  assert_false(bad_valid)
  assert_contains(bad_errors, 'typst.paper')
end)

test('S7: validate_format ignores the format name as a metadata key', function()
  local loaded = load_schema([[
formats:
  typst:
    paper:
      type: string
      enum: [a4, letter]
]])
  local meta = pandoc.read('---\ntypst:\n  paper: a3\n---\n', 'markdown').meta
  local valid, errors, _, merged = schema.validate_format(meta, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(merged.paper, nil, 'a value under the format name is not a format option')
end)

test('S7: validate_format reads an alias and the other spelling', function()
  local loaded = load_schema([[
formats:
  typst:
    page-width:
      type: string
      aliases:
        - width
    paper:
      type: string
]])
  local aliased = pandoc.read('---\nwidth: 21cm\n---\n', 'markdown').meta
  local valid, errors, _, merged = schema.validate_format(aliased, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(merged['page-width'], '21cm', 'an alias lands under the declared name')
  assert_eq(merged.width, nil, 'the alias spelling is not kept as well')

  local underscored = pandoc.read('---\npage_width: 21cm\n---\n', 'markdown').meta
  local other_valid, other_errors, _, other_merged = schema.validate_format(underscored, 'typst', loaded)
  assert_valid(other_valid, other_errors)
  assert_eq(other_merged['page-width'], '21cm', 'the underscore spelling resolves to the declared name')
end)

test('S7: validate_format reports a name that a document wrote twice', function()
  local loaded = load_schema([[
formats:
  typst:
    page-width:
      type: string
      aliases:
        - text-width
]])
  local both_spellings = pandoc.read('---\npage-width: 21cm\npage_width: 12cm\n---\n', 'markdown').meta
  local valid, errors, warnings, merged = schema.validate_format(both_spellings, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(merged['page-width'], '21cm', 'the declared spelling wins')
  assert_eq(merged['page_width'], nil, 'the losing spelling is not kept as well')
  assert_contains(warnings, 'was given as both "page-width" and "page_width"')

  local with_alias = pandoc.read('---\npage-width: 21cm\ntext-width: 12cm\n---\n', 'markdown').meta
  local alias_valid, alias_errors, alias_warnings, alias_merged = schema.validate_format(with_alias, 'typst', loaded)
  assert_valid(alias_valid, alias_errors)
  assert_eq(alias_merged['page-width'], '21cm', 'the declared name wins over an alias')
  assert_eq(alias_merged['text-width'], nil, 'the alias is not kept as well')
  assert_contains(alias_warnings, 'was given as both "page-width" and "text-width"')

  local alias_spellings = pandoc.read('---\ntext-width: 21cm\ntext_width: 12cm\n---\n', 'markdown').meta
  local spelling_valid, spelling_errors, spelling_warnings, spelling_merged =
    schema.validate_format(alias_spellings, 'typst', loaded)
  assert_valid(spelling_valid, spelling_errors)
  assert_eq(spelling_merged['page-width'], '21cm', 'the first spelling of the alias wins')
  assert_contains(spelling_warnings, 'was given as both "text-width" and "text_width"')
end)

test('S7: validate_format reads a schema whose alias is not a string', function()
  -- `no` reads as a boolean and `42` as a number, and a schema file is not
  -- checked against the meta-schema before it is used. A malformed alias is
  -- skipped, as `_lookup` skips it everywhere else, rather than stopping a
  -- render over a configuration file.
  local loaded = load_schema([[
formats:
  typst:
    paper:
      type: string
      aliases: [no, 42]
]])
  local meta = pandoc.read('---\npaper: a4\n---\n', 'markdown').meta
  local valid, errors, _, merged = schema.validate_format(meta, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(merged.paper, 'a4')
end)

test('S7: validate_format reports one name written twice once', function()
  -- The alias is only the other spelling of the name that declares it, which
  -- `_lookup` already reads, so the pair is one mistake and not two.
  local loaded = load_schema([[
formats:
  typst:
    page-width:
      type: string
      aliases:
        - page_width
]])
  local meta = pandoc.read('---\npage-width: 21cm\npage_width: 12cm\n---\n', 'markdown').meta
  local valid, errors, warnings, merged = schema.validate_format(meta, 'typst', loaded)
  assert_valid(valid, errors)
  assert_eq(merged['page-width'], '21cm', 'the declared spelling wins')
  assert_eq(#warnings, 1, 'one mistake is reported once')
  assert_contains(warnings, 'was given as both "page-width" and "page_width"; "page-width" was used.')
end)

test('S7: validate_format keeps an undeclared metadata key out of the merge', function()
  local loaded = load_schema([[
formats:
  typst:
    paper:
      type: string
]])
  local meta = pandoc.read('---\ntitle: A document\npaper: a4\n---\n', 'markdown').meta
  local valid, errors, warnings, merged = schema.validate_format(meta, 'typst', loaded, { unknown = 'warn' })
  assert_valid(valid, errors)
  assert_eq(merged.paper, 'a4')
  assert_eq(merged.title, nil, 'a document key no descriptor declares is not a format option')
  assert_eq(#warnings, 0, 'a document key no descriptor declares raises no warning')
end)

test('S11: a second YAML document is reported clearly', function()
  local path = os.tmpname()
  local handle = assert(io.open(path, 'w'))
  handle:write('options:\n  a:\n    type: string\n---\nstray: true\n')
  handle:close()
  local loaded, err = schema.load_schema(path)
  os.remove(path)
  assert_eq(loaded, nil, 'the file is refused')
  assert_contains(tostring(err), 'multiple YAML documents')
end)

--- Parse YAML text and return the error, failing when the text is accepted.
local function yaml_error(text)
  local value, err = schema._parse_yaml_text(text)
  if err == nil then
    fail('the YAML was accepted: ' .. text)
  end
  assert_eq(value, nil, 'no value is returned with an error')
  return err
end

test('an unescaped double quote inside a double-quoted scalar is refused', function()
  assert_contains(yaml_error('a: "say "hi" now"\n'), 'line 1: unescaped " inside a double-quoted scalar')
end)

test('text after the closing quote of a quoted scalar is named as such', function()
  assert_contains(yaml_error('a: "done" later\n'), 'line 1: text after the closing quote of a double-quoted scalar')
  assert_contains(yaml_error("a: 'done' later\n"), 'line 1: text after the closing quote of a single-quoted scalar')
  assert_contains(yaml_error('a: "x" "y"\n'), 'line 1: text after the closing quote of a double-quoted scalar')
  assert_contains(yaml_error("a: 'x' 'y'\n"), 'line 1: text after the closing quote of a single-quoted scalar')
end)

test('an undoubled single quote inside a single-quoted scalar is refused', function()
  assert_contains(yaml_error("a: 'it's'\n"), "line 1: unescaped ' inside a single-quoted scalar")
end)

test('a quoted scalar whose closing quote is escaped is unterminated', function()
  assert_contains(yaml_error('a: "open \\"\n'), 'unterminated double-quoted scalar')
  assert_contains(yaml_error('a: "open \\\n'), 'unterminated double-quoted scalar')
end)

test('escaped and doubled quotes inside quoted scalars still parse', function()
  local value, err = schema._parse_yaml_text('a: "ok \\"x\\""\nb: \'it\'\'s\'\nc: "tab\\there"\nd: "back\\\\"\n')
  assert_eq(err, nil)
  assert_eq(value.a, 'ok "x"')
  assert_eq(value.b, "it's")
  assert_eq(value.c, 'tab\there')
  assert_eq(value.d, 'back\\')
end)

-- Quarto hands an extension the string "yes", so the schema must read it so too.
test('a bare yes or no is a string, and true or false a boolean', function()
  local value, err = schema._parse_yaml_text(
    'a: yes\nb: no\nc: Yes\nd: No\ne: on\nf: true\ng: False\nh: TRUE\n')
  assert_eq(err, nil)
  assert_eq(value.a, 'yes')
  assert_eq(value.b, 'no')
  assert_eq(value.c, 'Yes')
  assert_eq(value.d, 'No')
  assert_eq(value.e, 'on')
  assert_eq(value.f, true)
  assert_eq(value.g, false)
  assert_eq(value.h, true)
end)

test('a bare yes is a string in flow collections and keys too', function()
  local value, err = schema._parse_yaml_text('a: [yes, no, true]\nno: 1\n')
  assert_eq(err, nil)
  assert_eq(value.a[1], 'yes')
  assert_eq(value.a[2], 'no')
  assert_eq(value.a[3], true)
  assert_eq(value['no'], 1)
end)

test('an unescaped quote is refused in keys and flow collections too', function()
  assert_contains(yaml_error('"a"b"c": 1\n'), 'line 1: unescaped " inside a double-quoted scalar')
  assert_contains(yaml_error('"a"b: 1\n'), 'line 1: text after the closing quote of a double-quoted scalar')
  assert_contains(yaml_error('"a"b": 1\n'), 'line 1: unescaped " inside a double-quoted scalar')
  assert_contains(yaml_error('a:\n  - ["x"y"z"]\n'), 'line 2: unescaped " inside a double-quoted scalar')
  assert_contains(yaml_error('a:\n  - ["x"y]\n'), 'line 2: text after the closing quote of a double-quoted scalar')
  assert_contains(yaml_error('a:\n  - ["x"y"]\n'), 'line 2: unescaped " inside a double-quoted scalar')
  assert_contains(yaml_error("a: {'k'v: 1}\n"), "line 1: text after the closing quote of a single-quoted scalar")
  assert_contains(yaml_error("a: {k: 'a'b'c'}\n"), "line 1: unescaped ' inside a single-quoted scalar")
end)

--- Compare two plain Lua values by content.
local function deep_equal(left, right)
  if type(left) ~= 'table' or type(right) ~= 'table' then
    return left == right
  end
  for key, value in pairs(left) do
    if not deep_equal(value, right[key]) then
      return false
    end
  end
  for key in pairs(right) do
    if left[key] == nil then
      return false
    end
  end
  return true
end

--- Parse YAML text with the schema parser and with Pandoc, and check that
--- both give the expected value for key `a`. The reader turns off `smart`,
--- which would turn a straight quote into a typographic one.
local function assert_like_pandoc(text, expected)
  local value, err = schema._parse_yaml_text(text)
  assert_eq(err, nil, 'the schema parser accepts ' .. text)
  local meta = pandoc.read('---\n' .. text .. '---\n', 'markdown-smart').meta
  local from_pandoc = schema._convert_pandoc_value(meta).a
  assert_true(deep_equal(value.a, expected), 'value of ' .. text)
  assert_true(deep_equal(from_pandoc, expected), 'Pandoc value of ' .. text)
end

test('an apostrophe inside a plain scalar does not open a quote', function()
  assert_like_pandoc("a: [it's, b]\n", { "it's", 'b' })
  assert_like_pandoc("a: it's # c\n", "it's")
  assert_like_pandoc("a: {k: it's}\n", { k = "it's" })
end)

test('a double quote inside a plain scalar does not open a quote', function()
  assert_like_pandoc('a: say "hi"\n', 'say "hi"')
end)

test('a doubled apostrophe inside a single-quoted scalar does not close it', function()
  assert_like_pandoc("a: 'it''s # x'\n", "it's # x")
  assert_like_pandoc("a: ['it''s', b]\n", { "it's", 'b' })
end)

test('a quote after a comma outside a flow collection is plain', function()
  assert_like_pandoc("a: x, 'y # z'\n", "x, 'y")
  assert_like_pandoc("a: [a'b, 'c, d']\n", { "a'b", 'c, d' })
end)

test('a quote at the start of a plain continuation line is plain', function()
  assert_like_pandoc("a: x\n  'y # z'\n", "x 'y")
end)

test('a key after a quote on a plain continuation line ends the scalar', function()
  yaml_error("a: x\n  'y: z'\n")
  local ok = pcall(pandoc.read, "---\na: x\n  'y: z'\n---\n", 'markdown')
  assert_false(ok, 'Pandoc refuses the same text')
end)

test('a quote opens after the colon of a quoted flow key with no space', function()
  assert_like_pandoc('a: {"k":"v,w"}\n', { k = 'v,w' })
  assert_like_pandoc("a: {'k':'v # c'}\n", { k = 'v # c' })
  assert_like_pandoc("a: [x:'b, c']\n", { "x:'b", "c'" })
end)

test('a flow mapping item splits its key like Pandoc does', function()
  assert_like_pandoc('a: {"k: v": w}\n', { ['k: v'] = 'w' })
  assert_like_pandoc("a: {'k: v': w}\n", { ['k: v'] = 'w' })
  assert_like_pandoc('a: {"k":v}\n', { k = 'v' })
  assert_like_pandoc('a: {k:1, b: c}\n', { b = 'c' })
  assert_like_pandoc('a: {k, b: c}\n', { b = 'c' })
  assert_like_pandoc('a: {k:, b: c}\n', { b = 'c' })
  assert_like_pandoc('a: {http://u: "v, w"}\n', { ['http://u'] = 'v, w' })
  assert_like_pandoc('a: {"k: v": {c: d}}\n', { ['k: v'] = { c = 'd' } })
  assert_like_pandoc("a: {it's:x, b: c}\n", { b = 'c' })
  assert_like_pandoc('a: {k: {b: c}}\n', { k = { b = 'c' } })
end)

test('a flow mapping colon may follow a quoted key after whitespace', function()
  assert_like_pandoc('a: {"k" :v}\n', { k = 'v' })
  assert_like_pandoc('a: {"k"\n  :v}\n', { k = 'v' })
  assert_like_pandoc('a: {"k"\n  :"v # w"}\n', { k = 'v # w' })
  assert_like_pandoc('a: {"k" # c\n  :"v # w"}\n', { k = 'v # w' })
  assert_like_pandoc('a: {b: x,\n    "k" # c\n    :"v # w"}\n', { b = 'x', k = 'v # w' })
  assert_like_pandoc('a:\n  - {"k":v}\n', { { k = 'v' } })
  assert_like_pandoc('a: {"k" :"v, w"}\n', { k = 'v, w' })
  assert_like_pandoc('a: {k :v}\n', {})
end)

test('a quoted flow item that runs across lines keeps its #', function()
  assert_like_pandoc("a: ['p # q',\n  r]\n", { 'p # q', 'r' })
  assert_like_pandoc('a: ["p\n  # q", r]\n', { 'p # q', 'r' })
end)

test('S11: a missing schema file names the path', function()
  local loaded, err = schema.load_schema('/nonexistent/_schema.yml')
  assert_eq(loaded, nil)
  assert_contains(tostring(err), '/nonexistent/_schema.yml')
end)

test('validate_options degrades instead of aborting the render', function()
  local meta = pandoc.read('---\ntitle: t\n---\n', 'markdown').meta
  local merged = schema.validate_options(meta, 'demo', '/nonexistent/_schema.yml')
  assert_eq(type(merged), 'table', 'a table is still returned')
  assert_contains(logged, 'demo', 'the failure is logged')
end)

test('extract_meta_options keeps the spelling the document used', function()
  local options = doc_options('    typst-cache-max-age: 12\n    inline: false')
  assert_eq(options['typst-cache-max-age'], '12', 'hyphenated key kept')
  assert_eq(options.inline, false, 'a bare YAML boolean stays boolean')
end)

test('load_schema keeps optionsKey', function()
  local loaded = load_schema('$schema: https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json\noptionsKey: revealjs-demo\noptions:\n  mode:\n    type: string\n')
  assert_eq(loaded.optionsKey, 'revealjs-demo', 'the key is kept')
  local plain = load_schema('options:\n  mode:\n    type: string\n')
  assert_eq(plain.optionsKey, nil, 'no key without optionsKey')
  assert_eq(#logged, 0, 'nothing is logged')
end)

test('load_schema warns when a v1 schema declares optionsKey', function()
  local v1 = load_schema('$schema: https://m.canouil.dev/quarto-wizard/assets/schema/v1/extension-schema.json\noptionsKey: revealjs-demo\n')
  assert_eq(v1.optionsKey, nil, 'v1 declares no optionsKey')
  assert_eq(#logged, 1, 'one message is logged')
  assert_contains(logged[1], 'extensions.<name>')
end)

test('load_schema warns when a schema without $schema declares optionsKey', function()
  local none = load_schema('optionsKey: revealjs-demo\n')
  assert_eq(none.optionsKey, nil, 'no $schema means v1')
  assert_eq(#logged, 1, 'one message is logged')
  assert_contains(logged[1], 'extensions.<name>')
end)

test('load_schema ignores a reserved optionsKey', function()
  local loaded = load_schema('$schema: https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json\noptionsKey: extensions\n')
  assert_eq(loaded.optionsKey, nil, 'a reserved key is dropped')
  assert_eq(#logged, 1, 'one message is logged')
  assert_contains(logged[1], 'optionsKey')
end)

test('extract_meta_options reads the options key', function()
  local meta = pandoc.read('---\nrevealjs-demo:\n  mode: fast\nextensions:\n  demo:\n    mode: slow\n---\n', 'markdown').meta
  local options = schema.extract_meta_options(meta, 'demo', 'revealjs-demo')
  assert_eq(options.mode, 'fast', 'the top-level key wins')
end)

test('extract_meta_options without a key reads extensions', function()
  local meta = pandoc.read('---\nrevealjs-demo:\n  mode: fast\nextensions:\n  demo:\n    mode: slow\n---\n', 'markdown').meta
  local options = schema.extract_meta_options(meta, 'demo', nil)
  assert_eq(options.mode, 'slow', 'extensions.demo is read')
end)

test('extract_meta_options warns on a scalar block', function()
  local meta = pandoc.read('---\nrevealjs-demo: true\n---\n', 'markdown').meta
  local options = schema.extract_meta_options(meta, 'demo', 'revealjs-demo')
  assert_eq(next(options), nil, 'no options')
  assert_eq(#logged, 1, 'one message is logged')
  assert_contains(logged[1], 'revealjs-demo')
  assert_contains(logged[1], 'map')
  assert_contains(logged[1], 'not a boolean')
  assert_eq(logged[1]:find('Inlines', 1, true), nil, 'no Pandoc type name')
end)

test('extract_meta_options names a list and a string in YAML words', function()
  local list_meta = pandoc.read('---\nrevealjs-demo:\n  - a\n  - b\n---\n', 'markdown').meta
  schema.extract_meta_options(list_meta, 'demo', 'revealjs-demo')
  assert_contains(logged[1], 'not a list')
  local text_meta = pandoc.read('---\nrevealjs-demo: fast\n---\n', 'markdown').meta
  schema.extract_meta_options(text_meta, 'demo', 'revealjs-demo')
  assert_contains(logged[2], 'not a string')
end)

test('extract_meta_options treats a null block as absent', function()
  local meta = pandoc.read('---\nrevealjs-demo:\n---\n', 'markdown').meta
  local options = schema.extract_meta_options(meta, 'demo', 'revealjs-demo')
  assert_eq(next(options), nil, 'no options')
  assert_eq(#logged, 0, 'nothing is logged')
end)

test('validate_options reads optionsKey from the schema', function()
  local meta = pandoc.read('---\nrevealjs-demo:\n  mode: other\n---\n', 'markdown').meta
  with_schema([[
$schema: https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json
optionsKey: revealjs-demo
options:
  mode:
    type: string
    enum: [fast, slow]
]], function(path)
    schema.validate_options(meta, 'demo', path)
  end)
  assert_eq(#logged, 1, 'one message is logged')
  assert_contains(logged[1], 'mode')
end)

test('a bare YAML boolean survives validation as a boolean', function()
  local loaded = load_schema([[
options:
  inline:
    type: boolean
    default: true
]])
  local options = doc_options('    inline: false')
  local valid, errors, _, merged = schema.validate(options, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.inline, false, 'false is preserved, not defaulted or stringified')
  assert_eq(type(merged.inline), 'boolean', 'and it is still a boolean')
end)

-- An attribute and a shortcode argument always arrive as a string, so `"true"`
-- has to reach a `type: boolean` declaration as a boolean. A document's own
-- metadata does not need this, because Pandoc already hands over a real boolean
-- for a bare `true`.
test('a string boolean is normalised', function()
  local loaded = load_schema([[
options:
  inline:
    type: boolean
]])
  local _, _, _, merged = schema.validate({ inline = 'false' }, loaded.options)
  assert_eq(merged.inline, false)
  local _, _, _, affirmative = schema.validate({ inline = 'true' }, loaded.options)
  assert_eq(affirmative.inline, true)
end)

-- `yes` and `no` are booleans in YAML 1.1 and strings in YAML 1.2, which is what
-- Pandoc reads. Accepting them here made this validator disagree with the YAML
-- the documents are written in, and it made `enabled: no` mean false in an
-- extension that read the schema while meaning the string "no" in one that read
-- the document. They are a type error now, and the author is told to write
-- `false`.
test('yes and no are not booleans', function()
  local loaded = load_schema([[
options:
  inline:
    type: boolean
]])
  for _, word in ipairs({ 'yes', 'no', 'Yes', 'NO', 'on', 'off' }) do
    local valid, errors, _, merged = schema.validate({ inline = word }, loaded.options)
    assert_eq(valid, false, word .. ' is rejected')
    assert_contains(errors, 'must be of type "boolean"')
    assert_eq(merged.inline, word, word .. ' is left as the string it is')
  end
end)

test('a bare yes as the default of a boolean option is a type error', function()
  local loaded = load_schema([[
options:
  inline:
    type: boolean
    default: yes
]])
  local valid, errors, _, merged = schema.validate({}, loaded.options)
  assert_eq(valid, false, 'the default is rejected')
  assert_contains(errors, 'must be of type "boolean"')
  assert_eq(merged.inline, 'yes', 'the default is the string Quarto hands over')
end)

-- A bare `yes` in a schema file is a string, so a boolean keyword that holds it
-- cannot be read as the author meant. It is reported, and is not guessed.
test('a boolean keyword that holds a string other than true or false is reported', function()
  local loaded = load_schema([[
options:
  token:
    type: string
    required: yes
  tags:
    type: array
    uniqueItems: yes
  mode:
    type: string
    enum: [dark]
    enumCaseInsensitive: yes
  style:
    type: object
    additionalProperties: no
]])
  local valid, errors = schema.validate({ tags = { 'a' }, mode = 'dark', style = {} }, loaded.options)
  assert_eq(valid, false, 'the schema faults are errors')
  assert_contains(errors, 'token: schema declares "required" as "yes"; write true or false.')
  assert_contains(errors, 'tags: schema declares "uniqueItems" as "yes"; write true or false.')
  assert_contains(errors, 'mode: schema declares "enumCaseInsensitive" as "yes"; write true or false.')
  assert_contains(errors, 'style: schema declares "additionalProperties" as "no"; write true or false.')
  assert_eq(#errors, 4, 'one report per fault, and no "is required" for token')
end)

test('a list under a boolean keyword is reported, and a descriptor under additionalProperties is read', function()
  local loaded = load_schema([[
options:
  size:
    type: string
    required: [size]
  style:
    type: object
    additionalProperties:
      type: string
]])
  local _, errors = schema.validate({ style = { colour = 'red' } }, loaded.options)
  assert_contains(errors, 'size: schema declares "required" as "[size]"; write true or false.')
  assert_eq(#errors, 1)

  local listed = load_schema([[
options:
  style:
    type: object
    additionalProperties: [a, b]
  open:
    type: object
    additionalProperties: {}
]])
  local _, list_errors = schema.validate({}, listed.options)
  assert_contains(list_errors, 'style: schema declares "additionalProperties" as "[a, b]"; write true or false.')
  assert_eq(#list_errors, 1, 'an empty map is a descriptor')
end)

test('a nested boolean keyword fault is reported once, at its schema path', function()
  local loaded = load_schema([[
options:
  tags:
    type: array
    items:
      type: string
      enumCaseInsensitive: yes
  style:
    type: object
    properties:
      size:
        type: number
        required: yes
]])
  local _, errors = schema.validate({ tags = { 'a', 'b', 'c' } }, loaded.options)
  assert_contains(errors, 'tags.items: schema declares "enumCaseInsensitive" as "yes"; write true or false.')
  assert_contains(errors, 'style.size: schema declares "required" as "yes"; write true or false.')
  assert_eq(#errors, 2, 'one report per fault, whatever the values')

  local _, empty_errors = schema.validate({}, loaded.options)
  assert_eq(#empty_errors, 2, 'an absent value still reports the faults under it')

  local _, present_errors = schema.validate({ style = {} }, loaded.options)
  assert_eq(#present_errors, 2, 'a present parent does not report a nested fault again')
end)

test('a boolean keyword written as the string true or false is still read', function()
  local loaded = load_schema([[
options:
  token:
    type: string
    required: "True"
  tags:
    type: array
    uniqueItems: "true"
  style:
    type: object
    additionalProperties: "FALSE"
    properties:
      size:
        type: number
]])
  local valid, errors, warnings = schema.validate(
    { tags = { 'a', 'a' }, style = { colour = 'red' } }, loaded.options)
  assert_eq(valid, false)
  assert_contains(errors, 'token: is required but was not provided.')
  assert_contains(errors, 'tags: must not repeat items')
  assert_eq(#errors, 2)
  assert_contains(warnings, 'style.colour: is not a recognised key and was ignored.')
end)

test('a shortcode argument that holds a string as required is reported', function()
  local loaded = load_schema([[
shortcodes:
  iconify:
    arguments:
      - name: icon
        type: string
        required: no
]])
  local valid, errors = schema.validate_shortcode('iconify', {}, {}, loaded.shortcodes.iconify)
  assert_false(valid)
  assert_contains(errors, 'argument 1 ("icon"): schema declares "required" as "no"; write true or false.')
  assert_eq(#errors, 1)
end)

test('a string enum of "true" and "false" stays a string', function()
  local loaded = load_schema([[
shortcodes:
  iconify:
    attributes:
      inline:
        type: string
        enum: ["true", "false"]
]])
  local valid, errors, _, merged = schema.validate_shortcode(
    'iconify', {}, { inline = 'false' }, loaded.shortcodes.iconify)
  assert_valid(valid, errors)
  assert_eq(merged.attributes.inline, 'false', 'not coerced to a boolean')
end)

test('a required option that is absent is an error', function()
  local loaded = load_schema([[
options:
  token:
    type: string
    required: true
]])
  local valid, errors = schema.validate({}, loaded.options)
  assert_false(valid)
  assert_contains(errors, 'token')
end)

test('key_order returns the keys as the schema declared them', function()
  local loaded = load_schema([[
options:
  zulu:
    type: string
  alpha:
    type: string
  mike:
    type: string
]])
  local order = schema.key_order(loaded.options)
  assert_eq(table.concat(order, ','), 'zulu,alpha,mike', 'authored order is kept')
end)

test('key_order falls back to sorted keys for a hand-built table', function()
  local order = schema.key_order({ zulu = 1, alpha = 1, mike = 1 })
  assert_eq(table.concat(order, ','), 'alpha,mike,zulu', 'sorted when order is unknown')
end)

test('the schema declares the v2 meta-schema', function()
  local loaded = load_schema([[
$schema: https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json
options: {}
]])
  assert_eq(loaded['$schema'], schema.SCHEMA_VERSION)
end)

test('every section defaults to an empty table', function()
  local loaded = load_schema('options: {}\n')
  for _, section in ipairs({ 'options', 'shortcodes', 'formats', 'projects', 'attributes', 'classes', 'cells' }) do
    assert_eq(type(loaded[section]), 'table', section .. ' is a table')
  end
end)

test('compiling a descriptor does not mutate the caller schema', function()
  local loaded = load_schema([[
options:
  count:
    type: number
    default: 5
]])
  local before = loaded.options.count.default
  schema.validate({}, loaded.options)
  assert_eq(loaded.options.count.default, before, 'the loaded schema is untouched')
end)

test('a value given under both spellings drops the alias key', function()
  local loaded = load_schema([[
options:
  colour:
    type: string
    aliases:
      - color
]])
  local valid, errors, warnings, merged = schema.validate(
    { colour = 'red', color = 'blue' }, loaded.options)
  assert_eq(merged.colour, 'red', 'the declared name should win')
  assert_eq(merged.color, nil, 'the alias key should not survive in merged')
  assert_true(
    #errors > 0 or #warnings > 0,
    'supplying both spellings should be reported'
  )
end)

test('a value given only under an alias still moves to the declared name', function()
  local loaded = load_schema([[
options:
  colour:
    type: string
    aliases:
      - color
]])
  local valid, errors, _, merged = schema.validate({ color = 'blue' }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged.colour, 'blue', 'the alias value should move to the declared name')
  assert_eq(merged.color, nil, 'the alias key should be removed')
end)

test('two different aliases supplied for the same field both drop, with a warning', function()
  local loaded = load_schema([[
options:
  colour:
    type: string
    aliases:
      - color
      - farbe
]])
  local valid, errors, warnings, merged = schema.validate(
    { color = 'blue', farbe = 'rot' }, loaded.options)
  assert_eq(merged.colour, 'blue', 'the first alias in declaration order wins')
  assert_eq(merged.color, nil, 'the first alias key should not survive in merged')
  assert_eq(merged.farbe, nil, 'the second alias key should not survive in merged')
  assert_true(
    #errors > 0 or #warnings > 0,
    'supplying two aliases for the same field should be reported'
  )
end)

test('the declared name wins over an alias, even in its normalised spelling', function()
  local loaded = load_schema([[
options:
  text-color:
    type: string
    aliases:
      - color
]])
  local valid, errors, warnings, merged = schema.validate(
    { text_color = 'a', color = 'b' }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(merged['text-color'], 'a', 'the declared name should win over the alias')
  assert_eq(merged.color, nil, 'the alias key should be removed')
  assert_eq(merged.text_color, nil, 'the normalised declared key should be removed')
  assert_contains(warnings, '"text_color" and "color"', 'the warning names both supplied keys')
  for _, warning in ipairs(warnings) do
    assert_false(
      warning:find('not a recognised key', 1, true) ~= nil,
      'the declared spelling is not an unknown key: ' .. warning
    )
  end
end)

test('the conflict warning names the two keys the author supplied', function()
  local loaded = load_schema([[
options:
  colour:
    type: string
    aliases:
      - color
      - farbe
]])
  local _, _, warnings = schema.validate({ color = 'blue', farbe = 'rot' }, loaded.options)
  assert_contains(warnings, 'was given as both "color" and "farbe"; "color" was used.')
end)

test('an alias matched via hyphen/underscore normalisation moves without a false conflict', function()
  local loaded = load_schema([[
options:
  colour:
    type: string
    aliases:
      - text-color
]])
  local valid, errors, warnings, merged = schema.validate(
    { text_color = 'blue' }, loaded.options)
  assert_valid(valid, errors)
  assert_eq(#warnings, 0, 'a single spelling, even a normalised one, is not a conflict')
  assert_eq(merged.colour, 'blue', 'the normalised alias value should move to the declared name')
  assert_eq(merged.text_color, nil, 'the normalised alias key should be removed')
end)

test('an explicit empty string is not replaced by the default', function()
  local loaded = load_schema([[
options:
  label:
    type: string
    default: fallback
]])
  local _, _, _, merged = schema.validate({ label = '' }, loaded.options)
  assert_eq(merged.label, '', 'an empty string should survive')
end)

test('an absent key still takes its default', function()
  local loaded = load_schema([[
options:
  label:
    type: string
    default: fallback
]])
  local _, _, _, merged = schema.validate({}, loaded.options)
  assert_eq(merged.label, 'fallback', 'an absent key should take the default')
end)

test('required is satisfied by an empty string', function()
  local loaded = load_schema([[
options:
  label:
    type: string
    required: true
]])
  local valid, errors = schema.validate({ label = '' }, loaded.options)
  assert_valid(valid, errors)
end)

test('required still reports an absent key', function()
  local loaded = load_schema([[
options:
  label:
    type: string
    required: true
]])
  local valid = schema.validate({}, loaded.options)
  assert_false(valid, 'an absent required key should be reported')
end)

test('minLength is enforced against an empty string', function()
  local loaded = load_schema([[
options:
  label:
    type: string
    minLength: 1
]])
  local valid, errors = schema.validate({ label = '' }, loaded.options)
  assert_false(valid, 'an empty string should fail minLength 1')
  assert_contains(errors, 'label')
end)

test('a bare option in document metadata is absent and takes its default', function()
  local loaded = load_schema([[
options:
  count:
    type: string
    default: fallback
]])
  local options = doc_options('    count:')
  local _, _, _, merged = schema.validate(options, loaded.options)
  assert_eq(merged.count, 'fallback', 'a bare key should take the default')
end)

test('an option set to null in document metadata is absent and takes its default', function()
  local loaded = load_schema([[
options:
  count:
    type: string
    default: fallback
]])
  local options = doc_options('    count: null')
  local _, _, _, merged = schema.validate(options, loaded.options)
  assert_eq(merged.count, 'fallback', 'an explicit null should take the default')
end)

test('an option set to ~ in document metadata is absent and takes its default', function()
  local loaded = load_schema([[
options:
  count:
    type: string
    default: fallback
]])
  local options = doc_options('    count: ~')
  local _, _, _, merged = schema.validate(options, loaded.options)
  assert_eq(merged.count, 'fallback', 'an explicit ~ should take the default')
end)

test('an option set to "" in document metadata is an empty string, not the default', function()
  local loaded = load_schema([[
options:
  count:
    type: string
    default: fallback
]])
  local options = doc_options('    count: ""')
  local _, _, _, merged = schema.validate(options, loaded.options)
  assert_eq(merged.count, '', 'an explicit empty string should survive, not take the default')
end)

test('an empty string on a numeric field is a type error, not the default', function()
  local loaded = load_schema([[
options:
  count:
    type: number
    default: 3
]])
  local valid, errors, _, merged = schema.validate({ count = '' }, loaded.options)
  assert_false(valid, 'an empty string is not a number')
  assert_contains(errors, 'must be of type "number", got "string"')
  assert_eq(merged.count, '', 'the empty string is not replaced by the default')
end)

test('minLength is enforced against an empty array element', function()
  local loaded = load_schema([[
options:
  tags:
    type: array
    items:
      type: string
      minLength: 1
]])
  local valid, errors = schema.validate({ tags = { '' } }, loaded.options)
  assert_false(valid, 'an empty array element should fail minLength 1')
  assert_contains(errors, 'tags[1]')
end)

test('minLength is enforced against a surplus key when properties and additionalProperties are both declared', function()
  local loaded = load_schema([[
options:
  layout:
    type: object
    properties:
      columns:
        type: number
    additionalProperties:
      type: string
      minLength: 1
]])
  local valid, errors = schema.validate(
    { layout = { columns = 2, extra = '' } }, loaded.options)
  assert_false(valid, 'a surplus key set to an empty string should fail minLength 1')
  assert_contains(errors, 'layout.extra')
end)

test('an empty string is rendered as "" in an error message', function()
  local loaded = load_schema([[
options:
  echo:
    type: string
    enum: [a, b]
]])
  local valid, errors = schema.validate({ echo = '' }, loaded.options)
  assert_false(valid, 'an empty string not in the enum should be reported')
  assert_contains(errors, 'got ""')
end)

test('a null element in the middle of a document metadata sequence does not leave a hole', function()
  local loaded = load_schema([[
options:
  tags:
    type: array
    minItems: 1
    items:
      type: string
]])
  local options = doc_options('    tags: [~, b]')
  local valid, errors, _, merged = schema.validate(options, loaded.options)
  assert_valid(valid, errors)
  assert_eq(#merged.tags, 1, 'the null element should be dropped, not leave a hole')
  assert_eq(merged.tags[1], 'b', 'the surviving element should be first')
end)

test('a document metadata sequence of only null elements becomes an empty array', function()
  local loaded = load_schema([[
options:
  tags:
    type: array
    minItems: 1
    items:
      type: string
]])
  local options = doc_options('    tags: [~]')
  local valid, errors, _, merged = schema.validate(options, loaded.options)
  assert_false(valid, 'an empty array should fail minItems 1')
  assert_eq(#merged.tags, 0, 'the null element should be dropped, leaving an empty array')
  assert_contains(errors, 'at least 1 items')
end)

test('a null element at the end of a document metadata sequence is dropped', function()
  local loaded = load_schema([[
options:
  tags:
    type: array
    minItems: 1
    items:
      type: string
]])
  local options = doc_options('    tags: [a, ~]')
  local valid, errors, _, merged = schema.validate(options, loaded.options)
  assert_valid(valid, errors)
  assert_eq(#merged.tags, 1, 'the null element should be dropped')
  assert_eq(merged.tags[1], 'a', 'the surviving element should be kept')
end)

test('a document metadata sequence with no null elements is unaffected', function()
  local loaded = load_schema([[
options:
  tags:
    type: array
    minItems: 1
    items:
      type: string
]])
  local options = doc_options('    tags: [a, b]')
  local valid, errors, _, merged = schema.validate(options, loaded.options)
  assert_valid(valid, errors)
  assert_eq(#merged.tags, 2, 'both elements should be kept')
  assert_eq(merged.tags[1], 'a', 'the first element should be kept')
  assert_eq(merged.tags[2], 'b', 'the second element should be kept')
end)

-- ============================================================================
-- LITERAL METADATA STRINGS
-- ============================================================================

test('a metadata string keeps the raw HTML the document wrote', function()
  local options = doc_options([[    label: '<b>A</b> & x']])
  assert_eq(options.label, '<b>A</b> & x', 'the raw HTML should be kept')
end)

test('a metadata string keeps straight double quotes', function()
  local options = doc_options([[    label: 'say "hi"']])
  assert_eq(options.label, 'say "hi"', 'the double quotes should stay straight')
end)

test('a metadata string keeps straight single quotes', function()
  local options = doc_options([[    label: "it is 'here'"]])
  assert_eq(options.label, "it is 'here'", 'the single quotes should stay straight')
end)

test('a string nested in a list of maps keeps its literal text', function()
  local options = doc_options([[    groups:
      - name: a
        label: '<i>"A"</i>']])
  assert_eq(options.groups[1].label, '<i>"A"</i>', 'the nested label should be literal')
  assert_eq(options.groups[1].name, 'a', 'the sibling value should be unchanged')
end)

test('a metadata string keeps a straight apostrophe', function()
  local options = doc_options([[    label: "Don't panic"]])
  assert_eq(options.label, "Don't panic", 'the apostrophe should stay straight')
end)

test('a metadata string keeps double and triple hyphens', function()
  local options = doc_options([[    flag: "--verbose --- now"]])
  assert_eq(options.flag, '--verbose --- now', 'the hyphens should not become dashes')
end)

test('a metadata string keeps three dots', function()
  local options = doc_options([[    label: "wait..."]])
  assert_eq(options.label, 'wait...', 'the dots should not become an ellipsis')
end)

test('a block metadata string keeps its block-level raw HTML', function()
  local options = doc_options('    label: |\n      <section>text</section>')
  assert_eq(options.label, '<section>text</section>', 'the raw block should be kept')
end)

test('Markdown emphasis in a metadata string is still flattened', function()
  local options = doc_options('    label: "*x*"')
  assert_eq(options.label, 'x', 'emphasis should flatten to its text')
end)

-- ============================================================================
-- YAML READER
-- ============================================================================

--- Parse YAML text, failing when the text is refused.
local function yaml_value(text)
  local value, err = schema._parse_yaml_text(text)
  if err ~= nil then
    fail('the YAML was refused: ' .. tostring(err))
  end
  return value
end

test('a file with CRLF line ends and a blank line under a key is read', function()
  local value = yaml_value('options:\r\n\r\n  size:\r\n    type: string\r\n    default: big\r\n')
  assert_eq(value.options.size.type, 'string', 'no carriage return is left in the value')
  assert_eq(value.options.size.default, 'big')
end)

test('a CRLF block scalar keeps no carriage return', function()
  local value = yaml_value('a: |\r\n  one\r\n  two\r\n')
  assert_eq(value.a, 'one\ntwo')
end)

test('a UTF-8 byte order mark does not change the first key', function()
  local value = yaml_value('\239\187\191options:\n  size:\n    type: string\n')
  assert_eq(type(value.options), 'table', 'the first key is options')
end)

test('a tab after the indentation is accepted', function()
  local value = yaml_value('a:\tone\nb: two\t# note\nc: |\n  \tcode\n')
  assert_eq(value.a, 'one')
  assert_eq(value.b, 'two')
  assert_eq(value.c, '\tcode', 'a tab inside a block scalar is content')
end)

test('a tab in the indentation is still refused', function()
  assert_contains(yaml_error('a:\n\tb: 1\n'), 'tabs are not valid YAML indentation')
end)

test('a line of only whitespace is blank', function()
  local value = yaml_value('a: 1\n  \t\nb: 2\n')
  assert_eq(value.b, 2)
end)

test('a plain scalar continued on the next lines is folded', function()
  local value = yaml_value('options:\n  size:\n    description: a long\n      text that wraps\n    type: string\n')
  assert_eq(value.options.size.description, 'a long text that wraps')
  assert_eq(value.options.size.type, 'string')
end)

test('a plain sequence item continued on the next line is folded', function()
  local value = yaml_value('a:\n  - one\n    more\n  - two\n')
  assert_eq(value.a[1], 'one more')
  assert_eq(value.a[2], 'two')
end)

test('a sequence that opens on the dash line of its parent is read', function()
  assert_like_pandoc('a:\n  - - x\n    - y\n  - - z\n', { { 'x', 'y' }, { 'z' } })
  assert_like_pandoc('a:\n  - - - x\n      - y\n    - z\n  - w\n', { { { 'x', 'y' }, 'z' }, 'w' })
  assert_like_pandoc('a:\n- - x\n  - y\n- - z\nb: c\n', { { 'x', 'y' }, { 'z' } })
  assert_like_pandoc('a:\n  -   - x\n      - y\n', { { 'x', 'y' } })
  assert_like_pandoc("a:\n  - - 'x: y'\n    - ''\n", { { 'x: y', '' } })
  assert_like_pandoc('a:\n  - - [x,\n       y]\n    - []\n', { { { 'x', 'y' }, {} } })
  assert_like_pandoc('a:\n  - - one\n      more\n    - two\n', { { 'one more', 'two' } })
  assert_like_pandoc('a:\n  - -\n      - x\n    - y\n', { { { 'x' }, 'y' } })
end)

test('a nested sequence with one item is not read as text', function()
  assert_like_pandoc('a:\n  - - x\n', { { 'x' } })
  assert_true(deep_equal(yaml_value('a:\n  - - -2\n').a, { { -2 } }))
end)

test('a mapping is read at any place in a nested sequence', function()
  assert_like_pandoc('a:\n  - - k: x\n      l: y\n    - z\n', { { { k = 'x', l = 'y' }, 'z' } })
  assert_like_pandoc('a:\n  - - z\n    - k: x\n      l: y\n', { { 'z', { k = 'x', l = 'y' } } })
  assert_like_pandoc('a:\n  - - k:\n        - - x\n          - y\n', { { { k = { { 'x', 'y' } } } } })
end)

test('comments between the items of a nested sequence are skipped', function()
  assert_like_pandoc("a:\n  - - x # note\n    # note\n    - 'y # kept'\n# note\n\n    - z\n",
    { { 'x', 'y # kept', 'z' } })
end)

test('a quoted dash and a negative number are not nested sequences', function()
  assert_like_pandoc('a:\n  - \'- x\'\n  - "- y"\n', { '- x', '- y' })
  assert_true(deep_equal(yaml_value('a:\n  - -1\n').a, { -1 }))
end)

test('a nested sequence refuses an empty item and a wrong indentation', function()
  assert_contains(yaml_error('x:\n  - -\n    - b\n'), 'line 2: an empty sequence item')
  assert_contains(yaml_error('x:\n  - - a\n    -\n'), 'line 3: an empty sequence item')
  assert_contains(yaml_error('x:\n  - - key: a\n     - b\n'), 'line 3: unexpected indentation')
end)

test('a blank line inside a folded plain scalar is a line break', function()
  local value = yaml_value('a: one\n\n  two\nb: 3\n')
  assert_eq(value.a, 'one\ntwo')
  assert_eq(value.b, 3)
end)

test('a deeper mapping line under a plain value is still refused', function()
  assert_contains(yaml_error('a: 1\n  b: 2\n'), 'unexpected indentation')
end)

test('a null item in a flow sequence does not drop the items after it', function()
  local value = yaml_value('enum: [a, null, b]\n')
  assert_eq(#value.enum, 2, 'the null item is absent')
  assert_eq(value.enum[1], 'a')
  assert_eq(value.enum[2], 'b')
end)

test('double-quoted escapes are decoded', function()
  local value = yaml_value('a: "\\x41\\u00e9\\U0001F600"\nb: "\\0\\a\\b\\e\\v\\f\\/\\ \\_"\n')
  assert_eq(value.a, 'Aé\240\159\152\128')
  assert_eq(value.b, '\0\a\b\27\v\f/ \194\160')
end)

test('an unknown double-quoted escape is refused', function()
  assert_contains(yaml_error('a: "\\q"\n'), 'unknown escape')
  assert_contains(yaml_error('a: "\\xZZ"\n'), 'escape')
end)

test('hexadecimal, octal and infinite numbers are numbers', function()
  local value = yaml_value('a: 0x10\nb: 0o17\nc: .inf\nd: -.Inf\ne: +.INF\nf: .nan\ng: 0x\n')
  assert_eq(value.a, 16)
  assert_eq(value.b, 15)
  assert_eq(value.c, math.huge)
  assert_eq(value.d, -math.huge)
  assert_eq(value.e, math.huge)
  assert_true(value.f ~= value.f, '.nan is not a number')
  assert_eq(value.g, '0x', 'a bare prefix stays a string')
end)

test('a duplicate key is refused', function()
  assert_contains(yaml_error('a: 1\nb: 2\na: 3\n'), 'line 3: duplicate key "a"')
  assert_contains(yaml_error('a: ~\na: 3\n'), 'duplicate key "a"')
  assert_contains(yaml_error('a: {x: 1, x: 2}\n'), 'duplicate key "x"')
end)

-- ============================================================================
-- MALFORMED INPUT
-- ============================================================================

test('a fractional minLength is reported, not raised', function()
  local loaded = load_schema([[
options:
  label:
    type: string
    minLength: 2.5
]])
  local valid, errors = schema.validate({ label = 'ab' }, loaded.options)
  assert_false(valid, 'two characters are fewer than 2.5')
  assert_contains(errors, 'at least 2.5 characters')
end)

test('a fractional maxItems is reported, not raised', function()
  local loaded = load_schema([[
options:
  tags:
    type: array
    maxItems: 1.5
]])
  local valid, errors = schema.validate({ tags = { 'a', 'b' } }, loaded.options)
  assert_false(valid, 'two items are more than 1.5')
  assert_contains(errors, 'at most 1.5 items')
end)

test('a descriptor that is not a mapping is reported, not raised', function()
  local loaded = load_schema([[
options:
  foo: true
  bar:
    type: string
]])
  local valid, errors = schema.validate({ foo = 'x', bar = 'y' }, loaded.options)
  assert_false(valid, 'the malformed descriptor is a schema error')
  assert_contains(errors, 'foo: schema declares this field as "true"')
end)

test('a nested descriptor that is not a mapping is reported, not raised', function()
  local loaded = load_schema([[
options:
  box:
    type: object
    properties:
      inner: 3
]])
  local valid, errors = schema.validate({ box = { inner = 'x' } }, loaded.options)
  assert_false(valid, 'the malformed descriptor is a schema error')
  assert_contains(errors, 'box.inner: schema declares this field as "3"')
end)

test('a type list with a non-string entry is reported, not raised', function()
  local loaded = load_schema([[
options:
  size:
    type: [number, true]
]])
  local valid, errors = schema.validate({ size = { 1 } }, loaded.options)
  assert_false(valid)
  assert_contains(errors, 'schema declares "type" as "[number, true]"')
  assert_contains(errors, 'must be of type "number"')
  local ok_valid = schema.validate({ size = 3 }, loaded.options)
  assert_false(ok_valid, 'the schema fault is still an error')
end)

test('document metadata extensions: true gives no options and no error', function()
  local meta = pandoc.read('---\nextensions: true\n---\n', 'markdown').meta
  local options = schema.extract_meta_options(meta, 'demo')
  assert_eq(next(options), nil, 'no options are read')
  assert_eq(#logged, 1, 'one message is logged')
  assert_contains(logged[1], '"extensions" should be a map')
end)

test('a schema section that is not a mapping is reported and read as empty', function()
  local loaded = load_schema('options: text\nshortcodes: 3\n')
  assert_eq(next(loaded.options), nil, 'options is read as empty')
  assert_eq(next(loaded.shortcodes), nil, 'shortcodes is read as empty')
  assert_eq(#logged, 2, 'one message per section')
  assert_contains(logged, '"options" should be a mapping')
  assert_contains(logged, '"shortcodes" should be a mapping')
end)

-- ============================================================================
-- MULTIPLEOF
-- ============================================================================

test('multipleOf accepts a decimal multiple of a decimal step', function()
  local loaded = load_schema([[
options:
  step:
    type: number
    multipleOf: 0.1
]])
  for _, value in ipairs({ 0.3, 0.7, 1.1, 2.3, 0, -0.3 }) do
    local valid, errors = schema.validate({ step = value }, loaded.options)
    assert_valid(valid, errors, tostring(value) .. ' is a multiple of 0.1')
  end
  for _, value in ipairs({ 0.35, 0.05, 1.01 }) do
    local valid = schema.validate({ step = value }, loaded.options)
    assert_false(valid, tostring(value) .. ' is not a multiple of 0.1')
  end
end)

test('multipleOf still refuses a near miss on an integer step', function()
  local loaded = load_schema([[
options:
  size:
    type: number
    multipleOf: 3
]])
  assert_true(schema.validate({ size = 9 }, loaded.options), '9 is a multiple of 3')
  assert_false(schema.validate({ size = 10 }, loaded.options), '10 is not a multiple of 3')
  assert_false(schema.validate({ size = 9.001 }, loaded.options), '9.001 is not a multiple of 3')
end)

-- ============================================================================
-- V1 SPELLINGS
-- ============================================================================

test('load_schema warns about v1 keywords, which it does not enforce', function()
  load_schema([[
$schema: https://m.canouil.dev/quarto-wizard/assets/schema/v2/extension-schema.json
options:
  size:
    type: integer
    min: 3
  label:
    type: string
    pattern-exact: true
    max-length: 4
  box:
    type: object
    properties:
      inner:
        type: string
        enum-case-insensitive: true
shortcodes:
  demo:
    arguments:
      - name: n
        max: 2
cells:
  typst:
    options:
      dpi:
        minItems: 1
        min-items: 1
]])
  assert_eq(#logged, 1, 'one warning for the whole file')
  local message = logged[1]
  assert_contains(message, 'options.size.min (use "minimum")')
  assert_contains(message, 'options.label.pattern-exact (write ^...$ in "pattern")')
  assert_contains(message, 'options.label.max-length (use "maxLength")')
  assert_contains(message, 'options.box.inner.enum-case-insensitive (use "enumCaseInsensitive")')
  assert_contains(message, 'shortcodes.demo.arguments[1].max (use "maximum")')
  assert_contains(message, 'cells.typst.options.dpi.min-items (use "minItems")')
end)

test('load_schema says nothing about a schema with v2 keywords only', function()
  load_schema([[
options:
  size:
    type: integer
    minimum: 3
    maxLength: 2
]])
  assert_eq(#logged, 0, 'no warning')
end)

-- ============================================================================
-- DEEP EQUALITY
-- ============================================================================

test('uniqueItems compares objects and arrays by content', function()
  local loaded = load_schema([[
options:
  list:
    type: array
    uniqueItems: true
]])
  local valid, errors = schema.validate({ list = { { a = 1 }, { a = 2 } } }, loaded.options)
  assert_valid(valid, errors, 'two different objects are unique')
  valid = schema.validate({ list = { { a = 1 }, { a = 1 } } }, loaded.options)
  assert_false(valid, 'two equal objects repeat')
  valid, errors = schema.validate({ list = { { 1, 2 }, { 2, 1 } } }, loaded.options)
  assert_valid(valid, errors, 'arrays in a different order are unique')
  valid = schema.validate({ list = { { 1, { b = 'x' } }, { 1, { b = 'x' } } } }, loaded.options)
  assert_false(valid, 'nested equal arrays repeat')
  valid = schema.validate({ list = { 1, '1' } }, loaded.options)
  assert_true(valid, 'a number and its string form still differ')
end)

test('const compares an object by content', function()
  local loaded = load_schema([[
options:
  box:
    const: {a: 1, b: [x, y]}
]])
  local valid, errors = schema.validate({ box = { a = 1, b = { 'x', 'y' } } }, loaded.options)
  assert_valid(valid, errors, 'an equal object matches const')
  valid = schema.validate({ box = { a = 1, b = { 'x' } } }, loaded.options)
  assert_false(valid, 'a different object does not match const')
  valid = schema.validate({ box = { a = 1, b = { 'x', 'y' }, c = 2 } }, loaded.options)
  assert_false(valid, 'an extra key does not match const')
end)

test('enum compares an array by content', function()
  local loaded = load_schema([=[
options:
  pair:
    enum: [[1], [2, 3]]
]=])
  local valid, errors = schema.validate({ pair = { 2, 3 } }, loaded.options)
  assert_valid(valid, errors, 'an equal array is in the enum')
  valid = schema.validate({ pair = { 3, 2 } }, loaded.options)
  assert_false(valid, 'an array in a different order is not')
end)

-- ============================================================================
-- REQUIRED AND DEPRECATED
-- ============================================================================

test('a required field written and forwarded by replaceWith is not missing', function()
  local loaded = load_schema([[
options:
  old:
    type: string
    required: true
    deprecated:
      replaceWith: new
  new:
    type: string
]])
  local valid, errors, warnings, merged = schema.validate({ old = 'x' }, loaded.options)
  assert_valid(valid, errors, 'the author supplied the field')
  assert_contains(warnings, 'Use "new" instead')
  assert_eq(merged.new, 'x', 'the value is forwarded')
  valid, errors = schema.validate({}, loaded.options)
  assert_false(valid, 'an absent required field is still missing')
  assert_contains(errors, 'old: is required but was not provided.')
end)

-- ============================================================================
-- REVIEW FOLLOW-UPS
-- ============================================================================

test('a trailing hyphen in a negated class stays a literal', function()
  assert_true(pattern_matches('^[^,-]$', 'a'))
  assert_true(pattern_matches('^[^,-]$', 'é'))
  assert_false(pattern_matches('^[^,-]$', ','))
  assert_false(pattern_matches('^[^,-]$', '-'))
  assert_true(pattern_matches('^[^ -]+$', 'abc'))
  assert_false(pattern_matches('^[^ -]+$', 'a b'))
end)

test('an items descriptor that is not a mapping is reported', function()
  local loaded = load_schema([[
options:
  list:
    type: array
    items: 3
]])
  local valid, errors = schema.validate({ list = { 'a' } }, loaded.options)
  assert_false(valid, 'the malformed items descriptor is a schema error')
  assert_contains(errors, 'list.items: schema declares this field as "3"')
end)

test('multipleOf 1 still refuses a value just off a whole number', function()
  local loaded = load_schema([[
options:
  count:
    type: number
    multipleOf: 1
]])
  assert_false(schema.validate({ count = 1.0000000001 }, loaded.options))
  assert_true(schema.validate({ count = 3 }, loaded.options))
end)

test('a UTF-16 surrogate pair escape decodes to one character', function()
  local value = yaml_value('a: "\\uD83D\\uDE00"\n')
  assert_eq(value.a, '\240\159\152\128')
  assert_contains(yaml_error('a: "\\uD83D"\n'), 'invalid escape')
  assert_contains(yaml_error('a: "\\uDE00x"\n'), 'invalid escape')
end)

-- ============================================================================
-- REPORT
-- ============================================================================

print(string.format('%d passed, %d failed', passed, failed))
if failed > 0 then
  print('')
  for _, failure in ipairs(failures) do
    print('  FAIL ' .. failure)
  end
end

-- `os.exit` leaves the Lua state open by default, which loses buffered output.
io.stdout:flush()
os.exit(failed == 0 and 0 or 1, true)
