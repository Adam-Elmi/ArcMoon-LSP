// ###################
// Task 23: Format Document, with arcmoon-format
// ###################

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "./helpers/client.js";
import { offsetAt } from "../server/context.js";

let dir;
let client;

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "arcmoon-lsp-"));
	await writeFile(join(dir, ".arcmoon-format.json"), JSON.stringify({ js: { singleQuote: true } }));
});

afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

afterEach(async () => {
	await client?.dispose();
	client = null;
});

const format = async (text, options = { tabSize: 2, insertSpaces: true }, file = "file:///project/pages/index.arcm") => {
	client = await createClient();
	await client.open(file, text);
	const edits = await client.rpc.sendRequest("textDocument/formatting", { textDocument: { uri: file }, options });
	let out = text;
	for (const e of [...edits].sort((a, b) => offsetAt(text, b.range.start) - offsetAt(text, a.range.start))) {
		out = out.slice(0, offsetAt(out, e.range.start)) + e.newText + out.slice(offsetAt(out, e.range.end));
	}
	return { out, edits };
};

const inDir = (name) => pathToFileURL(join(dir, name)).href;

describe("Format Document", () => {
	it("formats the markup: indent, tag spacing, trailing spaces", async () => {
		const { out } = await format(`[div=class:"a",id:'b']\n[p]Hello[end]   \n\n\n[end]`);
		expect(out).toBe(`[div = class: "a", id: "b"]\n  [p]Hello[end]\n\n[end]\n`);
	});

	it("formats CSS in [style], keeping ${ }$ exactly", async () => {
		const { out } = await format(`[main]\n  [style]\n    h1{color:\${ c }\$;margin:0}  .x{width:\${ w }\$px}\n  [end:style]\n[end]`);
		expect(out).toBe(`[main]\n  [style]\n    h1 {\n      color: \${ c }\$;\n      margin: 0;\n    }\n    .x {\n      width: \${ w }\$px;\n    }\n  [end:style]\n[end]\n`);
	});

	it("formats multi-line code blocks and leaves inline values alone", async () => {
		const { out } = await format(`\${\nconst   a={b:1}\n}\$\n[p = title: \${  a.b  }\$]\${  a  }\$[end]\nruntime \${\n  const n=signal( 0 )\n}\$`);
		expect(out).toBe(`\${\n  const a = { b: 1 };\n}\$\n[p = title: \${  a.b  }\$]\${  a  }\$[end]\nruntime \${\n  const n = signal(0);\n}\$\n`);
	});

	it("never indents inside a template literal", async () => {
		const { out } = await format(`[div]\n\${\nconst h = \`<p>\n  keep\n</p>\`;\n}\$\n[end]`);
		expect(out).toBe(`[div]\n  \${\n    const h = \`<p>\n  keep\n</p>\`;\n  }\$\n[end]\n`);
	});

	it("uses the editor's tabs, and the project's .arcmoon-format.json first", async () => {
		expect((await format(`\${\nconst a = 1\n}\$`, { tabSize: 4, insertSpaces: false })).out).toBe(`\${\n\tconst a = 1;\n}\$\n`);
		await client.dispose();
		// the project file sets js options; the editor's tab size still applies where the file is silent
		expect((await format(`\${\nconst a = "x"\n}\$`, { tabSize: 4, insertSpaces: true }, inDir("page.arcm"))).out).toBe(`\${\n    const a = 'x';\n}\$\n`);
		await client.dispose();
		await writeFile(join(dir, ".arcmoon-format.json"), JSON.stringify({ tabWidth: 3 }));
		expect((await format(`\${\nconst a = 1\n}\$`, { tabSize: 8, insertSpaces: true }, inDir("page.arcm"))).out).toBe(`\${\n   const a = 1;\n}\$\n`);
		await writeFile(join(dir, ".arcmoon-format.json"), JSON.stringify({ js: { singleQuote: true } }));
	});

	it("sends one small edit, not the whole file", async () => {
		const { edits } = await format(`[p]a[end]\n[div]\n[p]b[end]\n[end]\n`);
		expect(edits).toHaveLength(1);
		expect(edits[0].range.start.line).toBe(2);
	});

	it("leaves code Prettier can't read, and a file that doesn't parse", async () => {
		expect((await format(`\${\n  const   = 1\n}\$`)).out).toBe(`\${\n  const   = 1\n}\$\n`);
		await client.dispose();
		expect((await format(`[style]\n  h1{color:red}\n[end]\n[p`)).edits).toEqual([]);
	});

	it("skips a file whose first line is # arcmoon-format-ignore-file", async () => {
		expect((await format(`# arcmoon-format-ignore-file\n[div]\n[p]a[end]\n[end]`)).edits).toEqual([]);
	});

	it("shows a bad .arcmoon-format.json as an error", async () => {
		await writeFile(join(dir, ".arcmoon-format.json"), JSON.stringify({ tabwidth: 2 }));
		try {
			await expect(format(`[p]a[end]`, undefined, inDir("page.arcm"))).rejects.toThrow(/unknown option "tabwidth"/);
		} finally {
			await writeFile(join(dir, ".arcmoon-format.json"), JSON.stringify({ js: { singleQuote: true } }));
		}
	});

	it("is stable: formatting twice changes nothing more", async () => {
		const { out } = await format(`[div]\n[style]\n  h1{color:red}\n[end]\n\${\nconst a=1\n}\$\n[end]`);
		await client.dispose();
		expect((await format(out)).edits).toEqual([]);
	});
});
