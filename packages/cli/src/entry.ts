import { isatty } from "node:tty";
import { guardStream, type CliIO } from "./io";
import { createInterrupt } from "./interrupt";
import { run } from "./main";

/**
 * Entry point of the bundle, called by `bin/qw.cjs`.
 */
export async function main(): Promise<number> {
	guardStream(process.stdout);
	guardStream(process.stderr);
	const io: CliIO = {
		stdout: process.stdout,
		stderr: process.stderr,
		get stdin() {
			return process.stdin;
		},
		env: process.env,
		cwd: process.cwd(),
		stdinIsTTY: isatty(0),
		stdoutIsTTY: isatty(1),
		stderrIsTTY: isatty(2),
		interrupt: createInterrupt(),
	};
	return run(process.argv.slice(2), io);
}
