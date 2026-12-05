import * as assert from "assert";
import { uncheckedText } from "../../utils/updateFailures";

suite("Update Failures Test Suite", () => {
	test("names nothing when the check reached everything", () => {
		assert.strictEqual(uncheckedText({ repositoryFailures: [], extensionFailures: [] }), "");
	});

	test("names repositories and extensions together", () => {
		const text = uncheckedText({
			repositoryFailures: [{ repository: "acme/one", message: "not found" }],
			extensionFailures: [
				{ extension: "acme/two", projectDir: "/p", message: "unreadable" },
				{ extension: "demo", projectDir: "/p", message: "ambiguous" },
			],
		});
		assert.strictEqual(text, "1 repository and 2 extensions");
	});
});
