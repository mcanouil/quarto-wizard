import * as fs from "node:fs";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import type { CliIO } from "../src/io";
import type { Interrupt } from "../src/interrupt";

export interface FakeIO {
	io: CliIO;
	stdout: () => string;
	stderr: () => string;
}

function collect(stream: PassThrough): () => string {
	const chunks: Buffer[] = [];
	stream.on("data", (chunk: Buffer) => chunks.push(chunk));
	return () => Buffer.concat(chunks).toString("utf8");
}

export function fakeInterrupt(): Interrupt {
	const controller = new AbortController();
	return {
		signal: controller.signal,
		arm: () => undefined,
		exitCode: () => null,
	};
}

export function fakeIO(overrides: Partial<CliIO> = {}): FakeIO {
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const io: CliIO = {
		stdout,
		stderr,
		stdin: new PassThrough(),
		env: {},
		cwd: process.cwd(),
		stdinIsTTY: false,
		stdoutIsTTY: false,
		stderrIsTTY: false,
		interrupt: fakeInterrupt(),
		...overrides,
	};
	return { io, stdout: collect(stdout), stderr: collect(stderr) };
}

/**
 * Build an installed `acme/parent` with a source in `projectDir/_extensions`.
 * It ships its own `_quarto.yml`, so the CLI finds it as the project.
 *
 * @returns The folder of the parent
 */
export function installedParent(projectDir: string): string {
	const parentDir = path.join(projectDir, "_extensions", "acme", "parent");
	fs.mkdirSync(parentDir, { recursive: true });
	fs.writeFileSync(
		path.join(parentDir, "_extension.yml"),
		"title: Parent\nversion: 1.0.0\nsource: acme/parent@v1.0.0\n",
	);
	fs.writeFileSync(path.join(parentDir, "_quarto.yml"), "project:\n  type: default\n");
	return parentDir;
}
