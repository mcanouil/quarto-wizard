import { pluralise, type ExtensionFailure, type RepositoryFailure, type UpdateCheckResult } from "@quarto-wizard/core";
import { logMessage } from "./log";

type CheckFailures = Pick<UpdateCheckResult, "repositoryFailures" | "extensionFailures">;

/**
 * Names what an update check could not reach, for example "1 repository and 2 extensions",
 * or returns an empty string when it reached everything.
 */
export function uncheckedText(check: CheckFailures): string {
	const parts: string[] = [];
	if (check.repositoryFailures.length > 0) {
		parts.push(pluralise(check.repositoryFailures.length, "repository", "repositories"));
	}
	if (check.extensionFailures.length > 0) {
		parts.push(pluralise(check.extensionFailures.length, "extension"));
	}
	return parts.join(" and ");
}

function failureLine(name: string, message: string): string {
	return `Failed to check updates for ${name}: ${message.replace(/\.$/, "")}.`;
}

/**
 * Writes the warning for a repository that an update check could not reach.
 */
export function repositoryFailureLine(failure: RepositoryFailure): string {
	return failureLine(failure.repository, failure.message);
}

/**
 * Writes the warning for an extension that an update check could not reach.
 * The project is named only when the message does not already name the folder.
 */
export function extensionFailureLine(failure: ExtensionFailure): string {
	const where = failure.directory ? "" : ` in ${failure.projectDir}`;
	return failureLine(`${failure.extension}${where}`, failure.message);
}

/**
 * Logs one warning for each repository and each extension that an update check could not reach.
 */
export function logUncheckedFailures(check: CheckFailures): void {
	for (const failure of check.repositoryFailures) {
		logMessage(repositoryFailureLine(failure), "warn");
	}
	for (const failure of check.extensionFailures) {
		logMessage(extensionFailureLine(failure), "warn");
	}
}
