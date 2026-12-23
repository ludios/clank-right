import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, OptionsError, parse_options, split_header } from "./config.ts";

describe("parse_options", () => {
	it("fills in defaults for an empty header", () => {
		expect(parse_options("")).toEqual(DEFAULT_OPTIONS);
		expect(parse_options("# just a comment\n")).toEqual(DEFAULT_OPTIONS);
	});

	it("reads every option", () => {
		const options = parse_options(`
languages       = ["typescript", "svelte", "sql"]
conventions     = "upstream"
package_manager = "bun"
effection       = true
libraries_extra = ["ventojs for templating."]
python_indent   = "tabs"
space_alignment = false
web_design      = "2010"
color_scheme    = "dark"
sandbox_note    = "you're unable to hit production"
tools_extra     = ["natscli (bin: nats)", "nats-server"]
providers       = ["openai", "anthropic"]
reviewers_extra = ["model-1.2:focus", "other-model"]
`);
		expect(options).toEqual({
			languages:       ["typescript", "svelte", "sql"],
			conventions:     "upstream",
			package_manager: "bun",
			effection:       true,
			libraries_extra: ["ventojs for templating."],
			python_indent:   "tabs",
			space_alignment: false,
			web_design:      "2010",
			color_scheme:    "dark",
			sandbox_note:    "you're unable to hit production",
			tools_extra:     ["natscli (bin: nats)", "nats-server"],
			providers:       ["openai", "anthropic"],
			reviewers_extra: ["model-1.2:focus", "other-model"],
		});
	});

	it("rejects unknown keys, naming them", () => {
		expect(() => parse_options("has_web = true")).toThrow(OptionsError);
		expect(() => parse_options("has_web = true")).toThrow("unknown option `has_web`");
	});

	it("rejects values outside the enums", () => {
		expect(() => parse_options("languages = [\"cobol\"]")).toThrow("`languages` must be one of");
		expect(() => parse_options("web_design = \"2015\"")).toThrow("`web_design` must be one of");
		expect(() => parse_options("conventions = \"theirs\"")).toThrow(OptionsError);
		expect(() => parse_options("conventions = \"theirs\"")).toThrow("`conventions` must be one of");
		expect(() => parse_options("package_manager = \"npm\"")).toThrow("`package_manager` must be one of");
		expect(() => parse_options("python_indent = \"2\"")).toThrow("`python_indent` must be one of");
		expect(() => parse_options("providers = [\"agy\"]")).toThrow("`providers` must be one of");
		expect(() => parse_options("providers = []")).toThrow("`providers` must name at least one provider");
	});

	it("rejects values of the wrong shape", () => {
		expect(() => parse_options("effection = \"yes\"")).toThrow("`effection` must be true or false");
		expect(() => parse_options("space_alignment = \"no\"")).toThrow("`space_alignment` must be true or false");
		expect(() => parse_options("tools_extra = \"ffmpeg\"")).toThrow("`tools_extra` must be an array of strings");
		expect(() => parse_options("sandbox_note = 3")).toThrow("`sandbox_note` must be a string, not a number");
	});

	it("rejects text the template could not place", () => {
		expect(() => parse_options("sandbox_note = \"two\\nlines\"")).toThrow("`sandbox_note` must be a single line");
		expect(() => parse_options("tools_extra = [\"a\\nb\"]")).toThrow("`tools_extra` must be a single line");
		expect(() => parse_options("libraries_extra = [\"a\\nb\"]")).toThrow("`libraries_extra` must be a single line");
		for (const word of ["", "a b", "$(x)", "--x", "-x"]) {
			expect(() => parse_options("reviewers_extra = [" + JSON.stringify(word) + "]")).toThrow("`reviewers_extra` must hold only words of letters, digits and");
		}
	});

	it("rejects malformed TOML", () => {
		expect(() => parse_options("languages = [")).toThrow("not valid TOML");
	});
});

describe("split_header", () => {
	it("returns null when the file does not start with a header", () => {
		expect(split_header("# Environment\n")).toBeNull();
		expect(split_header("\n<!-- clank-right\n-->\n")).toBeNull();
		expect(split_header("<!-- clank-right -->\n")).toBeNull();
	});

	it("separates the tool's comment lines from the options and the body", () => {
		const text = "<!-- clank-right\n# generated, see README\n# more\n\nlanguages = [\"rust\"]\n# a note on tools\ntools_extra = [\"garage\"]\n-->\n\n# Environment\n\nHi.\n";
		expect(split_header(text)).toEqual({
			options_text: "languages = [\"rust\"]\n# a note on tools\ntools_extra = [\"garage\"]",
			body:         "\n# Environment\n\nHi.\n",
		});
	});

	it("handles a header with nothing but the tool's comments", () => {
		expect(split_header("<!-- clank-right\n# generated\n-->\n# Environment\n")).toEqual({ options_text: "", body: "# Environment\n" });
		expect(split_header("<!-- clank-right\n-->\n")).toEqual({ options_text: "", body: "" });
	});

	it("tolerates a missing final newline", () => {
		expect(split_header("<!-- clank-right\nx = 1\n-->")).toEqual({ options_text: "x = 1", body: "" });
	});

	it("throws when the header is never closed", () => {
		expect(() => split_header("<!-- clank-right\nx = 1\n\n# Environment\n")).toThrow(OptionsError);
	});
});
