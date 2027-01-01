/**
 * @title Schema Patterns
 * @description Compiles and runs the `pattern` and `propertyNames` keywords.
 *
 * A schema pattern accepts the subset of JavaScript regular expressions that
 * the Lua reference validator (`schema.lua`, `_compile_pattern`) can compile,
 * as the "Pattern syntax" section of the schema specification lists it. A
 * pattern outside the subset is refused with the reason that the Lua validator
 * gives.
 *
 * The parser follows the Lua compiler step by step. Each branch carries the
 * Lua pattern that the Lua compiler writes for it, so that the 64-branch limit
 * counts the same branches, and a list of steps that this module matches.
 * Each step matches one character, or is a word boundary. A match runs as a
 * set of positions in the steps, so it takes time in proportion to the length
 * of the value times the length of the pattern, and never backtracks.
 *
 * @module validation
 */

/** Most branches that a pattern may expand into, as in the Lua validator. */
const MAX_PATTERN_BRANCHES = 64;

/** Highest count of a counted quantifier, as in the Lua validator. */
const MAX_PATTERN_REPEAT = 100;

/** Lua forms of the shorthand classes outside a character class. */
const ESCAPE_OUTSIDE: Readonly<Record<string, string>> = { d: "[0-9]", w: "[A-Za-z0-9_]", s: "[ \t\n\r\f\v]" };

/** The members that each negated shorthand class excludes, in Lua. */
const NEGATED_OUTSIDE: Readonly<Record<string, string>> = { D: "0-9", W: "A-Za-z0-9_", S: " \t\n\r\f\v" };

/**
 * Lua forms of the shorthand classes inside a character class. A negated one
 * is written as its ASCII members, and `parseClass` adds the other characters.
 */
const ESCAPE_INSIDE: Readonly<Record<string, string>> = {
	d: "0-9",
	D: "\0-/:-\x7f",
	w: "A-Za-z0-9_",
	W: "\0-/:-@[-^`{-\x7f",
	s: " \t\n\r\f\v",
	S: "\0-\x08\x0e-\x1f!-\x7f",
};

/**
 * JavaScript sources of the shorthand classes, limited to ASCII as in the Lua
 * validator, where `\s` is not a Unicode space class.
 */
const SHORTHAND_SOURCE: Readonly<Record<string, string>> = {
	d: "0-9",
	D: "\\D",
	w: "A-Za-z0-9_",
	W: "\\W",
	s: " \\t\\n\\r\\f\\v",
	S: "\\0-\\x08\\x0e-\\x1f!-\\uffff",
};

/** Control escapes with a Lua equivalent. */
const CONTROL_ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", f: "\f", v: "\v" };

/** Characters that Lua reads as magic outside a character class. */
const LUA_MAGIC = "^$()%.[]*+-?";

/** The Lua item of `.`, which matches any character except a line break. */
const DOT = "[^\n\r]";

const UTF8_CONTINUATION = "\x80-\xbf";

const UTF8_LEAD = "\xc0-\xff";

const LONE_SURROGATE = "\ud800";

type Step =
	| {
			readonly kind: "character";
			readonly matches: (char: string) => boolean;
			readonly optional: boolean;
			readonly repeats: boolean;
	  }
	| { readonly kind: "boundary"; readonly wordAfter: boolean };

interface Branch {
	/** The Lua pattern of the branch, which tells two branches apart. */
	readonly key: string;
	readonly steps: readonly Step[];
}

/** One Lua item that matches one character, with the JavaScript source of the same character set. */
interface ItemAtom {
	readonly item: string;
	readonly source: string;
	/** The Lua sequence of one whole character, for a class that matches characters outside ASCII. */
	readonly sequence?: string;
}

/** A group or a character of two or more bytes. */
interface BranchesAtom {
	readonly branches: readonly Branch[];
	/** The Lua item and source of an unbounded run of a two-byte character. */
	readonly run?: { readonly item: string; readonly source: string };
	readonly label?: string;
}

type Atom = ItemAtom | BranchesAtom;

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

const BRANCH_LIMIT = `alternation expands past ${MAX_PATTERN_BRANCHES} branches`;

function escapeLiteral(char: string): string {
	return LUA_MAGIC.includes(char) ? `%${char}` : char;
}

function escapeSource(char: string): string {
	return char.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
}

function utf8Length(char: string): number {
	const point = char.codePointAt(0) ?? 0;
	return point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
}

/**
 * A step that matches one character of a JavaScript character set.
 *
 * The set is compiled without the `u` flag, so a character outside the Basic
 * Multilingual Plane is two code units to it. A set holds only ASCII members,
 * so such a character matches a negated set, `.` and the negated shorthands, as
 * one lone surrogate does, unless the step is that character written literally.
 */
function character(source: string, optional = false, repeats = false): Step {
	let set: RegExp;
	try {
		set = new RegExp(`^(?:${source})$`);
	} catch {
		// The Lua validator compiles a range such as `[z-a]`, and it matches nothing.
		set = /(?!)/;
	}
	const matchesAstral = set.test(LONE_SURROGATE);
	const matches = (char: string): boolean => set.test(char) || (char.length > 1 && matchesAstral);
	return { kind: "character", matches, optional, repeats };
}

function cross(prefixes: readonly Branch[], continuations: readonly Branch[]): Branch[] {
	const out: Branch[] = [];
	for (const prefix of prefixes) {
		for (const continuation of continuations) {
			if (out.length >= MAX_PATTERN_BRANCHES) {
				refuse(BRANCH_LIMIT);
			}
			out.push({ key: prefix.key + continuation.key, steps: [...prefix.steps, ...continuation.steps] });
		}
	}
	return out;
}

/** Write out each count from `min` to `max` of a repeated atom, without duplicates. */
function repeatBranches(branches: readonly Branch[], min: number, max: number): Branch[] {
	const out: Branch[] = [];
	const seen = new Set<string>();
	const add = (list: readonly Branch[]): void => {
		for (const branch of list) {
			if (!seen.has(branch.key)) {
				if (out.length >= MAX_PATTERN_BRANCHES) {
					refuse(BRANCH_LIMIT);
				}
				seen.add(branch.key);
				out.push(branch);
			}
		}
	};
	let current: Branch[] = [{ key: "", steps: [] }];
	if (min === 0) {
		add(current);
	}
	for (let count = 1; count <= max; count++) {
		current = cross(current, branches);
		if (count >= min) {
			add(current);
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
				if (all.length >= MAX_PATTERN_BRANCHES) {
					refuse(BRANCH_LIMIT);
				}
				all.push(branch);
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
		let branches: Branch[] = [{ key: "", steps: [] }];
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

	/**
	 * Read a quantifier: `*`, `+`, `?`, `{n}`, `{n,}` or `{n,m}`, with an
	 * optional lazy `?`, which never changes whether a value matches.
	 *
	 * @returns The fewest and most repetitions, with `max` undefined for no
	 *   bound, or undefined when no quantifier follows.
	 */
	private parseQuantifier(): { min: number; max: number | undefined } | undefined {
		const char = this.char();
		let min: number;
		let max: number | undefined;
		if (char === "*") {
			[min, max] = [0, undefined];
			this.position += 1;
		} else if (char === "+") {
			[min, max] = [1, undefined];
			this.position += 1;
		} else if (char === "?") {
			[min, max] = [0, 1];
			this.position += 1;
		} else if (char === "{") {
			const counted = /^\{(\d+)(?:(,)(\d*))?\}/.exec(this.source.slice(this.position));
			if (!counted) {
				return undefined;
			}
			const [whole, low, comma = "", high = ""] = counted;
			min = Number(low);
			max = comma === "" ? min : high !== "" ? Number(high) : undefined;
			if (max !== undefined && max < min) {
				refuse(`counted quantifier "{${low},${high}}" is out of order`);
			}
			if ((max ?? min) > MAX_PATTERN_REPEAT) {
				refuse(`counted quantifier above ${MAX_PATTERN_REPEAT}`);
			}
			this.position += whole.length;
		} else {
			return undefined;
		}
		if (this.char() === "?") {
			this.position += 1;
		}
		return { min, max };
	}

	private quantify(atom: Atom): readonly Branch[] {
		const quantifier = this.parseQuantifier();
		if ("item" in atom) {
			const one: Branch = { key: atom.sequence ?? atom.item, steps: [character(atom.source)] };
			if (quantifier === undefined) {
				return [one];
			}
			const { min, max } = quantifier;
			const run: Branch = { key: `${atom.item}*`, steps: [character(atom.source, true, true)] };
			if (atom.sequence !== undefined) {
				return max === undefined ? cross(repeatBranches([one], min, min), [run]) : repeatBranches([one], min, max);
			}
			if (max === undefined) {
				if (min === 0) {
					return [run];
				}
				const steps = [...Array.from({ length: min }, () => character(atom.source)), run.steps[0]];
				return [{ key: `${atom.item.repeat(min - 1)}${atom.item}+`, steps }];
			}
			if (min === 0 && max === 1) {
				return [{ key: `${atom.item}?`, steps: [character(atom.source, true)] }];
			}
			// One branch per count, as the Lua validator writes them.
			return repeatBranches([one], min, max);
		}
		if (quantifier === undefined) {
			return atom.branches;
		}
		const { min, max } = quantifier;
		if (max !== undefined) {
			return repeatBranches(atom.branches, min, max);
		}
		if (!atom.run) {
			refuse(`unsupported unbounded quantifier applied to ${atom.label ?? "a group"}`);
		}
		const run: Branch = { key: `${atom.run.item}*`, steps: [character(atom.run.source, true, true)] };
		return cross(repeatBranches(atom.branches, min, min), [run]);
	}

	/** Read one literal character, which may take more than one UTF-16 code unit. */
	private parseLiteral(): readonly Branch[] {
		const char = String.fromCodePoint(this.source.codePointAt(this.position) ?? 0);
		this.position += char.length;
		const size = utf8Length(char);
		const source = escapeSource(char);
		if (size === 1) {
			return this.quantify({ item: escapeLiteral(char), source });
		}
		return this.quantify({
			branches: [{ key: char, steps: [character(source)] }],
			run: size === 2 ? { item: `[${char}]`, source } : undefined,
			label: "a non-ASCII character of three or more bytes",
		});
	}

	private parseClass(): ItemAtom {
		let item = "[";
		let source = "[";
		let negated = false;
		let negatedShorthand = false;
		this.position += 1;
		if (this.char() === "^") {
			item += "^";
			source += "^";
			negated = true;
			this.position += 1;
		}
		if (this.char() === "]") {
			item += "%]";
			source += "\\]";
			this.position += 1;
		}
		// JavaScript reads a hyphen beside a shorthand class, as in `[\w-.]`, as a literal.
		let afterShorthand = false;
		while (this.position < this.source.length) {
			const char = this.char();
			const next = this.char(1);
			const literalHyphen =
				char === "-" && (afterShorthand || (next === "\\" && Object.hasOwn(ESCAPE_INSIDE, this.char(2))));
			afterShorthand = false;
			if (char === "]") {
				this.position += 1;
				const sequence =
					negated === negatedShorthand
						? undefined
						: `${item}${negated ? UTF8_CONTINUATION : UTF8_LEAD}][${UTF8_CONTINUATION}]*`;
				const others = negatedShorthand ? `${UTF8_CONTINUATION}${UTF8_LEAD}` : "";
				return { item: `${item}${others}]`, source: `${source}]`, sequence };
			}
			if (char.charCodeAt(0) >= 0x80 || (char === "\\" && next !== "" && next.charCodeAt(0) >= 0x80)) {
				refuse("unsupported non-ASCII character inside a character class");
			}
			if (literalHyphen) {
				item += "%-";
				source += "\\-";
				this.position += 1;
			} else if (char === "\\") {
				if (next === "") {
					refuse("trailing backslash");
				}
				if (Object.hasOwn(ESCAPE_INSIDE, next)) {
					afterShorthand = true;
					negatedShorthand ||= Object.hasOwn(NEGATED_OUTSIDE, next);
					item += ESCAPE_INSIDE[next];
					source += SHORTHAND_SOURCE[next];
					this.position += 2;
					continue;
				} else if (/^[1-9]$/.test(next)) {
					refuse(`unsupported backreference "\\${next}"`);
				} else if (Object.hasOwn(CONTROL_ESCAPES, next)) {
					item += CONTROL_ESCAPES[next];
				} else if (/^[A-Za-z0-9]$/.test(next)) {
					refuse(`unsupported escape "\\${next}"`);
				} else {
					item += `%${next}`;
				}
				source += `\\${next}`;
				this.position += 2;
			} else {
				item += char === "%" ? "%%" : char;
				source += char;
				this.position += 1;
			}
		}
		refuse("unterminated character class");
	}

	private parseEscape(): readonly Branch[] {
		const next = this.char(1);
		if (next === "") {
			refuse("trailing backslash");
		}
		if (/^[1-9]$/.test(next)) {
			refuse(`unsupported backreference "\\${next}"`);
		}
		this.position += 2;
		if (next === "b") {
			// A word boundary takes no quantifier, so one that follows has nothing to repeat.
			return [
				{ key: "%f[A-Za-z0-9_]", steps: [{ kind: "boundary", wordAfter: true }] },
				{ key: "%f[^A-Za-z0-9_]", steps: [{ kind: "boundary", wordAfter: false }] },
			];
		}
		if (Object.hasOwn(NEGATED_OUTSIDE, next)) {
			const body = `[^${NEGATED_OUTSIDE[next]}`;
			return this.quantify({
				item: `${body}]`,
				source: `[^${SHORTHAND_SOURCE[next.toLowerCase()]}]`,
				sequence: `${body}${UTF8_CONTINUATION}][${UTF8_CONTINUATION}]*`,
			});
		}
		if (next.charCodeAt(0) >= 0x80) {
			this.position -= 1;
			return this.parseLiteral();
		}
		if (Object.hasOwn(ESCAPE_OUTSIDE, next)) {
			return this.quantify({ item: ESCAPE_OUTSIDE[next], source: `[${SHORTHAND_SOURCE[next]}]` });
		}
		if (Object.hasOwn(CONTROL_ESCAPES, next)) {
			return this.quantify({ item: CONTROL_ESCAPES[next], source: `\\${next}` });
		}
		if (/^[A-Za-z0-9]$/.test(next)) {
			refuse(`unsupported escape "\\${next}"`);
		}
		return this.quantify({ item: escapeLiteral(next), source: escapeSource(next) });
	}

	private parseAtom(depth: number, atSequenceStart: boolean): readonly Branch[] {
		const char = this.char();

		if (char === "(") {
			if (this.char(1) === "?") {
				const marker = this.char(2);
				const named = marker === "<" ? /^\(\?<[A-Za-z_$][A-Za-z0-9_$]*>/.exec(this.source.slice(this.position)) : null;
				if (named) {
					this.position += named[0].length;
				} else if (marker === "=" || marker === "!" || marker === "<") {
					refuse("unsupported lookahead or lookbehind");
				} else if (marker !== ":") {
					refuse(`unsupported group modifier "(?${marker}"`);
				} else {
					this.position += 3;
				}
			} else {
				this.position += 1;
			}
			const branches = this.parseAlternation(depth + 1);
			if (this.char() !== ")") {
				refuse("unterminated group");
			}
			this.position += 1;
			return this.quantify({ branches });
		}

		if (char === "[") {
			return this.quantify(this.parseClass());
		}

		if (char === "\\") {
			return this.parseEscape();
		}

		if (char === "^") {
			if (depth !== 0 || !atSequenceStart || this.position !== 0) {
				refuse('unsupported anchor "^" away from the start of the pattern');
			}
			this.position += 1;
			this.anchorStart = true;
			return [{ key: "", steps: [] }];
		}

		if (char === "$") {
			if (depth !== 0 || this.position !== this.source.length - 1) {
				refuse('unsupported anchor "$" away from the end of the pattern');
			}
			this.position += 1;
			this.anchorEnd = true;
			return [{ key: "", steps: [] }];
		}

		if (char === "{" && /^\{\d+(?:,\d*)?\}/.test(this.source.slice(this.position))) {
			refuse('counted quantifier "{n,m}" with nothing to repeat');
		}

		if (char === "*" || char === "+" || char === "?") {
			refuse(`quantifier "${char}" with nothing to repeat`);
		}

		if (char === ".") {
			this.position += 1;
			return this.quantify({
				item: DOT,
				source: "[^\\n\\r]",
				sequence: `[^\n\r${UTF8_CONTINUATION}][${UTF8_CONTINUATION}]*`,
			});
		}

		return this.parseLiteral();
	}
}

function isWordCharacter(char: string | undefined): boolean {
	return char !== undefined && /^[A-Za-z0-9_]$/.test(char);
}

/**
 * Add a position, and every position reachable from it by skipping optional
 * steps or by passing a word boundary that holds at the offset.
 */
function addClosure(
	steps: readonly Step[],
	start: number,
	chars: readonly string[],
	offset: number,
	states: Set<number>,
): void {
	for (let index = start; index <= steps.length && !states.has(index); index++) {
		const step = steps[index];
		if (step?.kind === "boundary") {
			const before = isWordCharacter(chars[offset - 1]);
			const after = isWordCharacter(chars[offset]);
			if (after !== step.wordAfter || before === after) {
				return;
			}
			continue;
		}
		states.add(index);
		if (step === undefined || !step.optional) {
			return;
		}
	}
}

function branchMatches(branch: Branch, chars: readonly string[], anchorStart: boolean, anchorEnd: boolean): boolean {
	const { steps } = branch;
	let states = new Set<number>();
	addClosure(steps, 0, chars, 0, states);
	for (let offset = 0; ; offset++) {
		if (states.has(steps.length) && (!anchorEnd || offset === chars.length)) {
			return true;
		}
		if (offset === chars.length) {
			return false;
		}
		const next = new Set<number>();
		for (const index of states) {
			const step = steps[index];
			if (step?.kind === "character" && step.matches(chars[offset])) {
				if (step.repeats) {
					addClosure(steps, index, chars, offset + 1, next);
				}
				addClosure(steps, index + 1, chars, offset + 1, next);
			}
		}
		if (!anchorStart) {
			addClosure(steps, 0, chars, offset + 1, next);
		}
		states = next;
	}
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
			test: (value) => {
				const chars = Array.from(value);
				return branches.some((branch) => branchMatches(branch, chars, anchorStart, anchorEnd));
			},
		},
	};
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
