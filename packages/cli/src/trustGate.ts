import type { InstallSource } from "@quarto-wizard/core";
import { addTrustedAuthor } from "./config/trust";
import type { Decider } from "./decisions";
import { CliError } from "./errors";
import { ExitCode } from "./exitCodes";

export interface TrustContext {
	decider: Decider;
	trustFlag: boolean;
	trusted: string[];
	configDir: string;
}

const GITHUB_HOSTS = new Set(["github.com", "raw.githubusercontent.com"]);

interface Author {
	name: string;
	/** False when the author is a host, because remembering it would trust every URL on that host. */
	canRemember: boolean;
}

function authorOf(source: InstallSource): Author | null {
	if (source.type === "local") {
		return null;
	}
	if (source.type === "github") {
		return { name: source.owner, canRemember: true };
	}
	const url = new URL(source.url);
	const host = url.hostname.toLowerCase();
	const owner = url.pathname.split("/").find((segment) => segment !== "");
	if (GITHUB_HOSTS.has(host) && owner) {
		return { name: owner, canRemember: true };
	}
	return { name: host, canRemember: false };
}

/**
 * Makes sure that the user trusts the author of a source, and asks when the author is not trusted yet.
 * A local source needs no trust.
 * A non-interactive decider throws `InputNeededError` that names `--trust`.
 *
 * @throws CliError with exit code 1 when the user answers no.
 */
export async function ensureTrusted(source: InstallSource, ctx: TrustContext): Promise<void> {
	const author = authorOf(source);
	if (author === null || ctx.trustFlag) {
		return;
	}
	const wanted = author.name.toLowerCase();
	if (ctx.trusted.some((trusted) => trusted.toLowerCase() === wanted)) {
		return;
	}
	const answer = await ctx.decider.trust(author.name, { always: author.canRemember });
	if (answer === "no") {
		throw new CliError("Installation cancelled.", ExitCode.Error, undefined, "CANCELLED");
	}
	if (answer === "always" && author.canRemember) {
		addTrustedAuthor(ctx.configDir, author.name);
	}
	ctx.trusted.push(author.name);
}
