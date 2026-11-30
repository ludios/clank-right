// A Vento plugin that removes each tag standing alone on its line, together
// with that line's indentation and newline, so that the template's own
// whitespace stays exact. A tag that shares its line with text keeps the
// line whole. (Vento's own auto_trim plugin strips the newline after such a
// tag, which joins a line of text that ends in `{{ /if }}` to the next.)

import { A } from "ayy";
import type { Plugin } from "ventojs/core/environment.js";
import type { Token } from "ventojs/core/tokenizer.js";

/** A string token's indentation before a tag that begins its line, where the string is all that precedes the tag. */
const LINE_START = /\n[ \t]*$/;
/** A string token's horizontal space and newline after a tag that ends its line, where the string is all that follows the tag. */
const LINE_END = /^[ \t]*\r?\n/;

/**
 * @param token Any token, after Vento's trim plugin has trimmed each tag's code.
 * @param tags The names of the tags to remove, e.g. "if" and "/if".
 * @returns Whether `token` is a comment or one of `tags`, and so is to be removed along with a line that it stands
 * alone on.
 */
function is_removable(token: Token, tags: ReadonlySet<string>): boolean {
	const [type, code] = token;
	if (type === "comment") {
		return true;
	}
	return type === "tag" && tags.has(code.split(/\s/, 1)[0]!);
}

/**
 * @param tokens A template's tokens, which begin and end with a string token and have one between any two tags.
 * @param i The index of a tag or comment.
 * @returns The index of the string token after it, past any filters.
 */
function next_string(tokens: Token[], i: number): number {
	let j = i + 1;
	while (tokens[j]?.[0] === "filter") {
		j++;
	}
	A.eq(tokens[j]?.[0], "string", "a string token must follow each tag and its filters");
	return j;
}

/**
 * Removes each tag in `tokens` that stands alone on its line, with its indentation and the newline after it, by
 * trimming the string tokens around it. A template's first line begins after an imagined newline, and its last line
 * ends with one.
 * @param tokens A template's tokens, after Vento's trim plugin has trimmed each tag's code. Changed in place.
 * @param tags The names of the tags to remove, e.g. "if" and "/if"; comments are always removed.
 */
export function trim_standalone(tokens: Token[], tags: ReadonlySet<string>): void {
	// Find every standalone tag before trimming any, because a trim can remove the newline that makes the next tag
	// begin its line.
	const arounds: [before: Token, after: Token][] = [];
	for (let i = 0; i < tokens.length; i++) {
		if (!is_removable(tokens[i]!, tags)) {
			continue;
		}
		A.gte(i, 1, "a string token must precede each tag");
		const j      = next_string(tokens, i);
		const before = tokens[i - 1]!;
		const after  = tokens[j]!;
		const head   = i === 1 ? "\n" + before[1] : before[1];
		const tail   = j === tokens.length - 1 ? after[1] + "\n" : after[1];
		if (LINE_START.test(head) && LINE_END.test(tail)) {
			arounds.push([before, after]);
		}
	}
	for (const [before, after] of arounds) {
		before[1] = before[1].replace(/[ \t]*$/, "");
		after[1]  = after[1].replace(/^[ \t]*(\r?\n|$)/, "");
	}
}

/**
 * @param tags The names of the tags to remove when they stand alone on a line, e.g. "if" and "/if"; comments are
 * always removed.
 * @returns The plugin, for `env.use`.
 */
export default function standalone_trim(tags: Iterable<string>): Plugin {
	const tag_set = new Set(tags);
	return (env) => {
		env.tokenPreprocessors.push((_, tokens) => trim_standalone(tokens, tag_set));
	};
}
