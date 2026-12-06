import { findDeclaredField, isWrittenAs, type FieldDescriptor } from "@quarto-wizard/schema";

/**
 * Find the descriptor that declares a written key, as `findDeclaredField` does.
 */
export function findFieldDescriptor(fields: Record<string, FieldDescriptor>, key: string): FieldDescriptor | undefined {
	const name = findDeclaredField(fields, key);
	return name === undefined ? undefined : fields[name];
}

/**
 * The field that a deprecated descriptor forwards its value to.
 */
export function replaceWithOf(descriptor: FieldDescriptor): string | undefined {
	return typeof descriptor.deprecated === "object" && descriptor.deprecated !== null
		? descriptor.deprecated.replaceWith
		: undefined;
}

/**
 * Tell whether a required field is present, as the Lua validator counts it.
 * The field is present when it is written under its name or an alias, in
 * either hyphen or underscore spelling, or when a deprecated field that
 * names it exactly in `replaceWith` is written, because the value moves to it.
 * A required field that is itself deprecated with `replaceWith` and written
 * is not present, because the validator clears it, defaults included.
 * Otherwise a default fills the field before the check.
 *
 * @param name - The declared name of the required field.
 * @param descriptor - The descriptor of the required field.
 * @param written - The names written in the document.
 * @param descriptors - Every descriptor that applies, by declared name.
 */
export function isRequiredPresent(
	name: string,
	descriptor: FieldDescriptor,
	written: Record<string, unknown>,
	descriptors: Record<string, FieldDescriptor>,
): boolean {
	const ownWritten = [name, ...(descriptor.aliases ?? [])].some((n) => isWrittenAs(written, n));
	const cleared = replaceWithOf(descriptor) !== undefined && ownWritten;
	if (!cleared && (ownWritten || descriptor.default !== undefined)) {
		return true;
	}
	return Object.entries(descriptors).some(
		([other, candidate]) =>
			replaceWithOf(candidate) === name && [other, ...(candidate.aliases ?? [])].some((n) => isWrittenAs(written, n)),
	);
}
