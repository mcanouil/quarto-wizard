/**
 * @title Schema Patterns
 * @description Compiles and runs the `pattern` and `propertyNames` keywords.
 *
 * A schema pattern accepts the subset of JavaScript regular expressions that
 * the Lua reference validator (`schema.lua`, `_compile_pattern`) can compile:
 * single characters, character classes and `.`, each with an optional greedy
 * `*`, `+` or `?`, groups without a quantifier, alternation, and `^` and `$`
 * at the ends. A pattern outside the subset is refused with the reason that
 * the Lua validator gives.
 *
 * Alternation expands into at most 64 branches, as in Lua, and each branch is
 * a sequence of quantified characters. A match runs as a set of positions in
 * that sequence, so it takes time in proportion to the length of the value
 * times the length of the pattern, and never backtracks.
 *
 * @module validation
 */

/** Most branches that alternation may expand into, as in the Lua validator. */
const MAX_PATTERN_BRANCHES = 64;

/** Escapes outside a class that the Lua validator maps to a class. */
const SHORTHAND_OUTSIDE = new Set(["d", "D", "w", "W", "s", "S"]);

/** Escapes inside a class that the Lua validator maps. `\W` has no Lua form there. */
const SHORTHAND_INSIDE = new Set(["d", "D", "w", "s", "S"]);

/** Control escapes with a Lua equivalent. */
const CONTROL_ESCAPES = new Set(["n", "t", "r", "f", "v"]);

interface Step {
	/** Matches one UTF-16 code unit. */
	readonly matches: RegExp;
	/** Whether the step may be skipped. */
	readonly optional: boolean;
	/** Whether the step may repeat. */
	readonly repeats: boolean;
}

type Branch = readonly Step[];

/**
 * A compiled schema pattern.
 */
export interface SchemaPattern {
	/**
	 * Tell whether the pattern matches the value, anywhere in it unless the
	 * pattern is anchored.
	 */
	test(value: string): boolean;
}

/**
 * The result of compiling a schema pattern: the pattern, or the reason it is
 * refused.
 */
export type SchemaPatternResult =
	{ pattern: SchemaPattern; reason?: undefined } | { pattern?: undefined; reason: string };

class Refusal extends Error {}

function refuse(reason: string): never {
	throw new Refusal(reason);
}

function isAlphanumeric(char: string): boolean {
	return /^[A-Za-z0-9]$/.test(char);
}

function addBranch(branches: Branch[], branch: Branch): void {
	if (branches.length >= MAX_PATTERN_BRANCHES) {
		refuse(`alternation expands past ${MAX_PATTERN_BRANCHES} branches`);
	}
	branches.push(branch);
}

function cross(prefixes: Branch[], continuations: Branch[]): Branch[] {
	const out: Branch[] = [];
	for (const prefix of prefixes) {
		for (const continuation of continuations) {
			addBranch(out, [...prefix, ...continuation]);
		}
	}
	return out;
}

class PatternParser {
	private position = 0;
	anchorStart = false;
	anchorEnd = false;
	hasTopLevelAlternation = false;

	constructor(private readonly source: string) {}

	parse(): Branch[] {
		const branches = this.parseAlternation(0);
		if (this.position < this.source.length) {
			refuse('unbalanced ")" in pattern');
		}
		if (this.hasTopLevelAlternation && (this.anchorStart || this.anchorEnd)) {
			refuse("unsupported anchor in a top-level alternation");
		}
		return branches;
	}

	private char(offset = 0): string {
		return this.source.charAt(this.position + offset);
	}

	private parseAlternation(depth: number): Branch[] {
		const all: Branch[] = [];
		let alternates = false;
		for (;;) {
			for (const branch of this.parseSequence(depth)) {
				addBranch(all, branch);
			}
			if (this.char() !== "|") {
				break;
			}
			this.position += 1;
			alternates = true;
		}
		if (depth === 0 && alternates) {
			this.hasTopLevelAlternation = true;
		}
		return all;
	}

	private parseSequence(depth: number): Branch[] {
		let branches: Branch[] = [[]];
		let first = true;
		while (this.position < this.source.length) {
			const char = this.char();
			if (char === "|" || char === ")") {
				break;
			}
			branches = cross(branches, this.parseAtom(depth, first));
			first = false;
		}
		return branches;
	}

	private parseQuantifier(atom: string): Branch[] {
		const char = this.char();
		if (char !== "*" && char !== "+" && char !== "?") {
			return [[step(atom, false, false)]];
		}
		if (this.char(1) === "?") {
			refuse(`unsupported non-greedy quantifier "${char}?"`);
		}
		this.position += 1;
		if (char === "+") {
			return [[step(atom, false, false), step(atom, true, true)]];
		}
		return [[step(atom, true, char === "*")]];
	}

	/**
	 * Read the escape at the current position, refusing the escapes that the
	 * Lua validator has no form for.
	 *
	 * @param shorthands - The shorthand classes, such as `\\d`, allowed here.
	 */
	private readEscape(shorthands: ReadonlySet<string>): string {
		const next = this.char(1);
		if (next === "") {
			refuse("trailing backslash");
		}
		if (next === "W" && !shorthands.has(next)) {
			refuse('unsupported "\\W" inside a character class');
		}
		if (/^[1-9]$/.test(next)) {
			refuse(`unsupported backreference "\\${next}"`);
		}
		if (!shorthands.has(next) && !CONTROL_ESCAPES.has(next) && isAlphanumeric(next)) {
			refuse(`unsupported escape "\\${next}"`);
		}
		this.position += 2;
		return `\\${next}`;
	}

	private parseClass(): string {
		let out = "[";
		this.position += 1;
		if (this.char() === "^") {
			out += "^";
			this.position += 1;
		}
		if (this.char() === "]") {
			out += "\\]";
			this.position += 1;
		}
		while (this.position < this.source.length) {
			const char = this.char();
			if (char === "]") {
				this.position += 1;
				return out + "]";
			}
			if (char === "\\") {
				out += this.readEscape(SHORTHAND_INSIDE);
			} else {
				out += char;
				this.position += 1;
			}
		}
		refuse("unterminated character class");
	}

	private parseAtom(depth: number, atSequenceStart: boolean): Branch[] {
		const char = this.char();

		if (char === "(") {
			if (this.char(1) === "?") {
				const marker = this.char(2);
				if (marker === "=" || marker === "!" || marker === "<") {
					refuse("unsupported lookahead or lookbehind");
				}
				if (marker !== ":") {
					refuse(`unsupported group modifier "(?${marker}"`);
				}
				this.position += 3;
			} else {
				this.position += 1;
			}
			const branches = this.parseAlternation(depth + 1);
			if (this.char() !== ")") {
				refuse("unterminated group");
			}
			this.position += 1;
			const quantifier = this.char();
			if (quantifier === "*" || quantifier === "+" || quantifier === "?") {
				refuse("unsupported quantifier applied to a group");
			}
			return branches;
		}

		if (char === "[") {
			return this.parseQuantifier(this.parseClass());
		}

		if (char === "\\") {
			return this.parseQuantifier(this.readEscape(SHORTHAND_OUTSIDE));
		}

		if (char === "^") {
			if (depth !== 0 || !atSequenceStart || this.position !== 0) {
				refuse('unsupported anchor "^" away from the start of the pattern');
			}
			this.position += 1;
			this.anchorStart = true;
			return [[]];
		}

		if (char === "$") {
			if (depth !== 0 || this.position !== this.source.length - 1) {
				refuse('unsupported anchor "$" away from the end of the pattern');
			}
			this.position += 1;
			this.anchorEnd = true;
			return [[]];
		}

		if (char === "{") {
			refuse('unsupported counted quantifier "{n,m}"');
		}

		if (char === "*" || char === "+" || char === "?") {
			refuse(`quantifier "${char}" with nothing to repeat`);
		}

		this.position += 1;
		return this.parseQuantifier(char === "." ? "." : char.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
	}
}

function step(atom: string, optional: boolean, repeats: boolean): Step {
	try {
		return { matches: new RegExp(`^${atom}$`), optional, repeats };
	} catch (error) {
		refuse(error instanceof Error ? error.message : String(error));
	}
}

/** Add a position and every position reachable from it by skipping optional steps. */
function addClosure(branch: Branch, start: number, states: Set<number>): void {
	for (let index = start; !states.has(index); index++) {
		states.add(index);
		if (index >= branch.length || !branch[index].optional) {
			return;
		}
	}
}

function branchMatches(branch: Branch, value: string, anchorStart: boolean, anchorEnd: boolean): boolean {
	let states = new Set<number>();
	addClosure(branch, 0, states);
	for (let offset = 0; ; offset++) {
		if (states.has(branch.length) && (!anchorEnd || offset === value.length)) {
			return true;
		}
		if (offset === value.length) {
			return false;
		}
		const unit = value.charAt(offset);
		const next = new Set<number>();
		for (const index of states) {
			if (index < branch.length && branch[index].matches.test(unit)) {
				if (branch[index].repeats) {
					addClosure(branch, index, next);
				}
				addClosure(branch, index + 1, next);
			}
		}
		if (!anchorStart) {
			addClosure(branch, 0, next);
		}
		states = next;
	}
}

/**
 * Compile a schema pattern.
 *
 * @param source - The pattern as the schema writes it.
 * @param exact - Whether the pattern must match the whole value (`patternExact`).
 * @returns The compiled pattern, or the reason the Lua validator refuses it.
 */
export function compileSchemaPattern(source: string, exact = false): SchemaPatternResult {
	const key = `${exact ? "exact" : "free"}:${source}`;
	let result = compiled.get(key);
	if (result === undefined) {
		result = compile(source, exact);
		if (compiled.size >= MAX_COMPILED_PATTERNS) {
			compiled.clear();
		}
		compiled.set(key, result);
	}
	return result;
}

/**
 * Compiled patterns by exactness and source, as a schema is checked many
 * times. Each edit of a pattern in a schema file adds a source, so the map is
 * emptied when it grows past its bound.
 */
const compiled = new Map<string, SchemaPatternResult>();
const MAX_COMPILED_PATTERNS = 1024;

function compile(source: string, exact: boolean): SchemaPatternResult {
	const parser = new PatternParser(source);
	let branches: Branch[];
	try {
		branches = parser.parse();
	} catch (error) {
		if (error instanceof Refusal) {
			return { reason: error.message };
		}
		throw error;
	}
	const anchorStart = exact || parser.anchorStart;
	const anchorEnd = exact || parser.anchorEnd;
	return {
		pattern: {
			test: (value) => branches.some((branch) => branchMatches(branch, value, anchorStart, anchorEnd)),
		},
	};
}
