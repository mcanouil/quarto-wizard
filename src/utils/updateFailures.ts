import { pluralise, type UpdateCheckResult } from "@quarto-wizard/core";
import { logMessage } from "./log";

type CheckFailures = Pick<UpdateCheckResult, "repositoryFailures" | "extensionFailures">;

/**
 * Counts the repositories and the extensions that an update check could not reach.
 */
export function uncheckedCount(check: CheckFailures): number {
	return check.repositoryFailures.length + check.extensionFailures.length;
}

/**
 * Names what an update check could not reach, for example "1 repository and 2 extensions",
 * or returns an empty string when it reached everything.
 */
export function uncheckedText(check: CheckFailures): string {
	const parts = [
		...(check.repositoryFailures.length > 0
			? [pluralise(check.repositoryFailures.length, "repository", "repositories")]
			: []),
		...(check.extensionFailures.length > 0 ? [pluralise(check.extensionFailures.length, "extension")] : []),
	];
	return parts.join(" and ");
}

/**
 * Logs one warning for each repository and each extension that an update check could not reach.
 */
export function logUncheckedFailures(check: CheckFailures): void {
	for (const failure of check.repositoryFailures) {
		logMessage(`Failed to check updates for ${failure.repository}: ${failure.message}.`, "warn");
	}
	for (const failure of check.extensionFailures) {
		logMessage(
			`Failed to check updates for ${failure.extension} in ${failure.projectDir}: ${failure.message}.`,
			"warn",
		);
	}
}
