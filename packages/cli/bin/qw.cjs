#!/usr/bin/env node
/*
 * Launcher of the quarto-wizard command-line tool.
 * npm only warns when `engines` does not match, so this file checks the Node version itself.
 * It uses no syntax newer than Node 12, so that an old Node prints the message below
 * instead of a syntax error from the bundle.
 */
"use strict";

var REQUIRED_MAJOR = 24;
var REQUIRED_MINOR = 14;
var REQUIRED = REQUIRED_MAJOR + "." + REQUIRED_MINOR;
var nodeVersion = process.versions.node;
var parts = nodeVersion.split(".");
var major = parseInt(parts[0], 10);
var minor = parseInt(parts[1], 10);
var supported = major > REQUIRED_MAJOR || (major === REQUIRED_MAJOR && minor >= REQUIRED_MINOR);

if (!supported) {
	process.stderr.write("quarto-wizard needs Node " + REQUIRED + " or newer; this is Node " + nodeVersion + ".\n");
	process.exitCode = 1;
} else {
	require("../dist/main.cjs")
		.main()
		.then(
			function (code) {
				process.exitCode = code;
			},
			function (error) {
				process.stderr.write("quarto-wizard failed to start: " + (error && error.stack ? error.stack : error) + "\n");
				process.exitCode = 1;
			},
		);
}
