import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CliError } from "../src/errors";
import { ExitCode } from "../src/exitCodes";
import { enableEnvProxy } from "../src/proxy";

function listen(body: string): Promise<{ server: http.Server; url: string }> {
	const server = http.createServer((_request, response) => {
		response.writeHead(200, { "content-type": "text/plain", connection: "close" });
		response.end(body);
	});
	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as AddressInfo;
			resolve({ server, url: `http://127.0.0.1:${port}` });
		});
	});
}

function thrown(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	throw new Error("expected an error");
}

describe("enableEnvProxy", () => {
	let proxy: { server: http.Server; url: string };
	let target: { server: http.Server; url: string };
	let restore: (() => void) | undefined;

	beforeAll(async () => {
		proxy = await listen("via-proxy");
		target = await listen("direct");
	});

	afterAll(() => {
		proxy.server.close();
		target.server.close();
	});

	afterEach(() => {
		restore?.();
		restore = undefined;
	});

	it("does nothing without proxy variables", () => {
		const setGlobal = vi.fn(() => () => undefined);
		expect(enableEnvProxy({ NO_PROXY: "example.com" }, setGlobal)).toBeUndefined();
		expect(setGlobal).not.toHaveBeenCalled();
	});

	it("sends fetch through HTTP_PROXY", async () => {
		restore = enableEnvProxy({ HTTP_PROXY: proxy.url });
		const response = await fetch("http://example.invalid/");
		expect(await response.text()).toBe("via-proxy");
	});

	it("uses the lowercase http_proxy over HTTP_PROXY", async () => {
		restore = enableEnvProxy({ HTTP_PROXY: "http://127.0.0.1:9", http_proxy: proxy.url });
		const response = await fetch("http://example.invalid/");
		expect(await response.text()).toBe("via-proxy");
	});

	it("sends a request to a NO_PROXY host direct", async () => {
		restore = enableEnvProxy({ HTTP_PROXY: proxy.url, NO_PROXY: "127.0.0.1" });
		const response = await fetch(`${target.url}/`);
		expect(await response.text()).toBe("direct");
	});

	it("turns a proxy value without a scheme into a usage error", () => {
		const error = thrown(() => enableEnvProxy({ HTTPS_PROXY: "proxy.corp:8080" }));
		expect(error).toBeInstanceOf(CliError);
		expect((error as CliError).exitCode).toBe(ExitCode.Usage);
		expect((error as CliError).code).toBe("USAGE");
		expect((error as CliError).message).toContain("HTTPS_PROXY");
		expect((error as CliError).message).toContain("proxy.corp:8080");
		expect((error as CliError).suggestion).toContain("http://proxy.example.com:8080");
	});

	it("masks credentials that the error of Node repeats", () => {
		const value = "http://user:secret@proxy.corp:bad";
		const setGlobal = () => {
			throw new Error(`Invalid URL: ${value}`);
		};
		const error = thrown(() => enableEnvProxy({ HTTPS_PROXY: value }, setGlobal));
		expect(error).toBeInstanceOf(CliError);
		expect((error as CliError).message).toContain("Invalid URL");
		expect((error as CliError).message).not.toContain("secret");
	});

	it("masks the credentials of a proxy value in the error", () => {
		const error = thrown(() => enableEnvProxy({ HTTPS_PROXY: "user:secret@proxy.corp:8080" }));
		expect(error).toBeInstanceOf(CliError);
		expect((error as CliError).message).not.toContain("secret");
	});
});
