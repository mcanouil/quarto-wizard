import { beforeEach, describe, expect, it, vi } from "vitest";
import { CancellationError, NetworkError, RateLimitError, SamlSsoError } from "../src/errors.js";
import { fetchJson, fetchJsonPages, fetchRedirectLocation, fetchText } from "../src/registry/http.js";

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

/** A response whose body fails like the global fetch does when the socket closes mid-body. */
function cutResponse(): Response {
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			controller.error(
				new TypeError("terminated", {
					cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
				}),
			);
		},
	});
	return new Response(body, { status: 200 });
}

/** A rejection shaped like the one the global fetch gives for a DNS fault. */
function connectionFault(): TypeError {
	return new TypeError("fetch failed", {
		cause: Object.assign(new Error("getaddrinfo ENOTFOUND example.com"), { code: "ENOTFOUND" }),
	});
}

describe("registry http retry behavior", () => {
	beforeEach(() => {
		vi.resetAllMocks();
	});

	it("sends requests through the global fetch even when HTTPS_PROXY is set", async () => {
		vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
		try {
			fetchMock.mockResolvedValueOnce(
				new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			);

			await expect(fetchJson("https://example.com/registry.json", { retries: 0 })).resolves.toEqual({ ok: true });
			expect(fetchMock).toHaveBeenCalledTimes(1);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("retries a transient network error and succeeds", async () => {
		fetchMock.mockRejectedValueOnce(connectionFault()).mockResolvedValueOnce(
			new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
		);

		const result = await fetchJson<{ ok: boolean }>("https://example.com/registry.json", {
			retries: 1,
			retryDelay: 1,
		});

		expect(result).toEqual({ ok: true });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("reports a connection fault as a NetworkError that names the cause code", async () => {
		const fault = connectionFault();
		fetchMock.mockRejectedValueOnce(fault);

		const error = await fetchJson("https://example.com/registry.json", { retries: 0 }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("ENOTFOUND");
		expect((error as NetworkError).message).toContain("example.com");
		expect((error as NetworkError).cause).toBe(fault);
	});

	it("retries a connection fault as many times as the retries option allows", async () => {
		fetchMock.mockImplementation(() => Promise.reject(connectionFault()));

		await expect(fetchJson("https://example.com/registry.json", { retries: 2, retryDelay: 1 })).rejects.toThrow(
			/ENOTFOUND/,
		);
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("reports a JSON body cut by the connection as a NetworkError and retries it", async () => {
		fetchMock.mockResolvedValueOnce(cutResponse()).mockResolvedValueOnce(
			new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
		);

		await expect(fetchJson("https://example.com/registry.json", { retries: 1, retryDelay: 1 })).resolves.toEqual({
			ok: true,
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("reports a text body cut by the connection as a NetworkError that names the cause code", async () => {
		fetchMock.mockImplementation(() => Promise.resolve(cutResponse()));

		const error = await fetchText("https://example.com/file.txt", { retries: 1, retryDelay: 1 }).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("UND_ERR_SOCKET");
		expect((error as NetworkError).cause).toBeInstanceOf(TypeError);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("does not retry a JSON body that does not parse", async () => {
		fetchMock.mockImplementation(() => Promise.resolve(new Response("not json", { status: 200 })));

		await expect(fetchJson("https://example.com/registry.json", { retries: 2, retryDelay: 1 })).rejects.toBeInstanceOf(
			SyntaxError,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it.each(["not a url", "ftp://example.com/registry.json"])(
		"refuses %s at once, as no retry can fetch it",
		async (url) => {
			await expect(fetchJson(url, { retries: 2, retryDelay: 1 })).rejects.toBeInstanceOf(TypeError);
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);

	it("throws SamlSsoError when response has X-GitHub-SSO header with url", async () => {
		const samlUrl = "https://github.com/orgs/myorg/sso?authorization_request=abc";
		fetchMock.mockResolvedValueOnce(
			new Response("Forbidden", {
				status: 403,
				headers: { "x-github-sso": `required; url=${samlUrl}` },
			}),
		);

		await expect(fetchJson("https://example.com/api", { retries: 0 })).rejects.toBeInstanceOf(SamlSsoError);
	});

	it("includes the correct authorizationUrl from the X-GitHub-SSO header", async () => {
		const samlUrl = "https://github.com/orgs/myorg/sso?authorization_request=abc";
		fetchMock.mockResolvedValueOnce(
			new Response("Forbidden", {
				status: 403,
				headers: { "x-github-sso": `required; url=${samlUrl}` },
			}),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(SamlSsoError);
		expect((error as SamlSsoError).authorizationUrl).toBe(samlUrl);
	});

	it("throws plain NetworkError for 403 without X-GitHub-SSO header", async () => {
		fetchMock.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NetworkError);
		expect(error).not.toBeInstanceOf(SamlSsoError);
		expect((error as NetworkError).statusCode).toBe(403);
	});

	it("throws plain NetworkError for 403 with X-GitHub-SSO header missing url", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("Forbidden", {
				status: 403,
				headers: { "x-github-sso": "required" },
			}),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NetworkError);
		expect(error).not.toBeInstanceOf(SamlSsoError);
	});

	// Forged SAML header on a 500 must not downgrade the response to
	// non-retryable. SamlSsoError hardcodes statusCode=403, so the SAML check
	// must be scoped to 403 responses only; otherwise a 5xx could be turned
	// into a permanent failure.
	it("does not treat 500 with X-GitHub-SSO header as SAML", async () => {
		const samlUrl = "https://github.com/orgs/myorg/sso?authorization_request=abc";
		fetchMock.mockResolvedValueOnce(
			new Response("Server Error", {
				status: 500,
				headers: { "x-github-sso": `required; url=${samlUrl}` },
			}),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NetworkError);
		expect(error).not.toBeInstanceOf(SamlSsoError);
		expect((error as NetworkError).statusCode).toBe(500);
	});

	// Defence-in-depth: an attacker-controlled response must not be able to
	// point the extension at javascript:, file:, or non-github.com URLs.
	it("throws plain NetworkError when SAML header url= is a javascript: URL", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("Forbidden", {
				status: 403,
				headers: { "x-github-sso": "required; url=javascript:alert(1)" },
			}),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NetworkError);
		expect(error).not.toBeInstanceOf(SamlSsoError);
	});

	it("throws plain NetworkError when SAML header url= points at a non-github.com host", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("Forbidden", {
				status: 403,
				headers: { "x-github-sso": "required; url=https://evil.example/sso" },
			}),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NetworkError);
		expect(error).not.toBeInstanceOf(SamlSsoError);
	});

	// SamlSsoError is a 403 and 403 is not retryable, so a single request is
	// made even when retries > 0. This locks in the behaviour so a future
	// change to isRetryableError cannot silently start amplifying SAML 403s.
	it("does not retry SamlSsoError responses", async () => {
		const samlUrl = "https://github.com/orgs/myorg/sso?authorization_request=abc";
		fetchMock.mockResolvedValue(
			new Response("Forbidden", {
				status: 403,
				headers: { "x-github-sso": `required; url=${samlUrl}` },
			}),
		);

		await expect(fetchJson("https://example.com/api", { retries: 3, retryDelay: 1 })).rejects.toBeInstanceOf(
			SamlSsoError,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("throws RateLimitError for a 403 with no requests left", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("Forbidden", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RateLimitError);
		expect((error as RateLimitError).statusCode).toBe(403);
	});

	it("throws RateLimitError for a 403 that asks to retry later", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("Forbidden", { status: 403, headers: { "retry-after": "60", "x-ratelimit-remaining": "42" } }),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RateLimitError);
	});

	it("throws RateLimitError for a 403 whose message names a secondary rate limit", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit." }), {
				status: 403,
				headers: { "x-ratelimit-remaining": "4999" },
			}),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RateLimitError);
	});

	it("throws RateLimitError for every 429", async () => {
		fetchMock.mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }));

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RateLimitError);
		expect((error as RateLimitError).statusCode).toBe(429);
	});

	it("reads resetAt from x-ratelimit-reset", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("Forbidden", {
				status: 403,
				headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1893456000" },
			}),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect((error as RateLimitError).resetAt).toEqual(new Date(1893456000 * 1000));
	});

	it("reads resetAt from retry-after", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
			fetchMock.mockResolvedValueOnce(
				new Response("Too Many Requests", { status: 429, headers: { "retry-after": "60" } }),
			);

			const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
			expect((error as RateLimitError).resetAt).toEqual(new Date("2030-01-01T00:01:00Z"));
		} finally {
			vi.useRealTimers();
		}
	});

	it("leaves resetAt undefined without either header", async () => {
		fetchMock.mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }));

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RateLimitError);
		expect((error as RateLimitError).resetAt).toBeUndefined();
	});

	it("does not retry a 429 with no requests left", async () => {
		fetchMock.mockImplementation(
			async () => new Response("Too Many Requests", { status: 429, headers: { "x-ratelimit-remaining": "0" } }),
		);

		await expect(fetchJson("https://example.com/api", { retries: 3, retryDelay: 1 })).rejects.toBeInstanceOf(
			RateLimitError,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("does not retry a 429 that asks to retry later", async () => {
		fetchMock.mockImplementation(
			async () => new Response("Too Many Requests", { status: 429, headers: { "retry-after": "60" } }),
		);

		await expect(fetchJson("https://example.com/api", { retries: 3, retryDelay: 1 })).rejects.toBeInstanceOf(
			RateLimitError,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("does not retry a 403 rate limit", async () => {
		fetchMock.mockImplementation(
			async () => new Response("Forbidden", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
		);

		await expect(fetchJson("https://example.com/api", { retries: 3, retryDelay: 1 })).rejects.toBeInstanceOf(
			RateLimitError,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("does not retry a bare 429", async () => {
		fetchMock.mockImplementation(async () => new Response("Too Many Requests", { status: 429 }));

		await expect(fetchJson("https://example.com/api", { retries: 3, retryDelay: 1 })).rejects.toBeInstanceOf(
			RateLimitError,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("still retries a 503", async () => {
		fetchMock
			.mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

		const result = await fetchJson("https://example.com/api", { retries: 3, retryDelay: 1 });
		expect(result).toEqual({ ok: true });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("keeps a denied 403 apart from a rate limit", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ message: "Resource not accessible by personal access token" }), {
				status: 403,
				headers: { "x-ratelimit-remaining": "4999" },
			}),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NetworkError);
		expect(error).not.toBeInstanceOf(RateLimitError);
		expect((error as NetworkError).statusCode).toBe(403);
	});

	it("does not treat a 500 with rate limit headers as a rate limit", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("Server Error", { status: 500, headers: { "x-ratelimit-remaining": "0" } }),
		);

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);
		expect(error).not.toBeInstanceOf(RateLimitError);
	});

	it("cancels while waiting for retry backoff", async () => {
		fetchMock.mockRejectedValue(new NetworkError("transient error"));

		const controller = new AbortController();
		const request = fetchJson("https://example.com/registry.json", {
			retries: 3,
			retryDelay: 1000,
			signal: controller.signal,
		});

		await Promise.resolve();
		controller.abort();

		await expect(request).rejects.toBeInstanceOf(CancellationError);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("fetchJsonPages", () => {
	const base = "https://api.example.com/items";

	function page(items: number[], next?: string): Response {
		const headers: Record<string, string> = { "content-type": "application/json" };
		if (next) {
			headers.link = `<${next}>; rel="next", <${base}?page=9>; rel="last"`;
		}
		return new Response(JSON.stringify(items), { status: 200, headers });
	}

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it("follows the next link and joins every page", async () => {
		fetchMock
			.mockResolvedValueOnce(page([1, 2], `${base}?page=2`))
			.mockResolvedValueOnce(page([3, 4], `${base}?page=3`))
			.mockResolvedValueOnce(page([5]));

		const items = await fetchJsonPages<number>(base, {}, 5);

		expect(items).toEqual([1, 2, 3, 4, 5]);
		expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([base, `${base}?page=2`, `${base}?page=3`]);
	});

	it("stops at the page cap and keeps the pages it read", async () => {
		fetchMock
			.mockResolvedValueOnce(page([1], `${base}?page=2`))
			.mockResolvedValueOnce(page([2], `${base}?page=3`))
			.mockResolvedValueOnce(page([3], `${base}?page=4`));

		const items = await fetchJsonPages<number>(base, {}, 2);

		expect(items).toEqual([1, 2]);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("resolves a relative next link against the page it came from", async () => {
		fetchMock.mockResolvedValueOnce(page([1], "?page=2")).mockResolvedValueOnce(page([2]));

		const items = await fetchJsonPages<number>(base, {}, 5);

		expect(items).toEqual([1, 2]);
		expect(fetchMock.mock.calls[1]?.[0]).toBe(`${base}?page=2`);
	});

	it("does not follow a next link to another origin", async () => {
		fetchMock.mockResolvedValueOnce(page([1], "https://elsewhere.example.org/items?page=2"));

		const items = await fetchJsonPages<number>(base, {}, 5);

		expect(items).toEqual([1]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("stops when the user cancels between pages", async () => {
		const controller = new AbortController();
		fetchMock.mockImplementationOnce(async () => {
			controller.abort();
			return page([1], `${base}?page=2`);
		});

		await expect(fetchJsonPages<number>(base, { signal: controller.signal }, 5)).rejects.toBeInstanceOf(
			CancellationError,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("fetchRedirectLocation", () => {
	const SHA = "911b18ae14e559d8aaa1f7ba5e8305bd71b03a7e";
	const ARCHIVE_URL = "https://github.com/o/r/archive/HEAD.tar.gz";

	beforeEach(() => {
		vi.resetAllMocks();
	});

	async function statusOf(response: Response): Promise<number | undefined> {
		fetchMock.mockResolvedValueOnce(response);
		const error = await fetchRedirectLocation(ARCHIVE_URL, { retries: 0 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NetworkError);
		return (error as NetworkError).statusCode;
	}

	it("returns the Location of a 302", async () => {
		const location = `https://codeload.github.com/o/r/tar.gz/${SHA}`;
		fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));

		await expect(fetchRedirectLocation(ARCHIVE_URL, { retries: 0 })).resolves.toBe(location);
		expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
	});

	it("releases the body of the redirect", async () => {
		const cancel = vi.fn();
		const body = new ReadableStream({ cancel });
		fetchMock.mockResolvedValueOnce(
			new Response(body, { status: 302, headers: { location: `https://codeload.github.com/o/r/tar.gz/${SHA}` } }),
		);

		await fetchRedirectLocation(ARCHIVE_URL, { retries: 0 });

		expect(cancel).toHaveBeenCalledTimes(1);
	});

	it("resolves a relative Location", async () => {
		fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: `/o/r/tar.gz/${SHA}` } }));

		await expect(fetchRedirectLocation(ARCHIVE_URL, { retries: 0 })).resolves.toBe(
			`https://github.com/o/r/tar.gz/${SHA}`,
		);
	});

	it("rejects a 200", async () => {
		expect(await statusOf(new Response("archive", { status: 200 }))).toBe(200);
	});

	it("rejects a 302 without Location", async () => {
		expect(await statusOf(new Response(null, { status: 302 }))).toBe(302);
	});

	it("maps a 404 to NetworkError 404", async () => {
		expect(await statusOf(new Response("Not Found", { status: 404 }))).toBe(404);
	});

	it("maps a 429 to RateLimitError", async () => {
		fetchMock.mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }));

		await expect(fetchRedirectLocation(ARCHIVE_URL, { retries: 0 })).rejects.toBeInstanceOf(RateLimitError);
	});

	it("throws CancellationError when the signal aborts", async () => {
		const controller = new AbortController();
		controller.abort();

		await expect(fetchRedirectLocation(ARCHIVE_URL, { signal: controller.signal })).rejects.toBeInstanceOf(
			CancellationError,
		);
		expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
	});
});

describe("body that stalls after the headers", () => {
	/** A fetch whose body sends nothing and errors with an AbortError when the request signal aborts, as the global fetch does. */
	function stalledBodyFetch(): void {
		fetchMock.mockImplementation(async (_url, init) => {
			const signal = init?.signal ?? undefined;
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
				},
			});
			return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
		});
	}

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it("times out while the body is read", async () => {
		stalledBodyFetch();

		const error = await fetchJson("https://example.com/registry.json", { retries: 0, timeout: 50 }).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as NetworkError).message).toContain("timed out");
	}, 2000);

	it("cancels while the body is read", async () => {
		stalledBodyFetch();
		const controller = new AbortController();

		const request = fetchText("https://example.com/file.txt", { retries: 0, signal: controller.signal });
		setTimeout(() => controller.abort(), 20);

		await expect(request).rejects.toBeInstanceOf(CancellationError);
	}, 2000);
});

describe("rate limit check of a large error body", () => {
	beforeEach(() => {
		vi.resetAllMocks();
	});

	/** A 403 whose body never ends, and starts with `first`. */
	function endless403(first: string): Response {
		let sentFirst = false;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				controller.enqueue(sentFirst ? new Uint8Array(64 * 1024) : new TextEncoder().encode(first));
				sentFirst = true;
			},
		});
		return new Response(body, { status: 403 });
	}

	it("reads only the start of the body", async () => {
		fetchMock.mockResolvedValueOnce(endless403("Forbidden"));

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NetworkError);
		expect(error).not.toBeInstanceOf(RateLimitError);
	}, 2000);

	it("still finds a rate limit named at the start of the body", async () => {
		fetchMock.mockResolvedValueOnce(endless403("You have exceeded a secondary rate limit."));

		const error = await fetchJson("https://example.com/api", { retries: 0 }).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(RateLimitError);
	}, 2000);
});
