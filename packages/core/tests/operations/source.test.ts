/**
 * Tests for the Reinstall and Change Update Source targets.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { planSourceChange, reinstallTarget } from "../../src/operations/source.js";
import { parseInstallSource } from "../../src/operations/install.js";
import type { InstalledExtension } from "../../src/filesystem/discovery.js";
import type { SourceRecord } from "../../src/filesystem/sourceRecord.js";

vi.mock("../../src/github/raw.js", () => ({
	fetchRawFile: vi.fn().mockResolvedValue(null),
}));

vi.mock("../../src/github/releases.js", async () => {
	const actual = await vi.importActual<typeof import("../../src/github/releases.js")>("../../src/github/releases.js");
	return {
		...actual,
		fetchReleases: vi.fn().mockResolvedValue([]),
		fetchTags: vi.fn().mockResolvedValue([]),
		fetchLatestCommit: vi.fn().mockResolvedValue(null),
		fetchDefaultBranchHead: vi.fn(),
	};
});

import { fetchRawFile } from "../../src/github/raw.js";
import { fetchDefaultBranchHead, fetchLatestCommit, fetchReleases, fetchTags } from "../../src/github/releases.js";
import { NetworkError, NoVersionTagError, RepositoryNotFoundError } from "../../src/errors.js";

const FULL_SHA = "abcdef0123456789abcdef0123456789abcdef01";
const PATH_SHA = "1234567890abcdef1234567890abcdef12345678";

function githubSource(text: string) {
	return parseInstallSource(text);
}

function tag(name: string) {
	return {
		name,
		sha: "1".repeat(40),
		zipballUrl: `https://example.test/${name}.zip`,
		tarballUrl: `https://example.test/${name}.tgz`,
	};
}

function installed(
	source: string | undefined,
	options: {
		version?: string;
		track?: SourceRecord["track"];
		commit?: string;
		kind?: SourceRecord["kind"];
		noRecord?: boolean;
	} = {},
): InstalledExtension {
	const { version = "1.4.0", track, commit, kind = "github", noRecord = false } = options;
	return {
		id: { owner: "o", name: "ext" },
		manifest: { title: "ext", version, source, sourceType: kind === "github" ? undefined : kind },
		manifestPath: "/p/_extensions/o/ext/_extension.yml",
		directory: "/p/_extensions/o/ext",
		record:
			noRecord || !source
				? null
				: { version: 1, source, kind, files: {}, ...(track && { track }), ...(commit && { commit }) },
		recordStatus: noRecord ? "absent" : "ok",
	} as unknown as InstalledExtension;
}

describe("reinstallTarget", () => {
	it("installs the recorded tag in tag mode", () => {
		expect(reinstallTarget(installed("o/ext@v1.4.0", { track: "tag" }))).toEqual({
			source: githubSource("o/ext@v1.4.0"),
			track: "tag",
		});
	});

	it.each(["2", "20240101"])("installs the dotless tag %s as a tag", (ref) => {
		expect(reinstallTarget(installed(`o/ext@${ref}`, { track: "tag" }))).toEqual({
			source: { type: "github", owner: "o", repo: "ext", version: { type: "tag", tag: ref } },
			track: "tag",
		});
	});

	it("installs a commit ref of tag mode at that commit and keeps tag mode in the record", () => {
		expect(reinstallTarget(installed("o/ext@abc1234", { track: "tag" }))).toEqual({
			source: githubSource("o/ext@abc1234"),
			recordSource: "o/ext",
			track: "tag",
		});
	});

	it("leaves a branch ref of a record without a mode to the install, which records branch mode", () => {
		expect(reinstallTarget(installed("o/ext@dev"))).toEqual({ source: githubSource("o/ext@dev"), track: "tag" });
	});

	it("installs the latest tag in tag mode, even when the record names a commit", () => {
		expect(reinstallTarget(installed("o/ext", { track: "tag", commit: FULL_SHA }))).toEqual({
			source: githubSource("o/ext"),
			track: "tag",
		});
	});

	it("reinstalls the recorded commit of a pinned install", () => {
		expect(reinstallTarget(installed("o/ext@abc1234", { track: "commit", commit: FULL_SHA }))).toEqual({
			source: githubSource(`o/ext@${FULL_SHA}`),
			recordSource: "o/ext@abc1234",
			track: "commit",
		});
	});

	it("does not turn a pinned install with no commit and no ref into a tag install", () => {
		expect(reinstallTarget(installed("o/ext", { track: "commit" }))).toBeNull();
	});

	it("reinstalls the pinned ref of a pinned install that recorded no commit", () => {
		expect(reinstallTarget(installed("o/ext@abc1234", { track: "commit" }))).toEqual({
			source: { type: "github", owner: "o", repo: "ext", version: { type: "commit", commit: "abc1234" } },
			track: "commit",
		});
	});

	it("installs the base, which is the latest tag, when the record names no ref and no commit", () => {
		expect(reinstallTarget(installed("o/ext", { track: "tag" }))).toEqual({
			source: githubSource("o/ext"),
			track: "tag",
		});
	});

	it("installs the latest tag for a record written by Quarto 2", () => {
		expect(reinstallTarget(installed("o/ext"))).toEqual({ source: githubSource("o/ext"), track: "tag" });
		expect(reinstallTarget(installed("o/ext", { noRecord: true }))).toEqual({
			source: githubSource("o/ext"),
			track: "tag",
		});
	});

	it("reinstalls the recorded commit in branch mode", () => {
		expect(reinstallTarget(installed("o/ext", { track: "branch", commit: FULL_SHA }))).toEqual({
			source: githubSource(`o/ext@${FULL_SHA}`),
			recordSource: "o/ext",
			track: "branch",
		});
	});

	it("keeps an explicit branch in the record", () => {
		expect(reinstallTarget(installed("o/ext@dev", { track: "branch", commit: FULL_SHA }))).toEqual({
			source: githubSource(`o/ext@${FULL_SHA}`),
			recordSource: "o/ext@dev",
			track: "branch",
		});
	});

	it("installs the recorded source in branch mode when no commit was recorded", () => {
		expect(reinstallTarget(installed("o/ext@dev", { track: "branch" }))).toEqual({
			source: githubSource("o/ext@dev"),
			track: "branch",
		});
	});

	it("reads a branch ref as a branch in branch mode, even when it looks like a commit or a tag", () => {
		for (const branch of ["cafe123", "v2-dev"]) {
			const target = reinstallTarget(installed(`o/ext@${branch}`, { track: "branch" }));
			expect(target?.track).toBe("branch");
			expect(target?.source).toMatchObject({ type: "github", version: { type: "branch", branch } });
		}
	});

	it("keeps a subdirectory in the base", () => {
		expect(reinstallTarget(installed("o/ext/sub", { track: "branch", commit: FULL_SHA }))?.source).toEqual(
			githubSource(`o/ext/sub@${FULL_SHA}`),
		);
	});

	it("returns null for a source that is not on GitHub", () => {
		expect(reinstallTarget(installed("https://example.test/ext.zip", { kind: "url" }))).toBeNull();
		expect(reinstallTarget(installed(undefined))).toBeNull();
	});
});

describe("planSourceChange", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(fetchReleases).mockResolvedValue([]);
		vi.mocked(fetchTags).mockResolvedValue([]);
		vi.mocked(fetchLatestCommit).mockResolvedValue(null);
		vi.mocked(fetchDefaultBranchHead).mockResolvedValue(FULL_SHA);
		vi.mocked(fetchRawFile).mockResolvedValue(null);
	});

	it("targets the default branch head from tag mode and drops the tag", async () => {
		const change = await planSourceChange(installed("o/ext@v1.4.0", { track: "tag" }), { to: "branch" });
		expect(change).toEqual({
			source: githubSource(`o/ext@${FULL_SHA}`),
			recordSource: "o/ext",
			track: "branch",
			targetLabel: "default branch @ abcdef0",
			currentVersion: "1.4.0",
			isDowngrade: false,
		});
	});

	it("uses the head for a root source", async () => {
		const change = await planSourceChange(installed("o/ext"), { to: "branch" });
		expect(fetchLatestCommit).not.toHaveBeenCalled();
		expect(change?.source).toEqual(githubSource(`o/ext@${FULL_SHA}`));
	});

	it("uses the path commit at the head for a subdirectory", async () => {
		vi.mocked(fetchLatestCommit).mockResolvedValue(PATH_SHA);
		const change = await planSourceChange(installed("o/ext/sub"), { to: "branch" });
		expect(fetchLatestCommit).toHaveBeenCalledWith("o", "ext", expect.objectContaining({ path: "sub", ref: FULL_SHA }));
		expect(change?.source).toEqual(githubSource(`o/ext/sub@${PATH_SHA}`));
		expect(change?.targetLabel).toBe("default branch @ 1234567");
	});

	it("falls back to the head when the path lookup fails", async () => {
		vi.mocked(fetchLatestCommit).mockRejectedValue(new NetworkError("HTTP 500", { statusCode: 500 }));
		const change = await planSourceChange(installed("o/ext/sub"), { to: "branch" });
		expect(change?.source).toEqual(githubSource(`o/ext/sub@${FULL_SHA}`));
	});

	it("fails when the head lookup fails", async () => {
		vi.mocked(fetchDefaultBranchHead).mockRejectedValue(new RepositoryNotFoundError("Repository not found: o/ext"));
		await expect(planSourceChange(installed("o/ext"), { to: "branch" })).rejects.toBeInstanceOf(
			RepositoryNotFoundError,
		);
	});

	it("targets the latest tag from branch mode and drops an explicit branch", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v1.5.0"), tag("v1.2.0")]);
		const change = await planSourceChange(
			installed("o/ext@dev", { version: "1.4.0", track: "branch", commit: FULL_SHA }),
			{ to: "tag" },
		);
		expect(change).toEqual({
			source: githubSource("o/ext@v1.5.0"),
			track: "tag",
			targetLabel: "v1.5.0",
			currentVersion: "1.4.0",
			isDowngrade: false,
		});
	});

	it("flags a downgrade when the latest tag is below the installed version", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v1.2.0")]);
		const change = await planSourceChange(installed("o/ext", { version: "1.4.0", track: "branch", commit: FULL_SHA }), {
			to: "tag",
		});
		expect(change?.isDowngrade).toBe(true);
		expect(change?.source).toEqual(githubSource("o/ext@v1.2.0"));
	});

	it("ignores prereleases for a stable install", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v2.0.0-beta.1"), tag("v1.5.0")]);
		const change = await planSourceChange(installed("o/ext", { track: "branch", commit: FULL_SHA }), { to: "tag" });
		expect(change?.targetLabel).toBe("v1.5.0");
	});

	it("refuses tag mode when the repository has no version tag", async () => {
		const pending = planSourceChange(installed("o/ext", { track: "branch", commit: FULL_SHA }), { to: "tag" });
		await expect(pending).rejects.toBeInstanceOf(NoVersionTagError);
		await expect(pending).rejects.toThrow("o/ext has no version tag that this install can follow.");
		expect(fetchDefaultBranchHead).not.toHaveBeenCalled();
	});

	it("switches a pinned install to the latest tag", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v1.5.0")]);
		const change = await planSourceChange(installed("o/ext@abc1234", { track: "commit", commit: FULL_SHA }), {
			to: "tag",
		});
		expect(change).toEqual({
			source: githubSource("o/ext@v1.5.0"),
			track: "tag",
			targetLabel: "v1.5.0",
			currentVersion: "1.4.0",
			isDowngrade: false,
		});
	});

	it("switches a pinned install to the default branch head", async () => {
		const change = await planSourceChange(installed("o/ext@abc1234", { track: "commit", commit: FULL_SHA }), {
			to: "branch",
		});
		expect(change).toEqual({
			source: githubSource(`o/ext@${FULL_SHA}`),
			recordSource: "o/ext",
			track: "branch",
			targetLabel: "default branch @ abcdef0",
			currentVersion: "1.4.0",
			isDowngrade: false,
		});
	});

	it("lets a prerelease install follow a prerelease tag", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v2.0.0-beta.1"), tag("v1.5.0")]);
		const change = await planSourceChange(
			installed("o/ext", { version: "2.0.0-alpha.1", track: "branch", commit: FULL_SHA }),
			{ to: "tag" },
		);
		expect(change?.targetLabel).toBe("v2.0.0-beta.1");
	});

	it("compares a subdirectory source on its manifest at the target tag, not on the repository tag", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v1.0.0")]);
		vi.mocked(fetchRawFile).mockImplementation(async (_o, _r, ref, filePath) =>
			ref === "v1.0.0" && filePath === "sub/_extension.yml" ? "title: ext\nversion: 2.0.0\n" : null,
		);
		const change = await planSourceChange(
			installed("o/ext/sub", { version: "1.4.0", track: "branch", commit: FULL_SHA }),
			{ to: "tag" },
		);
		expect(change?.isDowngrade).toBe(false);
	});

	it("flags a subdirectory downgrade when its manifest at the tag is lower", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v3.0.0")]);
		vi.mocked(fetchRawFile).mockImplementation(async (_o, _r, ref, filePath) =>
			ref === "v3.0.0" && filePath === "sub/_extension.yml" ? "title: ext\nversion: 1.0.0\n" : null,
		);
		const change = await planSourceChange(
			installed("o/ext/sub", { version: "1.4.0", track: "branch", commit: FULL_SHA }),
			{ to: "tag" },
		);
		expect(change?.isDowngrade).toBe(true);
	});

	it("does not flag a downgrade when the subdirectory manifest cannot be read", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v0.1.0")]);
		const change = await planSourceChange(
			installed("o/ext/sub", { version: "1.4.0", track: "branch", commit: FULL_SHA }),
			{ to: "tag" },
		);
		expect(change?.isDowngrade).toBe(false);
	});

	it("flags a downgrade to the tag equal to the first parts of an extended installed version", async () => {
		vi.mocked(fetchTags).mockResolvedValue([tag("v1.0.0")]);
		const change = await planSourceChange(
			installed("o/ext", { version: "1.0.0.9000", track: "branch", commit: FULL_SHA }),
			{ to: "tag" },
		);
		expect(change?.isDowngrade).toBe(true);
	});

	it("lower-cases the head commit in the source", async () => {
		vi.mocked(fetchDefaultBranchHead).mockResolvedValue(FULL_SHA.toUpperCase());
		const change = await planSourceChange(installed("o/ext"), { to: "branch" });
		expect(change?.source).toEqual(githubSource(`o/ext@${FULL_SHA}`));
		expect(change?.targetLabel).toBe("default branch @ abcdef0");
	});

	it("returns null for a source that is not on GitHub", async () => {
		expect(
			await planSourceChange(installed("https://example.test/ext.zip", { kind: "url" }), { to: "branch" }),
		).toBeNull();
		expect(fetchDefaultBranchHead).not.toHaveBeenCalled();
	});
});
