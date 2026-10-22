// ###################
// Task 17: JavaScript errors and ArcMoon's JS rules
// ###################

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "./helpers/client.js";

let dir;
let client;

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "arcmoon-lsp-"));
	await writeFile(join(dir, "arcmoon.config.js"), `export default { bundle: ["canvas-confetti"], packages: { dayjs: "https://esm.sh/dayjs@1" } };`);
});

afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

afterEach(async () => {
	await client?.dispose();
	client = null;
});

const check = async (text) => {
	const uri = pathToFileURL(join(dir, "page.arcm")).href;
	client = await createClient();
	await client.open(uri, text);
	await client.settle();
	return client.diagnostics(uri).map((d) => [d.severity, d.message, `${d.range.start.line}:${d.range.start.character}-${d.range.end.character}`]);
};

describe("syntax errors in code", () => {
	it("marks a JavaScript syntax error at its spot", async () => {
		expect(await check(`\${ const x = ; }\$`)).toEqual([[1, "SyntaxError: Unexpected token", "0:13-14"]]);
	});

	it("marks a live value that isn't one expression", async () => {
		expect(await check(`[p]runtime \${ const a = 1; a }\$[end]`)).toEqual([
			[1, "runtime ${ }$ in markup must be one expression (a live value). To run statements, move this runtime ${ }$ to the top level of the file.", "0:14-19"]
		]);
	});
});

describe("build rules", () => {
	it.each([
		["return not last", `\${ return 1; const y = 2; }\$`, "return is only allowed as the last statement of ${ }$", "0:3-9"],
		["import in a prop value", `[p = title: \${ import a from "a"; a }\$]x[end]`, "import is only allowed in a ${ }$ block, not in a prop value", "0:15-21"],
		["export default", `\${ export default 1; }\$`, "only named exports are allowed in ${ }$", "0:3-9"],
		["export … from", `\${ export { a } from "./a.js"; }\$`, "export ... from is not supported in ${ }$", "0:3-9"]
	])("marks %s", async (_, text, message, range) => {
		expect(await check(text)).toEqual([[1, message, range]]);
	});

	it("allows return inside functions, like the compiler", async () => {
		const text = `\${\n  const random = () => { return 4; };\n  function pick(list) { if (!list.length) return null; return list[0]; }\n  const f = function () { return 1; };\n  const n = random() + pick([1]);\n}\$`;
		expect(await check(text)).toEqual([]);
	});

	it("still marks a top-level return inside an if", async () => {
		expect(await check(`\${ if (true) return 1; const y = 2; }\$`)).toEqual([[1, "return is only allowed as the last statement of ${ }$", "0:13-19"]]);
	});
});

describe("runtime rules", () => {
	it("marks export in runtime code", async () => {
		expect(await check(`runtime \${ export const a = 1; }\$`)).toEqual([[1, "export is not allowed in runtime code", "0:11-17"]]);
	});

	it("marks a build name used in runtime code without export", async () => {
		expect(await check(`\${ const secret = 1; }\$\nruntime \${ console.log(secret); }\$`)).toEqual([
			[1, `runtime code uses "secret", which is not exported from \${ }$. Add "export" to its declaration, or write export { secret }, to send it to visitors' browsers.`, "1:23-29"]
		]);
	});

	it("marks Node.js modules and npm packages missing from bundle, on the path", async () => {
		expect(await check(`runtime \${\n  import fs from "node:fs";\n  import path from "path";\n  import confetti from "canvas-confetti";\n  import other from "left-pad";\n  import x from "./x.js";\n  import { signal } from "arcmoon/reactive";\n}\$`)).toEqual([
			[1, `runtime import "node:fs" is a Node.js module, which doesn't exist in the browser`, "1:17-26"],
			[1, `runtime import "path" is a Node.js module, which doesn't exist in the browser`, "2:19-25"],
			[1, `runtime import "left-pad" is not listed in bundle (arcmoon.config.js). Add it to bundle to bundle it from node_modules, or to packages to load it from a URL`, "4:20-30"]
		]);
	});

	it("warns about a likely typo in a live value, but not browser globals", async () => {
		expect(await check(`runtime \${ import { signal } from "arcmoon/reactive"; const count = signal(0); }\$\n[p]runtime \${ cout() }\$ runtime \${ innerWidth }\$[end]`)).toEqual([
			[2, `"cout" is not defined in this file's runtime code (did you mean "count"?)`, "1:14-18"]
		]);
	});

	it("suggests \\runtime when runtime ${ comes right after a word in text", async () => {
		const [error] = await check(`\${ const x = 1; }\$\n[p]The runtime \${ x }\$ value[end]`);
		expect(error[1]).toMatch(/If you meant the word "runtime" before a build-time value, write \\runtime \$\{ … \}\$\.$/);
		await client.dispose();
		client = null;
		const [plain] = await check(`\${ const x = 1; }\$\n[p]runtime \${ x }\$[end]`);
		expect(plain[1]).not.toMatch(/If you meant the word/);
	});

	it("marks a [for-each] name used in runtime code", async () => {
		expect(await check(`\${ const xs = [1]; }\$\n[for-each = \${ xs }\$, as: "item"][p]runtime \${ item }\$[end][end]`)).toEqual([
			[1, `runtime code uses "item", a [for-each] name that only exists at build time. To use it in the browser, write it into the markup (for example data-item: \${ item }$) and read it there.`, "1:47-51"]
		]);
	});

	it("accepts loop names at build time, and runtime code's own i", async () => {
		expect(await check(`\${ const xs = [1]; }\$\n[for-each = \${ xs }\$, as: "item"][p = data-item: \${ item }\$]\${ i }\$[end][end]\nruntime \${ for (let i = 0; i < 2; i++) console.log(i); }\$`)).toEqual([]);
	});

	// ###################
	// B17 / B18 (ArcMoon 1.0.0-rc.2): scopes and import(url), as in the compiler
	// ###################
	const notExported = (name) => `runtime code uses "${name}", which is not exported from \${ }$. Add "export" to its declaration, or write export { ${name} }, to send it to visitors' browsers.`;
	const spot = (text, before, name) => {
		const lines = text.split("\n");
		const line = lines.findIndex((l) => l.includes(before));
		const start = lines[line].indexOf(before) + before.length;
		return `${line}:${start}-${start + name.length}`;
	};

	it("B17: a parameter or block name only hides a build name inside its own scope", async () => {
		const param = `\${ const who = "Ada"; }\$\nruntime \${ const greet = (who) => who; console.log(who); }\$`;
		expect(await check(param)).toEqual([[1, notExported("who"), spot(param, "console.log(", "who")]]);
		await client.dispose();
		client = null;
		const block = `\${ const who = "Ada"; }\$\nruntime \${ { const who = 1; } console.log(who); }\$`;
		expect(await check(block)).toEqual([[1, notExported("who"), spot(block, "console.log(", "who")]]);
	});

	it("B17: exported, or declared at the top of runtime code, is fine", async () => {
		expect(await check(`\${ export const who = "Ada"; }\$\nruntime \${ const greet = (who) => who; console.log(who); }\$`)).toEqual([]);
		await client.dispose();
		client = null;
		expect(await check(`\${ const who = "Ada"; }\$\nruntime \${ const who = "Bo"; console.log(who); }\$`)).toEqual([]);
	});

	it("B18: a build name used only in import() must be exported", async () => {
		const text = `\${ const url = "./a.js"; }\$\nruntime \${ import(url); }\$`;
		expect(await check(text)).toEqual([[1, notExported("url"), spot(text, "import(", "url")]]);
		await client.dispose();
		client = null;
		expect(await check(`\${ export const url = "./a.js"; }\$\nruntime \${ import(url); }\$`)).toEqual([]);
	});

	it("accepts exported values in runtime code and live values", async () => {
		expect(await check(`\${ export const title = "x"; const local = 1; }\$\nruntime \${ console.log(title); }\$\n[p = title: runtime \${ title }\$]\${ local }\$[end]`)).toEqual([]);
	});
});

describe("live [for-each] (ArcMoon 1.1)", () => {
	const HEAD = `runtime \${ import { signal } from "arcmoon/reactive"; const todos = signal([]); }\$\n`;

	it("its names are fine in runtime code inside it", async () => {
		expect(await check(`${HEAD}[ul][for-each = runtime \${ todos() }\$, as: "todo", key: "id"][li = class: runtime \${ todo.done ? "x" : "" }\$]runtime \${ i + 1 }\$. runtime \${ todo.title }\$[end][end][end]`)).toEqual([]);
	});

	it("its names in ${ }$ are an error (unless that code declares its own)", async () => {
		const line = `[for-each = runtime \${ todos() }\$, as: "todo"][p]\${ todo.title }\$[end][end]`;
		const at = line.indexOf("todo.title");
		expect(await check(`${HEAD}${line}`)).toEqual([[1, `"todo" only exists in the browser, inside a live [for-each]: use runtime \${ todo }$, not \${ todo }$`, `1:${at}-${at + 4}`]]);
		expect(await check(`${HEAD}[for-each = runtime \${ todos() }\$, as: "todo"][p]\${ const todo = "x"; todo }\$[end][end]`)).toEqual([]);
	});

	it("still marks a build-time loop's names in runtime code inside a live one", async () => {
		const result = await check(`${HEAD}[for-each = runtime \${ todos() }\$, as: "todo"][for-each = \${ [1] }\$, as: "n"][p]runtime \${ n }\$[end][end][end]`);
		expect(result.map((d) => d[1])).toEqual([`runtime code uses "n", a [for-each] name that only exists at build time. To use it in the browser, write it into the markup (for example data-n: \${ n }$) and read it there.`]);
	});

	it("marks what isn't supported inside it, like the compiler", async () => {
		await writeFile(join(dir, "Tag.arcm"), "[span]tag[end]\n");
		const live = (body) => check(`[import = Tag: "./Tag.arcm" !]\n${HEAD}[for-each = runtime \${ todos() }\$, as: "x"]${body}[end]`);
		const messages = async (body) => (await live(body)).map((d) => d[1]).filter((m) => m.includes("live [for-each]"));
		expect(await messages(`[Tag !]`)).toEqual(["[Tag] inside a live [for-each]: components aren't supported there yet. Write its markup in the loop"]);
		expect(await messages(`[slot!]`)).toEqual(["[slot] inside a live [for-each] isn't supported"]);
		expect(await messages(`[for-each = runtime \${ todos() }\$, as: "y"][p]a[end][end]`)).toEqual(["a live [for-each] inside another live [for-each] isn't supported yet"]);
		expect(await messages(`[script = src: "./a.js" !]`)).toEqual(["[script] inside a live [for-each] isn't supported"]);
		expect(await messages(`[p = arcm-ref: "row"]a[end]`)).toEqual(["arcm-ref on [p] inside a live [for-each] would be on every row; use arcm-shared-ref and ArcMoon.refs()"]);
		expect(await messages(`[p = arcm-shared-ref: "row"]a[end]`)).toEqual([]);
	});

	it("marks an empty key:", async () => {
		expect((await check(`${HEAD}[for-each = runtime \${ todos() }\$, as: "x", key: ""][p]a[end][end]`)).map((d) => d[1])).toEqual(['[for-each] key: must name a property of each item, like key: "id"']);
	});
});

describe("await (ArcMoon 1.1)", () => {
	it("is fine at the top level of a runtime block", async () => {
		expect(await check(`runtime \${ const data = await Promise.resolve(1); }\$\n[p]runtime \${ data }\$[end]`)).toEqual([]);
	});

	it("is an error in a live value", async () => {
		const text = `runtime \${ const p = Promise.resolve(1); }\$\n[p]runtime \${ await p }\$[end]`;
		const at = text.split("\n")[1].indexOf("await");
		expect(await check(text)).toEqual([[1, "await can't be used in a live value (runtime ${ }$ in markup): live values update at once. Await in a runtime ${ }$ block at the top level of the file, and put the result in a signal", `1:${at}-${at + 5}`]]);
	});
});

describe("runtime imports from a URL, and packages (ArcMoon 1.1)", () => {
	it("accepts a URL import and names listed in packages (and their subpaths)", async () => {
		expect(await check(`runtime \${\n  import confetti from "https://esm.sh/canvas-confetti@1";\n  import dayjs from "dayjs";\n  import utc from "dayjs/plugin/utc";\n}\$`)).toEqual([]);
	});
});

