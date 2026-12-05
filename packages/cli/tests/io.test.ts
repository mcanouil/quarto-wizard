import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { guardStream, isInteractive } from "../src/io";
import { Output, resolveColour } from "../src/output";
import { CliError } from "../src/errors";
import { fakeIO } from "./helpers";

const ttys = { stdinIsTTY: true, stdoutIsTTY: true, stderrIsTTY: true };
const flags = { prompt: true, json: false };

describe("isInteractive", () => {
	it("is true with TTYs and no CI", () => {
		expect(isInteractive(fakeIO(ttys).io, flags)).toBe(true);
	});

	it("is false when CI is set even with TTYs", () => {
		expect(isInteractive(fakeIO({ ...ttys, env: { CI: "true" } }).io, flags)).toBe(false);
		expect(isInteractive(fakeIO({ ...ttys, env: { CI: "1" } }).io, flags)).toBe(false);
	});

	it("is true when CI is 0 or false", () => {
		for (const CI of ["", "0", "false", "FALSE"]) {
			expect(isInteractive(fakeIO({ ...ttys, env: { CI } }).io, flags)).toBe(true);
		}
	});

	it("is false when QUARTO_WIZARD_NO_PROMPT is set", () => {
		expect(isInteractive(fakeIO({ ...ttys, env: { QUARTO_WIZARD_NO_PROMPT: "1" } }).io, flags)).toBe(false);
		expect(isInteractive(fakeIO({ ...ttys, env: { QUARTO_WIZARD_NO_PROMPT: "false" } }).io, flags)).toBe(true);
	});

	it("is false with --json", () => {
		expect(isInteractive(fakeIO(ttys).io, { prompt: true, json: true })).toBe(false);
	});

	it("is false with --no-prompt", () => {
		expect(isInteractive(fakeIO(ttys).io, { prompt: false, json: false })).toBe(false);
	});

	it("is false when stdin or stderr is not a TTY", () => {
		expect(isInteractive(fakeIO({ ...ttys, stdinIsTTY: false }).io, flags)).toBe(false);
		expect(isInteractive(fakeIO({ ...ttys, stderrIsTTY: false }).io, flags)).toBe(false);
	});
});

class BrokenPipe extends Writable {
	writes = 0;
	override _write(_chunk: unknown, _encoding: string, callback: (error?: Error | null) => void): void {
		this.writes++;
		const error = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
		callback(error);
	}
}

describe("guardStream", () => {
	for (const name of ["stdout", "stderr"] as const) {
		it(`stops writing after EPIPE on ${name} without exiting`, async () => {
			const stream = new BrokenPipe();
			const fake = fakeIO({ [name]: stream });
			const output = new Output(fake.io, { json: false, quiet: false, colour: { stdout: false, stderr: false } });
			const guard = guardStream(stream);
			expect(guard.closed()).toBe(false);
			if (name === "stdout") {
				output.result({}, () => "first");
			} else {
				output.warn("first");
			}
			await new Promise((resolve) => setImmediate(resolve));
			expect(guard.closed()).toBe(true);
			if (name === "stdout") {
				output.result({}, () => "second");
			} else {
				output.warn("second");
			}
			expect(stream.writes).toBe(1);
		});
	}

	it("returns the same guard for the same stream", () => {
		const stream = new BrokenPipe();
		expect(guardStream(stream)).toBe(guardStream(stream));
	});
});

describe("Output", () => {
	it("JSON errors go to stderr with schemaVersion 1 and stdout stays empty", () => {
		const fake = fakeIO();
		const output = new Output(fake.io, { json: true, quiet: false, colour: { stdout: false, stderr: false } });
		output.warn("cache is stale");
		output.error(new CliError("Not found.", 1, "Check the name.", "NOT_FOUND"));
		expect(fake.stdout()).toBe("");
		const lines = fake.stderr().trim().split("\n");
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0])).toEqual({
			schemaVersion: 1,
			error: { code: "NOT_FOUND", message: "Not found.", suggestion: "Check the name." },
			warnings: ["cache is stale"],
		});
	});

	it("warnings under --json are in the result and stderr stays empty on success", () => {
		const fake = fakeIO();
		const output = new Output(fake.io, { json: true, quiet: false, colour: { stdout: false, stderr: false } });
		output.progress("Downloading");
		output.warn("cache is stale");
		output.result({ extensions: [] }, () => "unused");
		expect(fake.stderr()).toBe("");
		expect(JSON.parse(fake.stdout())).toEqual({ schemaVersion: 1, extensions: [], warnings: ["cache is stale"] });
	});

	it("prints text results to stdout and warnings and progress to stderr", () => {
		const fake = fakeIO();
		const output = new Output(fake.io, { json: false, quiet: false, colour: { stdout: false, stderr: false } });
		output.progress("Downloading");
		output.warn("cache is stale");
		output.result({ ignored: true }, () => "done");
		expect(fake.stdout()).toBe("done\n");
		expect(fake.stderr()).toContain("Downloading");
		expect(fake.stderr()).toContain("cache is stale");
	});

	it("--quiet silences progress but not warnings", () => {
		const fake = fakeIO();
		const output = new Output(fake.io, { json: false, quiet: true, colour: { stdout: false, stderr: false } });
		output.progress("Downloading");
		output.warn("cache is stale");
		expect(fake.stderr()).not.toContain("Downloading");
		expect(fake.stderr()).toContain("cache is stale");
	});

	it("colours stderr only when its stream allows it", () => {
		const fake = fakeIO();
		const output = new Output(fake.io, { json: false, quiet: false, colour: { stdout: false, stderr: true } });
		output.warn("cache is stale");
		expect(fake.stderr()).toContain("\u001b[");
		const plain = fakeIO();
		new Output(plain.io, { json: false, quiet: false, colour: { stdout: false, stderr: false } }).warn("x");
		expect(plain.stderr()).not.toContain("\u001b[");
	});
});

describe("resolveColour", () => {
	it("follows the TTY flag of each stream by default", () => {
		expect(resolveColour(fakeIO({ stdoutIsTTY: true, stderrIsTTY: false }).io, true)).toEqual({
			stdout: true,
			stderr: false,
		});
	});

	it("colour is off with NO_COLOR and on with FORCE_COLOR per stream", () => {
		expect(resolveColour(fakeIO({ ...ttys, env: { NO_COLOR: "1" } }).io, true)).toEqual({
			stdout: false,
			stderr: false,
		});
		expect(resolveColour(fakeIO({ env: { FORCE_COLOR: "1" } }).io, true)).toEqual({ stdout: true, stderr: true });
		expect(resolveColour(fakeIO({ ...ttys, env: { FORCE_COLOR: "0" } }).io, true)).toEqual({
			stdout: false,
			stderr: false,
		});
	});

	it("is off with --no-color, even with FORCE_COLOR", () => {
		expect(resolveColour(fakeIO({ ...ttys, env: { FORCE_COLOR: "1" } }).io, false)).toEqual({
			stdout: false,
			stderr: false,
		});
	});
});
