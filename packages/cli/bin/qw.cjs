#!/usr/bin/env node
/*
 * Launcher of the quarto-wizard command-line tool.
 * npm only warns when `engines` does not match, so this file checks the Node version itself.
 * It uses no syntax newer than Node 12, so that an old Node prints the message below
 * instead of a syntax error from the bundle.
 */
"use strict";

var REQUIRED_MAJOR = 24;
var nodeVersion = process.versions.node;
var major = parseInt(nodeVersion.split(".")[0], 10);

if (!(major >= REQUIRED_MAJOR)) {
	process.stderr.write("quarto-wizard needs Node " + REQUIRED_MAJOR + " or newer; this is Node " + nodeVersion + ".\n");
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
