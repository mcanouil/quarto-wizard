/**
 * Tests for install source resolution through the registry.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as path from "node:path";
import * as os from "node:os";
import { resolveInstallSource } from "../../src/operations/resolveSource.js";
import { fetchRegistry } from "../../src/registry/fetcher.js";
import type { Registry, RegistryEntry } from "../../src/types/registry.js";

vi.mock("../../src/registry/fetcher.js", () => ({
	fetchRegistry: vi.fn(),
}));

function entry(id: string, name: string): RegistryEntry {
	const [owner] = id.split("/");
	return { id, owner, name, fullName: id } as RegistryEntry;
}

function registryOf(...entries: RegistryEntry[]): Registry {
	return Object.fromEntries(entries.map((e) => [e.id, e]));
}

describe("resolveInstallSource", () => {
	beforeEach(() => {
		vi.mocked(fetchRegistry).mockReset();
	});

	it("resolves a unique bare name to its GitHub source", async () => {
		vi.mocked(fetchRegistry).mockResolvedValue(
			registryOf(entry("quarto-ext/lightbox", "Lightbox"), entry("quarto-ext/fontawesome", "Font Awesome")),
		);

		await expect(resolveInstallSource("lightbox@v1.0.0")).resolves.toEqual({
			type: "github",
			owner: "quarto-ext",
			repo: "lightbox",
			version: { type: "tag", tag: "v1.0.0" },
		});
	});

	it("resolves a bare name with a branch that holds a slash", async () => {
		vi.mocked(fetchRegistry).mockResolvedValue(registryOf(entry("quarto-ext/lightbox", "Lightbox")));

		await expect(resolveInstallSource(" lightbox@feature/x ")).resolves.toEqual({
			type: "github",
			owner: "quarto-ext",
			repo: "lightbox",
			version: { type: "branch", branch: "feature/x" },
		});
	});

	it("matches the repository segment case-insensitively", async () => {
		vi.mocked(fetchRegistry).mockResolvedValue(registryOf(entry("quarto-ext/Lightbox", "Lightbox")));

		await expect(resolveInstallSource("lightbox")).resolves.toMatchObject({ owner: "quarto-ext", repo: "Lightbox" });
	});

	it("matches the repository segment, not the display title", async () => {
		vi.mocked(fetchRegistry).mockResolvedValue(registryOf(entry("acme/quarto-gallery", "lightbox")));

		await expect(resolveInstallSource("lightbox")).rejects.toThrow('No extension named "lightbox" in the registry');
	});

	it("fails on an ambiguous name and lists the matches", async () => {
		vi.mocked(fetchRegistry).mockResolvedValue(
			registryOf(entry("quarto-ext/lightbox", "Lightbox"), entry("acme/lightbox", "Lightbox")),
		);

		const attempt = resolveInstallSource("lightbox");
		await expect(attempt).rejects.toMatchObject({ code: "AMBIGUOUS_NAME" });
		await expect(attempt).rejects.toThrow(/acme\/lightbox.*quarto-ext\/lightbox/);
	});

	it("fails when the name is not in the registry", async () => {
		vi.mocked(fetchRegistry).mockResolvedValue(registryOf(entry("quarto-ext/lightbox", "Lightbox")));

		await expect(resolveInstallSource("missing")).rejects.toThrow('No extension named "missing" in the registry');
	});

	it("passes the registry options through", async () => {
		vi.mocked(fetchRegistry).mockResolvedValue(registryOf(entry("quarto-ext/lightbox", "Lightbox")));

		await resolveInstallSource("lightbox", { registryUrl: "https://example.com/registry.json" });

		expect(fetchRegistry).toHaveBeenCalledWith({ registryUrl: "https://example.com/registry.json" });
	});

	it("fails with Path not found for a missing local path", async () => {
		const missing = path.join(os.tmpdir(), "qw-missing-source-path");

		await expect(resolveInstallSource(missing)).rejects.toThrow(`Path not found: ${missing}`);
		expect(fetchRegistry).not.toHaveBeenCalled();
	});

	it("returns an existing local path as given", async () => {
		await expect(resolveInstallSource(os.tmpdir())).resolves.toEqual({ type: "local", path: os.tmpdir() });
	});

	it("expands ~/ in the returned local path", async () => {
		await expect(resolveInstallSource("~/")).resolves.toEqual({ type: "local", path: os.homedir() });
	});

	it("passes owner/repo through without a registry call", async () => {
		await expect(resolveInstallSource("quarto-ext/lightbox@v1.0.0")).resolves.toEqual({
			type: "github",
			owner: "quarto-ext",
			repo: "lightbox",
			version: { type: "tag", tag: "v1.0.0" },
		});
		expect(fetchRegistry).not.toHaveBeenCalled();
	});
});
