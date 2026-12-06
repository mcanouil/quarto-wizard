import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../src/main";
import { fakeIO } from "../helpers";

let root: string;
let project: string;
let server: http.Server;
let serving: { status: number; body: unknown };
let registryUrl: string;
let registryRequests: number;

function entry(key: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	const [owner, repo] = key.split("/");
	return {
		owner,
		title: repo,
		nameWithOwner: key,
		description: `The ${repo} extension`,
		latestRelease: "v1.2.0",
		stargazerCount: 7,
		url: `https://github.com/${key}`,
		...extra,
	};
}

function writeExtension(base: string, id: string, version: string, extra = ""): void {
	const dir = path.join(base, "_extensions", ...id.split("/"));
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "_extension.yml"), `title: ${id}\nauthor: A\nversion: ${version}\n${extra}`);
}

beforeEach(async () => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "qw-read-"));
	project = path.join(root, "project");
	fs.mkdirSync(path.join(project, "posts", "2026"), { recursive: true });
	fs.writeFileSync(path.join(project, "_quarto.yml"), "project:\n  type: website\n");
	for (const name of ["HOME", "USERPROFILE", "XDG_CACHE_HOME", "LOCALAPPDATA"]) {
		vi.stubEnv(name, path.join(root, "home"));
	}
	serving = {
		status: 200,
		body: { "acme/demo": entry("acme/demo"), "acme/old": entry("acme/old", { latestRelease: "none" }) },
	};
	registryRequests = 0;
	server = http.createServer((_request, response) => {
		registryRequests += 1;
		response.writeHead(serving.status, { "content-type": "application/json" });
		response.end(JSON.stringify(serving.body));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	registryUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/extensions.json`;
});

afterEach(async () => {
	vi.unstubAllEnvs();
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	fs.rmSync(root, { recursive: true, force: true });
});

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	return {
		XDG_CONFIG_HOME: path.join(root, "xdg"),
		QUARTO_WIZARD_REGISTRY_URL: registryUrl,
		...extra,
	};
}

describe("list", () => {
	it("finds the project from a subdirectory", async () => {
		writeExtension(project, "acme/demo", "1.0.0");
		const fake = fakeIO({ env: env(), cwd: path.join(project, "posts", "2026") });
		expect(await run(["list"], fake.io)).toBe(0);
		expect(fake.stdout()).toContain("acme/demo 1.0.0");
		expect(fake.stdout()).toContain("1 extension in");
	});

	it("-C uses another start directory", async () => {
		writeExtension(project, "acme/demo", "1.0.0");
		const fake = fakeIO({ env: env(), cwd: root });
		expect(await run(["-C", path.join(project, "posts"), "list"], fake.io)).toBe(0);
		expect(fake.stdout()).toContain("acme/demo");
	});

	it("--json matches the shape", async () => {
		writeExtension(project, "acme/demo", "1.0.0", "source: acme/demo@v1.0.0\n");
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["list", "--json"], fake.io)).toBe(0);
		const result = JSON.parse(fake.stdout());
		expect(result.schemaVersion).toBe(1);
		expect(result.warnings).toEqual([]);
		expect(result.extensions).toHaveLength(1);
		expect(Object.keys(result.extensions[0]).sort()).toEqual(
			["embeddedIn", "id", "path", "source", "sourceType", "title", "version"].sort(),
		);
		expect(result.extensions[0]).toMatchObject({ id: "acme/demo", version: "1.0.0", embeddedIn: null });
		expect(result.project).toBe(project);
	});

	it("shows an embedded extension under its parent", async () => {
		writeExtension(project, "acme/parent", "2.0.0");
		writeExtension(path.join(project, "_extensions", "acme", "parent"), "acme/child", "0.3.0");
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["list", "--json"], fake.io)).toBe(0);
		const items = JSON.parse(fake.stdout()).extensions;
		expect(items.map((item: { id: string }) => item.id)).toEqual(["acme/parent", "acme/child"]);
		expect(items[1].embeddedIn).toBe("acme/parent");
		const text = fakeIO({ env: env(), cwd: project });
		await run(["list"], text.io);
		expect(text.stdout()).toContain("  acme/child 0.3.0 [read-only]");
	});

	it("says so when nothing is installed", async () => {
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["list"], fake.io)).toBe(0);
		expect(fake.stdout()).toContain("No extensions installed");
	});
});

describe("search", () => {
	it("prints one line per result", async () => {
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["search", "demo"], fake.io)).toBe(0);
		expect(fake.stdout()).toContain("acme/demo 1.2.0 (7 stars): The demo extension");
		expect(fake.stdout()).toContain("1 result");
	});

	it("--json matches the shape", async () => {
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["search", "demo", "--json"], fake.io)).toBe(0);
		const result = JSON.parse(fake.stdout());
		expect(result.query).toBe("demo");
		expect(Object.keys(result.results[0]).sort()).toEqual(
			["description", "id", "latestVersion", "stars", "title"].sort(),
		);
	});

	it("returns every match, not only the first 20", async () => {
		serving.body = Object.fromEntries(
			Array.from({ length: 25 }, (_, index) => [`acme/tool${index}`, entry(`acme/tool${index}`)]),
		);
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["search", "tool", "--json"], fake.io)).toBe(0);
		expect(JSON.parse(fake.stdout()).results).toHaveLength(25);
	});

	it("shows an untagged entry without a version", async () => {
		const text = fakeIO({ env: env(), cwd: project });
		await run(["search", "old"], text.io);
		expect(text.stdout()).toContain("acme/old untagged");
		const json = fakeIO({ env: env(), cwd: project });
		await run(["search", "old", "--json"], json.io);
		expect(JSON.parse(json.stdout()).results[0].latestVersion).toBeNull();
	});
});

describe("info", () => {
	it("shows registry and installed data side by side", async () => {
		writeExtension(project, "acme/demo", "1.0.0");
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["info", "acme/demo", "--json"], fake.io)).toBe(0);
		const result = JSON.parse(fake.stdout());
		expect(result.registry.latestVersion).toBe("1.2.0");
		expect(result.installed.version).toBe("1.0.0");
		const text = fakeIO({ env: env(), cwd: project });
		await run(["info", "demo"], text.io);
		expect(text.stdout()).toContain("registry: acme/demo");
		expect(text.stdout()).toContain("installed: acme/demo");
	});

	it("answers for an extension that is not in the registry", async () => {
		writeExtension(project, "local/mine", "0.1.0");
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["info", "local/mine", "--json"], fake.io)).toBe(0);
		const result = JSON.parse(fake.stdout());
		expect(result.registry).toBeNull();
		expect(result.installed.id).toBe("local/mine");
	});

	it("an invalid id is a bad argument: exit 2 before the registry is fetched", async () => {
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["info", "a/b/c", "--json"], fake.io)).toBe(2);
		expect(JSON.parse(fake.stderr()).error.code).toBe("USAGE");
		expect(registryRequests).toBe(0);
	});

	it("exits 1 for an extension found nowhere", async () => {
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["info", "nobody/nothing"], fake.io)).toBe(1);
		expect(fake.stdout()).toBe("");
		expect(fake.stderr()).toContain("nobody/nothing");
	});

	it("exits 1 on an ambiguous bare name and lists the matches", async () => {
		serving.body = { "acme/demo": entry("acme/demo"), "other/demo": entry("other/demo") };
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["info", "demo"], fake.io)).toBe(1);
		expect(fake.stdout()).toBe("");
		expect(fake.stderr()).toContain("acme/demo, other/demo");
	});
});

describe("registry failures", () => {
	it("an expired cache answers with one warning", async () => {
		const first = fakeIO({ env: env({ QUARTO_WIZARD_CACHE_TTL_MINUTES: "0" }), cwd: project });
		expect(await run(["search", "demo"], first.io)).toBe(0);
		serving = { status: 404, body: { message: "down" } };
		const fake = fakeIO({ env: env({ QUARTO_WIZARD_CACHE_TTL_MINUTES: "0" }), cwd: project });
		expect(await run(["search", "demo"], fake.io)).toBe(0);
		expect(fake.stdout()).toContain("acme/demo");
		const warnings = fake.stderr().match(/Warning:/g) ?? [];
		expect(warnings).toHaveLength(1);
		expect(fake.stderr()).toContain("Using the cache from");
	});

	it("under --json the warning goes into the result", async () => {
		const first = fakeIO({ env: env({ QUARTO_WIZARD_CACHE_TTL_MINUTES: "0" }), cwd: project });
		await run(["search", "demo"], first.io);
		serving = { status: 404, body: {} };
		const fake = fakeIO({ env: env({ QUARTO_WIZARD_CACHE_TTL_MINUTES: "0" }), cwd: project });
		expect(await run(["search", "demo", "--json"], fake.io)).toBe(0);
		expect(JSON.parse(fake.stdout()).warnings).toHaveLength(1);
		expect(fake.stderr()).toBe("");
	});

	it("exits 1 with no cache", async () => {
		serving = { status: 404, body: {} };
		const fake = fakeIO({ env: env(), cwd: project });
		expect(await run(["search", "demo"], fake.io)).toBe(1);
		expect(fake.stdout()).toBe("");
		expect(fake.stderr()).toContain("Error:");
	});
});
