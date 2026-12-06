import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const launcherPath = fileURLToPath(new URL("../bin/qw.cjs", import.meta.url));

interface FakeProcess {
	versions: { node: string };
	exitCode: number | undefined;
	stderr: { text: string; write(chunk: string): boolean };
}

function runLauncher(nodeVersion: string, main: () => Promise<number>): FakeProcess {
	const source = readFileSync(launcherPath, "utf8").replace(/^#!.*\n/, "");
	const fakeProcess: FakeProcess = {
		versions: { node: nodeVersion },
		exitCode: undefined,
		stderr: {
			text: "",
			write(chunk: string) {
				this.text += chunk;
				return true;
			},
		},
	};
	const loaded: string[] = [];
	const fakeRequire = (id: string) => {
		loaded.push(id);
		return { main };
	};
	runInNewContext(source, { process: fakeProcess, require: fakeRequire });
	return Object.assign(fakeProcess, { loaded });
}

describe("launcher", () => {
	it("the launcher prints the version message and sets exitCode 1 below Node 24", () => {
		const proc = runLauncher("22.12.0", async () => {
			throw new Error("the bundle must not load");
		});
		expect(proc.stderr.text).toBe("quarto-wizard needs Node 24.14 or newer; this is Node 22.12.0.\n");
		expect(proc.exitCode).toBe(1);
		expect((proc as unknown as { loaded: string[] }).loaded).toEqual([]);
	});

	it("the launcher refuses Node 24.13", () => {
		const proc = runLauncher("24.13.0", async () => {
			throw new Error("the bundle must not load");
		});
		expect(proc.stderr.text).toBe("quarto-wizard needs Node 24.14 or newer; this is Node 24.13.0.\n");
		expect(proc.exitCode).toBe(1);
		expect((proc as unknown as { loaded: string[] }).loaded).toEqual([]);
	});

	it("loads the bundle and sets the exit code that main returns", async () => {
		const proc = runLauncher("24.14.0", async () => 10);
		await new Promise((resolve) => setImmediate(resolve));
		expect((proc as unknown as { loaded: string[] }).loaded).toEqual(["../dist/main.cjs"]);
		expect(proc.exitCode).toBe(10);
	});

	it("reports a failure to start and sets exitCode 1", async () => {
		const proc = runLauncher("26.1.0", async () => {
			throw new Error("broken bundle");
		});
		await new Promise((resolve) => setImmediate(resolve));
		expect(proc.stderr.text).toContain("broken bundle");
		expect(proc.exitCode).toBe(1);
	});
});
