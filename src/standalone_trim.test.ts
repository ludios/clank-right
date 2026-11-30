import { array, assert, asyncProperty, nat, pre, stringMatching } from "fast-check";
import vento from "ventojs";
import { defaultTags } from "ventojs/plugins/auto_trim.js";
import { describe, expect, it } from "vitest";
import standalone_trim from "./standalone_trim.ts";

const env = vento();
env.use(standalone_trim(defaultTags));

/** @returns The output of `source` as a template given `data`. */
async function run(source: string, data: Record<string, unknown> = {}): Promise<string> {
	return (await env.runString(source, data)).content;
}

/** Lines of text that hold neither a newline nor a tag. */
const text_lines = array(stringMatching(/^[^\n{}]*$/), { minLength: 1, maxLength: 6 });

/** Horizontal space. */
const blank = stringMatching(/^[ \t]*$/);

describe("standalone_trim", () => {
	it("removes block tags that stand alone on their lines, together with those lines", async () => {
		const source = "a\n{{ if x }}\n\tb\n{{ /if }}\n\nc\n";
		expect(await run(source, { x: true })).toBe("a\n\tb\n\nc\n");
		expect(await run(source, { x: false })).toBe("a\n\nc\n");
	});

	it("removes indented tags, and tags on consecutive lines", async () => {
		const source = "\t{{ if x }}\n  {{ if y }}  \n\tb\n\t{{ /if }}\n{{ /if }}\nc";
		expect(await run(source, { x: true, y: true })).toBe("\tb\nc");
	});

	it("keeps the newline after a tag that ends a line of text", async () => {
		const source = "a.{{ if x }} b.{{ /if }}\n\nc\n";
		expect(await run(source, { x: true })).toBe("a. b.\n\nc\n");
		expect(await run(source, { x: false })).toBe("a.\n\nc\n");
	});

	it("keeps the indentation before a tag that begins a line of text", async () => {
		expect(await run("\t{{ if x }}b{{ /if }}\n", { x: true })).toBe("\tb\n");
	});

	it("keeps the line of a tag that prints something", async () => {
		expect(await run("a\n{{ v }}\nb\n", { v: 1 })).toBe("a\n1\nb\n");
	});

	it("leaves the text unchanged when a comment stands alone on a line between its lines", async () => {
		await assert(asyncProperty(text_lines, nat(), blank, blank, async (lines, at, indent, trailer) => {
			const text  = lines.join("\n") + "\n";
			const index = at % (lines.length + 1);
			const with_comment = [...lines.slice(0, index), `${indent}{{# c #}}${trailer}`, ...lines.slice(index)].join("\n") + "\n";
			expect(await run(with_comment)).toBe(text);
		}));
	});

	it("leaves the text unchanged when a comment ends any of its lines that isn't blank", async () => {
		await assert(asyncProperty(text_lines, nat(), async (lines, at) => {
			const text  = lines.join("\n") + "\n";
			const index = at % lines.length;
			pre(/[^ \t]/.test(lines[index]!));
			const with_comment = lines.map((line, i) => i === index ? `${line}{{# c #}}` : line).join("\n") + "\n";
			expect(await run(with_comment)).toBe(text);
		}));
	});

	it("removes a tag on the last line, which doesn't end in a newline", async () => {
		expect(await run("a\n  {{# c #}}  ")).toBe("a\n");
	});
});
