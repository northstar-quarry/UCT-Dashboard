/**
 * TESTS ONLY: let `node --test` load worker.js, whose graph reaches app/src/data/historyLake/*.js, written with Vite's
 * extensionless relative imports ('./lakeIndex'). Wrangler's bundler resolves those; plain Node does not. Registered
 * with `node --import ./test-support/extensionless.mjs --test ...` (the edge rails workflow does exactly that).
 * Never part of the deployed Worker: wrangler.json's `main` is entry.js, which never imports this file.
 */
import { register } from "node:module";

register(new URL("./extensionless-hooks.mjs", import.meta.url));
