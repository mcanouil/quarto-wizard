/**
 * Exit codes of the command-line tool.
 * Scripts and agents depend on these values, so a change is a breaking change.
 */
export const ExitCode = {
	Success: 0,
	Error: 1,
	Usage: 2,
	InputNeeded: 3,
	PartialFailure: 4,
	UpdatesAvailable: 10,
	Interrupted: 130,
	Terminated: 143,
} as const;
