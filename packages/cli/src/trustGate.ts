import type { InstallSource } from "@quarto-wizard/core";
import { addTrustedAuthor } from "./config/trust";
import type { Decider } from "./decisions";
import { cancelled } from "./errors";

export interface TrustContext {
	decider: Decider;
	trustFlag: boolean;
	trusted: string[];
	configDir: string;
}

const GITHUB_HOSTS = new Set(["github.com", "raw.githubusercontent.com"]);

interface Author {
	name: string;
	/** What the trusted list holds. A host has a `host:` prefix, so it never matches a GitHub owner of the same name. */
	key: string;
	/** False when the author is a host, because remembering it would trust every URL on that host. */
	canRemember: boolean;
}

function authorOf(source: InstallSource): Author | null {
	if (source.type === "local") {
		return null;
	}
	if (source.type === "github") {
		return { name: source.owner, key: source.owner, canRemember: true };
	}
	const url = new URL(source.url);
	const host = url.hostname.toLowerCase();
	const owner = url.pathname.split("/").find((segment) => segment !== "");
	if (GITHUB_HOSTS.has(host) && owner) {
		return { name: owner, key: owner, canRemember: true };
	}
	return { name: host, key: `host:${host}`, canRemember: false };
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
	const wanted = author.key.toLowerCase();
	if (ctx.trusted.some((trusted) => trusted.toLowerCase() === wanted)) {
		return;
	}
	const answer = await ctx.decider.trust(author.name, { always: author.canRemember });
	if (answer === "no") {
		throw cancelled("Installation cancelled.");
	}
	if (answer === "always" && author.canRemember) {
		addTrustedAuthor(ctx.configDir, author.name);
	}
	ctx.trusted.push(author.key);
}
