import { describe, it, expect } from "vitest";
import { compileSchemaPattern } from "../../src/validation/pattern.js";

function matches(source: string, value: string, exact = false): boolean {
	const result = compileSchemaPattern(source, exact);
	if (!result.pattern) {
		throw new Error(`refused: ${result.reason}`);
	}
	return result.pattern.test(value);
}

describe("compileSchemaPattern", () => {
	it("refuses the constructs that the Lua validator refuses", () => {
		const refused: Record<string, string> = {
			"^(a+)+$": "unsupported quantifier applied to a group",
			"a{2}": 'unsupported counted quantifier "{n,m}"',
			"a+?": 'unsupported non-greedy quantifier "+?"',
			"(?=a)": "unsupported lookahead or lookbehind",
			"(a)\\1": 'unsupported backreference "\\1"',
			"\\bword": 'unsupported escape "\\b"',
			"[\\W]": 'unsupported "\\W" inside a character class',
			"a^": 'unsupported anchor "^" away from the start of the pattern',
			"^a|b": "unsupported anchor in a top-level alternation",
			"*a": 'quantifier "*" with nothing to repeat',
			"(a": "unterminated group",
			"a)": 'unbalanced ")" in pattern',
			"[a": "unterminated character class",
			"(a|b|c|d|e|f|g|h)(a|b|c|d|e|f|g|h)(a|b)": "alternation expands past 64 branches",
		};
		for (const [source, reason] of Object.entries(refused)) {
			expect(compileSchemaPattern(source).reason, source).toBe(reason);
		}
	});

	it("matches as a JavaScript regular expression does", () => {
		const cases: [string, string, boolean][] = [
			["^[a-z]+$", "abc", true],
			["^[a-z]+$", "ab1", false],
			["^[a-z]+$", "", false],
			["[a-z]+", "123abc", true],
			["a|b", "xbx", true],
			["(foo|bar)baz", "xbarbaz", true],
			["^(?:a|b)c$", "bc", true],
			["^(?:a|b)c$", "abc", false],
			["^\\d+\\.?\\d*m?s$", "1.5ms", true],
			["^\\d+\\.?\\d*m?s$", "ms", false],
			["^a?b*$", "", true],
			["^.$", "\n", false],
			["\\.typ$", "doc.typ", true],
			["\\.typ$", "doc.typst", false],
			["^#[0-9a-fA-F]+$", "#ff00AA", true],
		];
		for (const [source, value, expected] of cases) {
			expect(matches(source, value), `${source} on ${JSON.stringify(value)}`).toBe(expected);
			expect(new RegExp(source).test(value), `RegExp ${source}`).toBe(expected);
		}
	});

	it("reads a ] right after [ or [^ as a member of the class, as the Lua validator does", () => {
		expect(matches("^[]a]$", "]")).toBe(true);
		expect(matches("^[^]a]$", "b")).toBe(true);
		expect(matches("^[^]a]$", "]")).toBe(false);
	});

	it("anchors both ends for an exact pattern", () => {
		expect(matches("[a-z]+", "abc", true)).toBe(true);
		expect(matches("[a-z]+", "abc1", true)).toBe(false);
		expect(matches("a|b", "a", true)).toBe(true);
		expect(matches("a|b", "ab", true)).toBe(false);
	});

	it("runs in time proportional to the value, with no backtracking", () => {
		const start = performance.now();
		expect(matches(`^${"a*".repeat(30)}b$`, "a".repeat(20000))).toBe(false);
		expect(matches("^[a-z]*[a-z]*[a-z]*[a-z]*!$", "a".repeat(20000))).toBe(false);
		expect(performance.now() - start).toBeLessThan(2000);
	});
});
