import * as http from "node:http";
import * as net from "node:net";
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

/**
 * Starts a proxy that counts its requests and sends each one to the test server on `targetPort`.
 * It serves both forms that Node.js sends: Node.js 24 sends a plain HTTP request as a `CONNECT` tunnel,
 * and Node.js 26 sends it as an absolute URL.
 */
function listenProxy(targetPort: number): Promise<{ server: http.Server; url: string; hits: () => number }> {
	let hits = 0;
	const server = http.createServer((request, response) => {
		hits += 1;
		const upstream = http.request(
			{ host: "127.0.0.1", port: targetPort, path: "/", method: "GET", agent: false },
			(reply) => {
				response.writeHead(reply.statusCode ?? 502, reply.headers);
				reply.pipe(response);
			},
		);
		upstream.on("error", () => response.destroy());
		upstream.end();
		request.resume();
	});
	server.on("connect", (_request: http.IncomingMessage, client: net.Socket, head: Buffer) => {
		hits += 1;
		const upstream = net.connect(targetPort, "127.0.0.1", () => {
			client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			upstream.write(head);
			upstream.pipe(client);
			client.pipe(upstream);
		});
		upstream.on("error", () => client.destroy());
		client.on("error", () => upstream.destroy());
	});
	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as AddressInfo;
			resolve({ server, url: `http://127.0.0.1:${port}`, hits: () => hits });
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
	let proxy: { server: http.Server; url: string; hits: () => number };
	let target: { server: http.Server; url: string };
	let restore: (() => void) | undefined;

	beforeAll(async () => {
		target = await listen("direct");
		proxy = await listenProxy(Number(new URL(target.url).port));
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

	it("uses HTTP_PROXY for HTTPS requests when no HTTPS proxy is set", () => {
		const setGlobal = vi.fn((_env: NodeJS.ProcessEnv) => () => undefined);
		enableEnvProxy({ HTTP_PROXY: "http://proxy.corp:8080", NO_PROXY: "localhost" }, setGlobal);
		const env = setGlobal.mock.calls[0][0];
		expect(env.HTTPS_PROXY).toBe("http://proxy.corp:8080");
		expect(env.https_proxy).toBe("http://proxy.corp:8080");
		expect(env.NO_PROXY).toBe("localhost");
	});

	it("keeps an HTTPS proxy that is set over HTTP_PROXY", () => {
		const setGlobal = vi.fn((_env: NodeJS.ProcessEnv) => () => undefined);
		enableEnvProxy({ HTTP_PROXY: "http://plain:8080", https_proxy: "http://secure:8443" }, setGlobal);
		const env = setGlobal.mock.calls[0][0];
		expect(env.https_proxy).toBe("http://secure:8443");
		expect(env.HTTPS_PROXY).toBeUndefined();
	});

	it("sends fetch through HTTP_PROXY", async () => {
		const before = proxy.hits();
		restore = enableEnvProxy({ HTTP_PROXY: proxy.url });
		const response = await fetch(`${target.url}/`);
		expect(await response.text()).toBe("direct");
		expect(proxy.hits()).toBe(before + 1);
	});

	it("uses the lowercase http_proxy over HTTP_PROXY", async () => {
		const before = proxy.hits();
		restore = enableEnvProxy({ HTTP_PROXY: "http://127.0.0.1:9", http_proxy: proxy.url });
		const response = await fetch(`${target.url}/`);
		expect(await response.text()).toBe("direct");
		expect(proxy.hits()).toBe(before + 1);
	});

	it("sends a request to a NO_PROXY host direct", async () => {
		const before = proxy.hits();
		restore = enableEnvProxy({ HTTP_PROXY: proxy.url, NO_PROXY: "127.0.0.1" });
		const response = await fetch(`${target.url}/`);
		expect(await response.text()).toBe("direct");
		expect(proxy.hits()).toBe(before);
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

	it("masks a password that holds a slash", () => {
		const error = thrown(() => enableEnvProxy({ HTTPS_PROXY: "http://user:pa/ss@host:1" }));
		expect(error).toBeInstanceOf(CliError);
		expect((error as CliError).message).not.toContain("pa/ss");
		expect((error as CliError).message).not.toContain("user");
		expect((error as CliError).message).toContain("host:1");
	});

	it("masks the credentials of a proxy value in the error", () => {
		const error = thrown(() => enableEnvProxy({ HTTPS_PROXY: "user:secret@proxy.corp:8080" }));
		expect(error).toBeInstanceOf(CliError);
		expect((error as CliError).message).not.toContain("secret");
	});
});
