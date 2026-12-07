import * as assert from "assert";
import { extensionFailureLine, repositoryFailureLine, uncheckedText } from "../../utils/updateFailures";

suite("Update Failures Test Suite", () => {
	test("names nothing when the check reached everything", () => {
		assert.strictEqual(uncheckedText({ repositoryFailures: [], extensionFailures: [] }), "");
	});

	test("names repositories and extensions together", () => {
		const text = uncheckedText({
			repositoryFailures: [{ repository: "acme/one", message: "not found", projectDirs: ["/p"] }],
			extensionFailures: [
				{ extension: "acme/two", projectDir: "/p", message: "unreadable" },
				{ extension: "demo", projectDir: "/p", message: "ambiguous" },
			],
		});
		assert.strictEqual(text, "1 repository and 2 extensions");
	});

	test("names the project of an ambiguous target", () => {
		assert.strictEqual(
			extensionFailureLine({ extension: "demo", projectDir: "/p", message: "ambiguous" }),
			"Failed to check updates for demo in /p: ambiguous.",
		);
	});

	test("names the folder of an unreadable manifest once", () => {
		const directory = "/p/_extensions/acme/broken";
		const line = extensionFailureLine({
			extension: "acme/broken",
			projectDir: "/p",
			directory,
			message: `The manifest in ${directory} cannot be read.`,
		});
		assert.strictEqual(line, `Failed to check updates for acme/broken: The manifest in ${directory} cannot be read.`);
	});

	test("ends a repository warning with one full stop", () => {
		assert.strictEqual(
			repositoryFailureLine({
				repository: "quarto-ext/fontawesome",
				message: "Access denied to quarto-ext/fontawesome.",
				projectDirs: ["/p"],
			}),
			"Failed to check updates for quarto-ext/fontawesome: Access denied to quarto-ext/fontawesome.",
		);
	});
});
