/**
 * @title Field Value Validation
 * @description Validation of one value against a field descriptor.
 *
 * Shared by the YAML and the inline attribute diagnostics. The checks follow
 * the Lua reference validator (`schema.lua`), and a conformance test holds the
 * two to the same findings for the extension schemas in this repository.
 * The type check stays with each caller, because an inline attribute is text
 * and a YAML value is not.
 *
 * @module validation
 */

import {
	findDeclaredField,
	formatType,
	nameSpellings,
	readBooleanKeyword,
	type DeprecatedSpec,
	type FieldDescriptor,
} from "../types/schema.js";
import { compileSchemaPattern } from "./pattern.js";

/**
 * Machine-readable code of a field value finding.
 */
export type FieldFindingCode =
	| "schema-const"
	| "schema-enum"
	| "schema-min"
	| "schema-max"
	| "schema-pattern"
	| "schema-min-length"
	| "schema-max-length"
	| "schema-multiple-of"
	| "schema-unique-items"
	| "schema-property-names"
	| "schema-dependent-required"
	| "schema-additional-properties"
	| "schema-deprecated";

/**
 * One finding about a field value.
 *
 * The message of a value finding names no key, so each caller adds its own
 * prefix. The message of a deprecation names the key, quoted, and reads as a
 * sentence once the caller puts a noun such as `Option` in front.
 */
export interface FieldFinding {
	code: FieldFindingCode;
	severity: "error" | "warning" | "information";
	message: string;
}

const KNOWN_TYPES = new Set(["string", "number", "integer", "boolean", "array", "object", "null", "content"]);

function typeNames(type: string | string[] | undefined): string[] {
	if (type === undefined) {
		return [];
	}
	return Array.isArray(type) ? type : [type];
}

function matchesTypeName(value: unknown, name: string): boolean {
	switch (name) {
		case "string":
			return typeof value === "string";
		case "number":
			return typeof value === "number";
		case "integer":
			return typeof value === "number" && Number.isInteger(value);
		case "boolean":
			return typeof value === "boolean";
		case "array":
			return Array.isArray(value);
		case "object":
			return typeof value === "object" && value !== null && !Array.isArray(value);
		case "null":
			return value === null || value === undefined;
		case "content":
			return value !== null && value !== undefined;
		default:
			return false;
	}
}

/**
 * Whether a value satisfies the declared type. A type name this module does
 * not know is not checked, so a descriptor that declares only such names
 * accepts any value.
 *
 * @param value - The value, already coerced to the declared type.
 * @param type - The declared type of the field.
 */
export function matchesDeclaredType(value: unknown, type: string | string[] | undefined): boolean {
	const known = typeNames(type).filter((name) => KNOWN_TYPES.has(name));
	return known.length === 0 || known.some((name) => matchesTypeName(value, name));
}

/**
 * The forms that Lua 5.4 `tonumber` accepts, between the six ASCII spaces of
 * C `isspace`. `Number()` alone accepts more, such as `0b101`, `0o7` and a
 * no-break space, and fewer, such as `-0x10` and the hexadecimal float `0x1p4`.
 */
const LUA_SPACE = String.raw`[ \t\n\v\f\r]*`;
const LUA_DECIMAL = new RegExp(String.raw`^${LUA_SPACE}([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)${LUA_SPACE}$`);
const LUA_HEX = new RegExp(
	String.raw`^${LUA_SPACE}([+-]?)0[xX](?:([\da-fA-F]+)(?:\.([\da-fA-F]*))?|\.([\da-fA-F]+))(?:[pP]([+-]?\d+))?${LUA_SPACE}$`,
);

/**
 * Read text as a number, as Lua 5.4 `tonumber` does.
 *
 * A hexadecimal integer wraps at 64 bits, so `0xffffffffffffffff` is -1. A
 * decimal that overflows returns Infinity. Only the six ASCII spaces that Lua
 * accepts around a number are skipped.
 *
 * @param text - The text to read.
 * @returns The number, or `undefined` when Lua answers nil.
 */
export function luaToNumber(text: string): number | undefined {
	const decimal = LUA_DECIMAL.exec(text);
	if (decimal) {
		return Number(decimal[1]);
	}
	const hex = LUA_HEX.exec(text);
	if (!hex) {
		return undefined;
	}
	const [, sign, whole = "", trailing, bare, exponent] = hex;
	const fraction = trailing ?? bare;
	if (fraction === undefined && exponent === undefined) {
		const wrapped = BigInt.asIntN(64, BigInt(`0x${whole}`) * (sign === "-" ? -1n : 1n));
		return Number(wrapped);
	}
	// The significand is cut to 64 bits, with a sticky bit for what is cut, so
	// it is rounded once and never overflows. The power is applied in two
	// halves, so no intermediate overflows or underflows. A significand wider
	// than 53 bits with a subnormal result is still rounded twice, where
	// `strtod` rounds once.
	let significand = BigInt(`0x${whole}${fraction ?? ""}`);
	const excess = Math.max(significand.toString(2).length - 64, 0);
	if (excess > 0) {
		const sticky = significand & ((1n << BigInt(excess)) - 1n) ? 1n : 0n;
		significand = (significand >> BigInt(excess)) | sticky;
	}
	const mantissa = Number(significand);
	const power = Number(exponent ?? 0) - 4 * (fraction?.length ?? 0) + excess;
	const signed = sign === "-" ? -1 : 1;
	if (mantissa === 0 || power === -Infinity) {
		return 0;
	}
	if (power === Infinity) {
		return signed * Infinity;
	}
	const half = Math.trunc(power / 2);
	return signed * mantissa * 2 ** half * 2 ** (power - half);
}

function coerceScalar(value: string, name: string): { ok: boolean; value?: unknown } {
	if (name === "number" || name === "integer") {
		const number = luaToNumber(value);
		// An integer is finite, as the Lua type check requires.
		if (number !== undefined && (name === "number" || Number.isInteger(number))) {
			return { ok: true, value: number };
		}
	} else if (name === "boolean") {
		const flag = readBooleanKeyword(value);
		if (flag !== undefined) {
			return { ok: true, value: flag };
		}
	}
	return { ok: false };
}

/**
 * Coerce a value towards its declared type, as the Lua validator does.
 *
 * A value that already matches one declared type is returned unchanged, so
 * `type: [boolean, string]` keeps the text "fenced" a string. Otherwise text
 * becomes the first scalar type it can stand for: a number, an integer, or
 * `true` and `false` in any case.
 *
 * @param value - The value to coerce.
 * @param type - The declared type of the field.
 * @returns The coerced value, or the value unchanged.
 */
export function coerceFieldValue(value: unknown, type: string | string[] | undefined): unknown {
	const names = typeNames(type);
	if (names.length === 0 || value === null || value === undefined) {
		return value;
	}
	if (names.some((name) => matchesTypeName(value, name))) {
		return value;
	}
	if (typeof value === "string") {
		for (const name of names) {
			const coerced = coerceScalar(value, name);
			if (coerced.ok) {
				return coerced.value;
			}
		}
	}
	return value;
}

/**
 * Build the message of a deprecation warning.
 *
 * @param key - The key as the author wrote it.
 * @param deprecated - The `deprecated` keyword of the descriptor.
 * @returns A sentence that starts with the quoted key, such as
 *   `"old" is deprecated. Use "new" instead.`
 */
export function deprecationMessage(key: string, deprecated: boolean | string | DeprecatedSpec): string {
	if (typeof deprecated === "string") {
		return `"${key}" is deprecated: ${deprecated}.`;
	}
	if (typeof deprecated === "object") {
		const parts = [`"${key}" is deprecated`];
		if (deprecated.since) {
			parts[0] += ` since ${deprecated.since}`;
		}
		if (deprecated.message) {
			parts.push(deprecated.message);
		} else if (deprecated.replaceWith) {
			parts.push(`Use "${deprecated.replaceWith}" instead.`);
		}
		return parts.join(". ") + (parts[parts.length - 1].endsWith(".") ? "" : ".");
	}
	return `"${key}" is deprecated.`;
}

/**
 * Compare two values as `enum`, `const` and `uniqueItems` do: a scalar by
 * strict equality, an array item by item, and an object key by key.
 *
 * @param a - First value.
 * @param b - Second value.
 * @returns True when the two values hold the same data.
 */
export function valuesEqual(a: unknown, b: unknown): boolean {
	if (a === b) {
		return true;
	}
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
		return false;
	}
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => valuesEqual(item, b[index]))
		);
	}
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every((key) => Object.hasOwn(right, key) && valuesEqual(left[key], right[key]))
	);
}

function error(code: FieldFindingCode, message: string): FieldFinding {
	return { code, severity: "error", message };
}

function checkConst(value: unknown, descriptor: FieldDescriptor, findings: FieldFinding[]): void {
	if (descriptor.const === undefined) {
		return;
	}
	if (!valuesEqual(coerceFieldValue(descriptor.const, descriptor.type), value)) {
		findings.push(error("schema-const", `value must be ${JSON.stringify(descriptor.const)}.`));
	}
}

function checkEnum(value: unknown, descriptor: FieldDescriptor, findings: FieldFinding[]): void {
	if (!descriptor.enum) {
		return;
	}
	const allowed = descriptor.enum.map((literal) => coerceFieldValue(literal, descriptor.type));
	const match = allowed.some(
		(literal) =>
			valuesEqual(literal, value) ||
			(descriptor.enumCaseInsensitive === true &&
				typeof literal === "string" &&
				typeof value === "string" &&
				literal.toLowerCase() === value.toLowerCase()),
	);
	if (!match) {
		findings.push(
			error(
				"schema-enum",
				`value "${String(value)}" is not in the allowed values (${descriptor.enum.map(String).join(", ")}).`,
			),
		);
	}
}

function checkNumeric(value: number, descriptor: FieldDescriptor, findings: FieldFinding[]): void {
	if (descriptor.min !== undefined && value < descriptor.min) {
		findings.push(error("schema-min", `value ${value} is below the minimum of ${descriptor.min}.`));
	}
	if (descriptor.max !== undefined && value > descriptor.max) {
		findings.push(error("schema-max", `value ${value} exceeds the maximum of ${descriptor.max}.`));
	}
	if (descriptor.exclusiveMinimum !== undefined && value <= descriptor.exclusiveMinimum) {
		findings.push(error("schema-min", `value ${value} must be greater than ${descriptor.exclusiveMinimum}.`));
	}
	if (descriptor.exclusiveMaximum !== undefined && value >= descriptor.exclusiveMaximum) {
		findings.push(error("schema-max", `value ${value} must be less than ${descriptor.exclusiveMaximum}.`));
	}
	if (descriptor.multipleOf !== undefined && descriptor.multipleOf !== 0) {
		// The tolerance of the Lua validator (schema.lua): a binary float cannot
		// hold most decimal steps, so 0.3 / 0.1 is 2.9999999999999996.
		const quotient = value / descriptor.multipleOf;
		const distance = Math.abs(quotient - Math.floor(quotient + 0.5));
		if (distance > 1e-12 * Math.max(1, Math.abs(quotient))) {
			findings.push(error("schema-multiple-of", `value ${value} is not a multiple of ${descriptor.multipleOf}.`));
		}
	}
}

function checkString(value: string, descriptor: FieldDescriptor, findings: FieldFinding[]): void {
	if (descriptor.pattern !== undefined) {
		const { pattern, reason } = compileSchemaPattern(descriptor.pattern, descriptor.patternExact);
		if (!pattern) {
			findings.push(
				error(
					"schema-pattern",
					`the schema declares a pattern that the validator cannot compile (${reason}): "${descriptor.pattern}".`,
				),
			);
		} else if (!pattern.test(value)) {
			findings.push(
				error("schema-pattern", `value "${value}" does not match the required pattern "${descriptor.pattern}".`),
			);
		}
	}

	// Characters and not UTF-16 code units, as the Lua validator counts them.
	const length = [...value].length;
	if (descriptor.minLength !== undefined && length < descriptor.minLength) {
		findings.push(
			error("schema-min-length", `value length ${length} is below the minimum of ${descriptor.minLength}.`),
		);
	}
	if (descriptor.maxLength !== undefined && length > descriptor.maxLength) {
		findings.push(error("schema-max-length", `value length ${length} exceeds the maximum of ${descriptor.maxLength}.`));
	}
}

function checkArray(value: unknown[], descriptor: FieldDescriptor, findings: FieldFinding[]): void {
	if (descriptor.uniqueItems !== true) {
		return;
	}
	for (let index = 1; index < value.length; index++) {
		for (let earlier = 0; earlier < index; earlier++) {
			if (valuesEqual(value[earlier], value[index])) {
				findings.push(
					error(
						"schema-unique-items",
						`items must be unique, but ${JSON.stringify(value[index])} appears more than once.`,
					),
				);
				return;
			}
		}
	}
}

/** Whether an object holds a key under any of its spellings. */
function holdsKey(value: Record<string, unknown>, key: string): boolean {
	return nameSpellings(key).some((spelling) => Object.hasOwn(value, spelling) && value[spelling] !== undefined);
}

function checkAdditionalMember(
	key: string,
	member: unknown,
	additional: FieldDescriptor,
	findings: FieldFinding[],
): void {
	const coerced = coerceFieldValue(member, additional.type);
	if (coerced === null || coerced === undefined) {
		return;
	}
	if (!matchesDeclaredType(coerced, additional.type)) {
		findings.push(
			error(
				"schema-additional-properties",
				`key "${key}": expected type "${formatType(additional.type)}", got ${JSON.stringify(coerced)}.`,
			),
		);
		return;
	}
	for (const finding of validateFieldValue(key, coerced, additional)) {
		findings.push({ ...finding, message: `key "${key}": ${finding.message}` });
	}
}

function checkObject(value: Record<string, unknown>, descriptor: FieldDescriptor, findings: FieldFinding[]): void {
	if (descriptor.propertyNames !== undefined) {
		const { pattern, reason } = compileSchemaPattern(descriptor.propertyNames);
		if (!pattern) {
			findings.push(
				error(
					"schema-property-names",
					`the schema declares a propertyNames pattern that the validator cannot compile (${reason}): "${descriptor.propertyNames}".`,
				),
			);
		}
		for (const key of Object.keys(value)) {
			if (pattern && !pattern.test(key)) {
				findings.push(
					error(
						"schema-property-names",
						`key "${key}" does not match the required pattern "${descriptor.propertyNames}".`,
					),
				);
			}
		}
	}

	const { properties, additionalProperties } = descriptor;
	if (additionalProperties !== undefined && additionalProperties !== true) {
		for (const [key, member] of Object.entries(value)) {
			if (properties && findDeclaredField(properties, key) !== undefined) {
				continue;
			}
			if (additionalProperties === false) {
				// Without `properties`, the Lua validator does not read `false`.
				if (properties) {
					findings.push({
						code: "schema-additional-properties",
						severity: "warning",
						message: `key "${key}" is not a declared property.`,
					});
				}
			} else {
				checkAdditionalMember(key, member, additionalProperties, findings);
			}
		}
	}

	for (const [key, dependents] of Object.entries(descriptor.dependentRequired ?? {})) {
		if (!holdsKey(value, key) || !Array.isArray(dependents)) {
			continue;
		}
		for (const dependent of dependents) {
			if (!holdsKey(value, dependent)) {
				findings.push(error("schema-dependent-required", `"${dependent}" is required when "${key}" is present.`));
			}
		}
	}
}

/**
 * Validate one value against a field descriptor.
 *
 * Checks `deprecated`, `const`, `enum` (with `enumCaseInsensitive`), the numeric bounds,
 * `multipleOf`, `pattern`, `minLength`, `maxLength`, `uniqueItems`,
 * `propertyNames`, `dependentRequired` and `additionalProperties`. A missing
 * value, a value of another type than the declared one, a `content` value, and
 * the value of a field deprecated with a `replaceWith` get the deprecation
 * finding only: the caller reports a type error, content is not checked, and a
 * replaced value belongs to its replacement.
 *
 * @param key - The key as the author wrote it, used by the deprecation message.
 * @param value - The value, already coerced to the declared type when it was text.
 * @param descriptor - The descriptor of the field.
 * @returns The findings, in the order of the checks. Empty when the value is valid.
 */
export function validateFieldValue(key: string, value: unknown, descriptor: FieldDescriptor): FieldFinding[] {
	const findings: FieldFinding[] = [];

	if (descriptor.deprecated) {
		findings.push({
			code: "schema-deprecated",
			severity: "warning",
			message: deprecationMessage(key, descriptor.deprecated),
		});
	}

	// The Lua validator moves a value with a replacement to the replacement,
	// and so never holds it to this descriptor.
	const forwarded = typeof descriptor.deprecated === "object" && Boolean(descriptor.deprecated?.replaceWith);

	if (
		forwarded ||
		value === null ||
		value === undefined ||
		typeNames(descriptor.type).includes("content") ||
		!matchesDeclaredType(value, descriptor.type)
	) {
		return findings;
	}

	checkConst(value, descriptor, findings);
	checkEnum(value, descriptor, findings);
	if (typeof value === "number") {
		checkNumeric(value, descriptor, findings);
	}
	if (typeof value === "string") {
		checkString(value, descriptor, findings);
	}
	if (Array.isArray(value)) {
		checkArray(value, descriptor, findings);
	} else if (typeof value === "object") {
		checkObject(value as Record<string, unknown>, descriptor, findings);
	}

	return findings;
}
