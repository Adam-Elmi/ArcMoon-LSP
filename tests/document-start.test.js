// ###################
// "!" in an empty file: a ready HTML page
// ###################

import { describe, it, expect, afterEach } from "vitest";
import { createClient } from "./helpers/client.js";
import { lexer, parser } from "arcmoon/core";

const SNIPPETS = { textDocument: { completion: { completionItem: { snippetSupport: true } } } };
const URI = "file:///project/pages/new.arcm";
let client;

afterEach(async () => {
	await client?.dispose();
	client = null;
});

const complete = async (text, position, capabilities = SNIPPETS) => {
	client = await createClient({ capabilities });
	await client.open(URI, text);
	return client.rpc.sendRequest("textDocument/completion", { textDocument: { uri: URI }, position, context: { triggerKind: 2, triggerCharacter: "!" } });
};

describe("HTML document start", () => {
	it("offers the page when an empty file holds only !", async () => {
		const r = await complete("!", { line: 0, character: 1 });
		expect(r.items).toHaveLength(1);
		const [item] = r.items;
		expect(item.label).toBe("!");
		expect(item.filterText).toBe("!");
		expect(item.insertTextFormat).toBe(2);
		expect(item.textEdit.range).toEqual({ start: { line: 0, character: 0 }, end: { line: 0, character: 1 } });
		expect(item.textEdit.newText).toContain("[doctype !]\n[html = lang: \"${1:en}\"]");
		expect(item.textEdit.newText).toContain("[meta = charset: \"UTF-8\" !]");
		expect(item.textEdit.newText).toContain("[title]${2:Document}[end]");
		expect(item.textEdit.newText).toContain("[body]\n    $0\n  [end]\n[end]");
	});

	it("also after blank lines, with the range on the ! line", async () => {
		const r = await complete("\n\n  !", { line: 2, character: 3 });
		expect(r.items[0].textEdit.range).toEqual({ start: { line: 2, character: 2 }, end: { line: 2, character: 3 } });
	});

	it("the page it inserts is valid ArcMoon", async () => {
		const { items } = await complete("!", { line: 0, character: 1 });
		const text = items[0].textEdit.newText.replace("${1:en}", "en").replace("${2:Document}", "Document").replace("$0", "");
		expect(() => parser(lexer(text, "new.arcm"))).not.toThrow();
		expect(text.startsWith("[doctype !]\n[html")).toBe(true);
	});

	it("plain text when the editor has no snippets", async () => {
		const { items } = await complete("!", { line: 0, character: 1 }, {});
		expect(items[0].insertTextFormat).toBe(1);
		expect(items[0].textEdit.newText).not.toMatch(/\$\{|\$0/);
		expect(items[0].textEdit.newText).toContain('[html = lang: "en"]');
		expect(items[0].textEdit.newText).toContain("[title]Document[end]");
	});

	it("only in an empty file: not when the file has other content", async () => {
		for (const [text, position] of [["[p]hi[end]\n!", { line: 1, character: 1 }], ["!!", { line: 0, character: 2 }], ["! x", { line: 0, character: 1 }]]) {
			const r = await complete(text, position);
			expect((r?.items ?? []).some((i) => i.label === "!")).toBe(false);
			await client.dispose();
			client = null;
		}
	});

	it("! is a trigger character", async () => {
		client = await createClient({ capabilities: SNIPPETS });
		expect(client.init.capabilities.completionProvider.triggerCharacters).toContain("!");
	});
});
