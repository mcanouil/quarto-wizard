/**
 * @title Type Guards Module
 * @description Shared runtime checks for values read from YAML or JSON.
 *
 * @module types
 */

/**
 * Whether a value is an object that is neither null nor an array.
 *
 * @param value - Value read from YAML or JSON
 * @returns True for an object of keys and values
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
