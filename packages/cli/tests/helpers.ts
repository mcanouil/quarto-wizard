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
