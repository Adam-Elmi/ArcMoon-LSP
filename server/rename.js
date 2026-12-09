// ###################
// Rename and find references, from the tokens (they work while the file doesn't parse)
// A component's name is local to the file that imports it, so renaming it changes that file only
// ###################

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ResponseError, ErrorCodes } from "vscode-languageserver/node";
import { lexer, TOKEN_TYPES as T } from "arcmoon/core";
import { blockPairs } from "./structure.js";
import { importsFromTokens, resolveImport } from "./model.js";
import { importersOf } from "./project.js";

const NAME = /^[A-Za-z][\w-]*$/;

const inside = (range, p) =>
	(p.line > range.start.line || (p.line === range.start.line && p.character >= range.start.character)) &&
	(p.line < range.end.line || (p.line === range.end.line && p.character <= range.end.character));

// the name part of a token: "end:Card" is just "Card"
const nameRange = (t) => (t.type === T.END_KEYWORD ? { start: { line: t.range.start.line, character: t.range.start.character + 4 }, end: t.range.end } : t.range);
const nameOf = (t) => (t.type === T.END_KEYWORD ? t.value.slice(4) : t.value);

// ###################
// Tokens that write the name of a block (or of an import) with their role
// ###################
const nameTokens = (tokens) => {
	const out = [];
	for (let k = 0; k < tokens.length; k++) {
		const t = tokens[k];
		if (t.type === T.IDENTIFIER && tokens[k - 1]?.type === T.OPEN_BRACKET) out.push(t);
		else if (t.type === T.END_KEYWORD && t.value.startsWith("end:") && t.value.length > 4) out.push(t);
		else if (t.type === T.KEY && importsKey(tokens, k)) out.push(t);
	}
	return out;
};

// KEY directly in an [import = Name: "path"] header
const importsKey = (tokens, k) => {
	let j = k - 1;
	while (j >= 0 && tokens[j].type !== T.OPEN_BRACKET && tokens[j].type !== T.CLOSE_BRACKET) j--;
	if (j < 0 || tokens[j].type !== T.OPEN_BRACKET) return false;
	const first = tokens.slice(j + 1).find((t) => t.type !== T.WHITESPACE);
	return first?.type === T.IMPORT && tokens[k + 1]?.type === T.COLON;
};

// ###################
// What the cursor is on: a component (every use in the file) or one HTML block (its name and [end:name])
// ###################
export function renameTarget(model, position) {
	const tokens = model.tokens;
	if (!tokens) return null;
	const hit = nameTokens(tokens).find((t) => inside(nameRange(t), position));
	if (!hit) return null;
	const name = nameOf(hit);
	const isComponent = model.imports.some((i) => i.name === name);
	if (isComponent) return { kind: "component", name, range: nameRange(hit), tokens: nameTokens(tokens).filter((t) => nameOf(t) === name) };
	if (hit.type === T.KEY) return null;
	const pair = blockPairs(tokens).find((p) => p.open === hit || p.close === hit);
	if (!pair) return null;
	return { kind: "block", name, range: nameRange(hit), tokens: [pair.open, pair.close].filter((t) => t.type !== T.END_KEYWORD || t.value.startsWith("end:")) };
}

export function prepareRename(model, position) {
	const target = renameTarget(model, position);
	return target ? { range: target.range, placeholder: target.name } : null;
}

export function rename(model, position, newName) {
	const target = renameTarget(model, position);
	if (!target) return null;
	const bad = (message) => new ResponseError(ErrorCodes.InvalidParams, message);
	if (!NAME.test(newName)) throw bad(`"${newName}" is not a valid name: use letters, digits, - and _, starting with a letter`);
	if (newName === "end" || newName === "import" || newName === "slot" || newName === "for-each" || newName === "runtime") throw bad(`"${newName}" is reserved`);
	if (target.kind === "component" && newName !== target.name && model.imports.some((i) => i.name === newName)) throw bad(`"${newName}" is already imported in this file`);
	const edits = target.tokens.map((t) => ({ range: nameRange(t), newText: newName }));
	return { changes: { [model.uri]: edits } };
}

// ###################
// References of a component: this file, and every file that imports the same file
// ###################
const location = (uri, t) => ({ uri, range: nameRange(t) });

export function references(model, position, { includeDeclaration = true, readText = (f) => readFileSync(f, "utf8") } = {}) {
	const target = renameTarget(model, position);
	if (target?.kind !== "component") return null;
	const imp = model.imports.find((i) => i.name === target.name);
	const keep = (t) => includeDeclaration || t.type !== T.KEY;
	const out = target.tokens.filter(keep).map((t) => location(model.uri, t));
	if (!model.root || !imp?.file) return out;
	for (const other of importersOf(imp.file, model.root, model.config?.importAliases)) {
		if (other === model.file) continue;
		let tokens;
		try {
			tokens = lexer(readText(other), other);
		} catch {
			continue;
		}
		const uri = pathToFileURL(other).href;
		for (const decl of importsFromTokens(tokens)) {
			if (resolveImport(decl.path, other, model.root, model.config?.importAliases) !== imp.file) continue;
			for (const t of nameTokens(tokens)) if (nameOf(t) === decl.name && keep(t)) out.push(location(uri, t));
		}
	}
	return out;
}
