import { describe, it, expect } from "vitest";
import { compileSchemaPattern } from "../../src/validation/pattern.js";

function matches(source: string, value: string, exact = false): boolean {
	const result = compileSchemaPattern(source, exact);
	if (!result.pattern) {
		throw new Error(`refused: ${result.reason}`);
	}
	return result.pattern.test(value);
}

function expectMatches(cases: [string, string, boolean][]): void {
	for (const [source, value, expected] of cases) {
		expect(matches(source, value), `${source} on ${JSON.stringify(value)}`).toBe(expected);
	}
}

describe("compileSchemaPattern", () => {
	it("refuses the constructs that the Lua validator refuses, with its reasons", () => {
		const refused: Record<string, string> = {
			"^(a+)+$": "unsupported unbounded quantifier applied to a group",
			"^(ab)*$": "unsupported unbounded quantifier applied to a group",
			"^(ab){2,}$": "unsupported unbounded quantifier applied to a group",
			"^€+$": "unsupported unbounded quantifier applied to a non-ASCII character of three or more bytes",
			"a{3,2}": 'counted quantifier "{3,2}" is out of order',
			"a{1000}": "counted quantifier above 100",
			"{2,3}x": 'counted quantifier "{n,m}" with nothing to repeat',
			"\\b+": 'quantifier "+" with nothing to repeat',
			"^*": 'quantifier "*" with nothing to repeat',
			"(?=a)a": "unsupported lookahead or lookbehind",
			"(?<!a)b": "unsupported lookahead or lookbehind",
			"(?i)a": 'unsupported group modifier "(?i"',
			"(a)\\1": 'unsupported backreference "\\1"',
			"a\\Bc": 'unsupported escape "\\B"',
			"\\u00e9": 'unsupported escape "\\u"',
			"[é]": "unsupported non-ASCII character inside a character class",
			"[^é]": "unsupported non-ASCII character inside a character class",
			"a^": 'unsupported anchor "^" away from the start of the pattern',
			a$b: 'unsupported anchor "$" away from the end of the pattern',
			"^abc|def$": "unsupported anchor in a top-level alternation",
			"*a": 'quantifier "*" with nothing to repeat',
			"(a": "unterminated group",
			"a)": 'unbalanced ")" in pattern',
			"[a": "unterminated character class",
			"a\\": "trailing backslash",
			"[a-z]{0,64}": "alternation expands past 64 branches",
			"(a|b){1,6}": "alternation expands past 64 branches",
			"[\\b]": 'unsupported escape "\\b"',
			"\\0": 'unsupported escape "\\0"',
			"\\x41": 'unsupported escape "\\x"',
			"^\\b{2}": 'counted quantifier "{n,m}" with nothing to repeat',
			"(a|b|c|d|e|f|g|h)(a|b|c|d|e|f|g|h)(a|b)": "alternation expands past 64 branches",
		};
		for (const [source, reason] of Object.entries(refused)) {
			expect(compileSchemaPattern(source).reason, source).toBe(reason);
		}
	});

	it("matches literals, classes, shorthands and anchors", () => {
		expectMatches([
			["^[a-z]+$", "abc", true],
			["^[a-z]+$", "ab1", false],
			["^[a-z]+$", "", false],
			["[a-z]+", "123abc", true],
			["abc|def", "def", true],
			["^abc$", "xabcx", false],
			["^\\d+\\.?\\d*m?s$", "250ms", true],
			["^\\d+\\.?\\d*m?s$", "3", false],
			["a\\nb", "a\nb", true],
			["^\\s$", "\t", true],
			["^\\s$", "\u00a0", false],
			["^\\S$", "\u00a0", true],
			["^[\\s,]+$", " ,\t", true],
			["^a?b*$", "", true],
			["^.$", "\n", false],
			["^a.*b$", "a\r\nb", false],
			["\\.typ$", "doc.typst", false],
			["^[]a]$", "]", true],
			["^[^,-]+$", "a-b", false],
			["^[^,-]+$", "ab", true],
			["^[a-]$", "-", true],
			["^[a-]$", "b", false],
			["^a\\-b\\/c$", "a-b/c", true],
			["^[\\n\\t]$", "\t", true],
			["^\\d$", "\u0663", false],
			["^[^]a]$", "]", false],
			["^[\\w-.]+$", "a-b.c", true],
			["^[\\w-.]+$", "a,b", false],
			["^[.-\\d]+$", "1-2.3", true],
			["^[.-\\d]+$", "/", false],
		]);
	});

	it("reads an unclosed counted quantifier as fast as the same digits alone", () => {
		const digits = "0".repeat(8_000);
		const time = (source: string): number => {
			const start = performance.now();
			compileSchemaPattern(source, false);
			return performance.now() - start;
		};
		const baseline = time(digits);
		expect(time(`a{${digits}`)).toBeLessThan(3 * baseline + 20);
		expect(time(`{${digits}`)).toBeLessThan(3 * baseline + 20);
	});

	it("matches counted and lazy quantifiers", () => {
		expectMatches([
			["^#[0-9a-fA-F]{6}$", "#a1B2c3", true],
			["^#[0-9a-fA-F]{6}$", "#a1B2c", false],
			["^#[0-9a-fA-F]{6}$", "#a1B2c3d", false],
			["^a{2,3}$", "aaa", true],
			["^a{2,3}$", "aaaa", false],
			["^\\d{2,}$", "12345", true],
			["^\\d{2,}$", "1", false],
			["^x{0}y$", "y", true],
			["^[a-z]{1,60}$", "a".repeat(60), true],
			["^[a-z]{1,60}$", "a".repeat(61), false],
			["^a{b}$", "a{b}", true],
			["^{x}$", "{x}", true],
			["^a+?b$", "aaab", true],
			["^a+?b$", "b", false],
			["^a??b$", "ab", true],
			["^a{1,2}?b$", "aab", true],
		]);
	});

	it("matches groups, alternation and repeated groups", () => {
		expectMatches([
			["(foo|bar)baz", "xbarbaz", true],
			["^(?:a|b)c$", "abc", false],
			["^(?<year>\\d\\d)-x$", "24-x", true],
			["^(ab)?c$", "abc", true],
			["^(ab)?c$", "ababc", false],
			["^(ab|cd){2}$", "abcd", true],
			["^(ab|cd){2}$", "ab", false],
			["^v(\\.\\d){1,2}$", "v.1.2", true],
			["^v(\\.\\d){1,2}$", "v.1.2.3", false],
			["^(svg|style|bg|mask)$", "mask", true],
		]);
	});

	it("matches a word boundary", () => {
		expectMatches([
			["\\bcat\\b", "a cat sat", true],
			["\\bcat\\b", "cat", true],
			["\\bcat\\b", "concatenate", false],
			["\\bcat\\b", "cats", false],
			["^\\bé", "é", false],
		]);
	});

	it("matches characters outside ASCII as whole characters", () => {
		expectMatches([
			["^.$", "é", true],
			["^.$", "€", true],
			["^.$", "éé", false],
			["^[^a]$", "é", true],
			["^\\D$", "é", true],
			["^\\W$", "é", true],
			["^\\S$", " ", false],
			["^.{2}$", "éa", true],
			["^[^a]{2}$", "é", false],
			["^[^a]+[^b]+$", "é", false],
			["^[^a]+[^b]+$", "éè", true],
			["^.{1,6}$", "éèàùçê", true],
			["^.{1,6}$", "éèàùçêx", false],
			["\\w", "é", false],
			["^café?$", "caf", true],
			["^café?$", "cafe", false],
			["^é{2}$", "éé", true],
			["^é+$", "éé", true],
			["^é+$", "éè", false],
			["^é*è$", "è", true],
			["^xé*$", "x", true],
		]);
	});

	it("matches a negated shorthand inside a class", () => {
		for (const [lower, upper] of ["sS", "dD", "wW"]) {
			for (const body of [`\\${lower}\\${upper}`, `\\${upper}\\${lower}`]) {
				for (const char of ["\0", "a", "1", "_", " ", "\n", "\r", "\u007f", "\u00a0", "é", "€", "\ufeff", "😀"]) {
					expect(matches(`^[${body}]$`, char), `[${body}] ${JSON.stringify(char)}`).toBe(true);
					expect(matches(`^[${body}]{2}$`, char), `[${body}]{2} ${JSON.stringify(char)}`).toBe(false);
					expect(matches(`[^${body}]`, char), `[^${body}] ${JSON.stringify(char)}`).toBe(false);
				}
			}
			for (let code = 0; code < 128; code++) {
				const char = String.fromCharCode(code);
				const member = new RegExp(`[\\${lower}]`).test(char);
				expect(matches(`^[\\${upper}]$`, char), `[\\${upper}] ${code}`).toBe(!member);
				expect(matches(`^[^\\${upper}]$`, char), `[^\\${upper}] ${code}`).toBe(member);
			}
		}
		expectMatches([
			["^a[\\s\\S]*b$", "a\r\né😀\nb", true],
			["^[\\S]$", "\u00a0", true],
			["[^\\S]", "\u00a0", false],
			["^[\\D5]+$", "a5é", true],
			["^[\\D5]+$", "a6", false],
			["^[^\\W_]+$", "aZ9", true],
			["[^\\W_]", "_é-", false],
			["^[\\S-]{2}$", "-é", true],
		]);
	});

	it("matches a character outside the Basic Multilingual Plane as one character", () => {
		expectMatches([
			["^.$", "😀", true],
			["^.{2}$", "😀", false],
			["^[^a]$", "😀", true],
			["^[^\\d]$", "😀", true],
			["^\\D$", "😀", true],
			["^\\W$", "😀", true],
			["^\\S$", "😀", true],
			["^\\w$", "😀", false],
			["^.{1,3}$", "a😀b", true],
			["^.*$", "x😀y", true],
			["^.+$", "😀😀", true],
			["^a.b$", "a😀b", true],
		]);
	});

	it("anchors both ends for an exact pattern", () => {
		expect(matches("[a-z]+", "abc", true)).toBe(true);
		expect(matches("[a-z]+", "abc1", true)).toBe(false);
		expect(matches("a|b", "ab", true)).toBe(false);
	});

	it("runs in time proportional to the value, with no backtracking", () => {
		const start = performance.now();
		expect(matches(`^${"a*".repeat(30)}b$`, "a".repeat(20000))).toBe(false);
		expect(matches("^(a|aa){1,3}[a-z]*[a-z]*!$", "a".repeat(20000))).toBe(false);
		expect(performance.now() - start).toBeLessThan(2000);
	});
});
