import * as assert from "assert";
import { isAbsolutePathForAnyPlatform, isValidGitHubReference, resolveSourcePath } from "../../utils/sourcePrompts";

suite("Source Prompts Test Suite", () => {
	suite("isValidGitHubReference", () => {
		const validCases = [
			"owner/repo",
			"quarto-ext/lightbox",
			"my.org/my.repo",
			"owner/repo@v1.0.0",
			"owner/repo@latest",
			"a/b",
			"owner-name/repo_name@1.2.3",
			"owner/repo/sub/dir",
			"owner/repo/sub/dir@v1",
			"owner/repo@feature/branch",
			"owner/repo/sub@feature/branch",
			"owner/repo/.github/ext",
			"owner/repo/a..b",
		];

		for (const value of validCases) {
			test(`accepts valid reference: ${value}`, () => {
				assert.strictEqual(isValidGitHubReference(value), true);
			});
		}

		const invalidCases = [
			{ value: "", description: "empty string" },
			{ value: "owner", description: "no slash" },
			{ value: "///", description: "only slashes" },
			{ value: "owner/repo/", description: "trailing slash" },
			{ value: "owner/repo//sub", description: "empty segment" },
			{ value: "owner/repo/sub dir", description: "space in subdirectory" },
			{ value: "owner/repo@v1/", description: "trailing slash in ref" },
			{ value: "/repo", description: "missing owner" },
			{ value: "owner/", description: "missing repo" },
			{ value: "owner/repo@", description: "trailing @" },
			{ value: "owner/repo with spaces", description: "spaces in repo" },
			{ value: "owner name/repo", description: "spaces in owner" },
			{ value: "owner/repo/..", description: "parent segment in subdirectory" },
			{ value: "owner/repo/a/../b", description: "inner parent segment in subdirectory" },
			{ value: "owner/repo/.", description: "current segment in subdirectory" },
			{ value: "owner/repo/a/./b@v1", description: "inner current segment in subdirectory with a ref" },
			{ value: "./x", description: "current directory as owner" },
			{ value: "../x", description: "parent directory as owner" },
			{ value: "../../Downloads/evil.zip", description: "relative path to an archive" },
			{ value: "owner/..", description: "parent directory as repository" },
			{ value: "owner/.", description: "current directory as repository" },
			{ value: "a/b@../x", description: "parent segment in ref" },
			{ value: "a/b@v1..2", description: "double dot in ref" },
		];

		for (const { value, description } of invalidCases) {
			test(`rejects invalid reference (${description}): "${value}"`, () => {
				assert.strictEqual(isValidGitHubReference(value), false);
			});
		}
	});

	suite("isAbsolutePathForAnyPlatform", () => {
		const absoluteCases = [
			{ path: "/usr/local/ext", description: "Unix absolute" },
			{ path: "C:\\Users\\ext", description: "Windows backslash" },
			{ path: "C:/Users/ext", description: "Windows forward slash" },
			{ path: "d:\\projects", description: "lowercase drive letter" },
			{ path: "\\\\server\\share", description: "UNC path" },
		];
		for (const { path, description } of absoluteCases) {
			test(`returns true for ${description}: "${path}"`, () => {
				assert.strictEqual(isAbsolutePathForAnyPlatform(path), true);
			});
		}

		const relativeCases = [
			{ path: "relative/path", description: "relative path" },
			{ path: "./local", description: "dot-relative" },
			{ path: "C:", description: "bare drive letter without separator" },
			{ path: "", description: "empty string" },
		];
		for (const { path, description } of relativeCases) {
			test(`returns false for ${description}: "${path}"`, () => {
				assert.strictEqual(isAbsolutePathForAnyPlatform(path), false);
			});
		}
	});

	suite("resolveSourcePath", () => {
		const workspaceFolder = "/workspace/project";

		test("does not rewrite Windows absolute drive path", () => {
			const source = "C:\\Users\\name\\extension";
			const result = resolveSourcePath(source, workspaceFolder);
			assert.strictEqual(result.resolved, source);
			assert.strictEqual(result.display, undefined);
		});

		test("does not rewrite UNC path", () => {
			const source = "\\\\server\\share\\extension";
			const result = resolveSourcePath(source, workspaceFolder);
			assert.strictEqual(result.resolved, source);
			assert.strictEqual(result.display, undefined);
		});
	});
});
