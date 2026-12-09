// ###################
// Rename and find references
// ###################

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "./helpers/client.js";
import { offsetAt } from "../server/context.js";

let dir;
let client;
const uri = (name) => pathToFileURL(join(dir, name)).href;

const PAGE = `[import = Card: "./Card.arcm" !]\n[div]\n  [Card = a: 1]hi[end:Card]\n  [Card!]\n[end:div]\n`;

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "arcmoon-lsp-"));
	await writeFile(join(dir, "arcmoon.config.js"), "export default {};");
	await writeFile(join(dir, "Card.arcm"), `[p][slot!][end]`);
	await writeFile(join(dir, "a.arcm"), PAGE);
	await writeFile(join(dir, "b.arcm"), `[import = Box: "./Card.arcm" !]\n[Box!]`);
	await writeFile(join(dir, "c.arcm"), `[p]none[end]`);
});

afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

afterEach(async () => {
	await client?.dispose();
	client = null;
});

const apply = (text, edits) => {
	let out = text;
	for (const e of [...edits].sort((x, y) => offsetAt(text, y.range.start) - offsetAt(text, x.range.start))) {
		out = out.slice(0, offsetAt(out, e.range.start)) + e.newText + out.slice(offsetAt(out, e.range.end));
	}
	return out;
};

const open = async (name, text) => {
	client = await createClient();
	await client.open(uri(name), text);
};
const renameAt = (name, position, newName) => client.rpc.sendRequest("textDocument/rename", { textDocument: { uri: uri(name) }, position, newName });

describe("Rename", () => {
	it("is offered on component names, import names and end:Name", async () => {
		await open("a.arcm", PAGE);
		expect(client.init.capabilities.renameProvider).toEqual({ prepareProvider: true });
		for (const position of [{ line: 0, character: 12 }, { line: 2, character: 4 }, { line: 2, character: 22 }]) {
			const r = await client.rpc.sendRequest("textDocument/prepareRename", { textDocument: { uri: uri("a.arcm") }, position });
			expect(r.placeholder).toBe("Card");
		}
		expect(await client.rpc.sendRequest("textDocument/prepareRename", { textDocument: { uri: uri("a.arcm") }, position: { line: 0, character: 25 } })).toBeNull();
	});

	it("renames a component: import, every use, and its [end:Name]", async () => {
		await open("a.arcm", PAGE);
		const r = await renameAt("a.arcm", { line: 2, character: 4 }, "Tile");
		expect(apply(PAGE, r.changes[uri("a.arcm")])).toBe(`[import = Tile: "./Card.arcm" !]\n[div]\n  [Tile = a: 1]hi[end:Tile]\n  [Tile!]\n[end:div]\n`);
	});

	it("renames an HTML block with its [end:name], from either side", async () => {
		await open("a.arcm", PAGE);
		for (const position of [{ line: 1, character: 2 }, { line: 4, character: 8 }]) {
			const r = await renameAt("a.arcm", position, "section");
			expect(apply(PAGE, r.changes[uri("a.arcm")])).toBe(PAGE.replace("[div]", "[section]").replace("[end:div]", "[end:section]"));
		}
	});

	it("a plain [end] stays as it is", async () => {
		const text = `[div]\n[p]a[end]\n[end]`;
		await open("c.arcm", text);
		const r = await renameAt("c.arcm", { line: 0, character: 1 }, "main");
		expect(apply(text, r.changes[uri("c.arcm")])).toBe(`[main]\n[p]a[end]\n[end]`);
	});

	it("refuses a bad or taken name", async () => {
		await open("a.arcm", PAGE + `[import = Other: "./Card.arcm" !]\n`);
		await expect(renameAt("a.arcm", { line: 2, character: 4 }, "Other")).rejects.toThrow(/already imported/);
		await expect(renameAt("a.arcm", { line: 2, character: 4 }, "9x")).rejects.toThrow(/not a valid name/);
		await expect(renameAt("a.arcm", { line: 1, character: 2 }, "end")).rejects.toThrow(/reserved/);
	});
});

describe("Find references", () => {
	it("lists the import and uses here, and in every file that imports the same file", async () => {
		await open("a.arcm", PAGE);
		const refs = await client.rpc.sendRequest("textDocument/references", { textDocument: { uri: uri("a.arcm") }, position: { line: 2, character: 4 }, context: { includeDeclaration: true } });
		const here = refs.filter((r) => r.uri === uri("a.arcm"));
		expect(here.map((r) => r.range.start.line)).toEqual([0, 2, 2, 3]);
		expect(refs.filter((r) => r.uri === uri("b.arcm")).map((r) => r.range.start.line)).toEqual([0, 1]);
		expect(refs.some((r) => r.uri === uri("c.arcm"))).toBe(false);
	});

	it("leaves out the import line without includeDeclaration", async () => {
		await open("a.arcm", PAGE);
		const refs = await client.rpc.sendRequest("textDocument/references", { textDocument: { uri: uri("a.arcm") }, position: { line: 2, character: 4 }, context: { includeDeclaration: false } });
		expect(refs.filter((r) => r.uri === uri("a.arcm")).map((r) => r.range.start.line)).toEqual([2, 2, 3]);
	});

	it("nothing on an HTML tag", async () => {
		await open("a.arcm", PAGE);
		expect(await client.rpc.sendRequest("textDocument/references", { textDocument: { uri: uri("a.arcm") }, position: { line: 1, character: 2 }, context: { includeDeclaration: true } })).toBeNull();
	});
});
