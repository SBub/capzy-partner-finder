import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findContactCode, findNames, readSourceFiles, type SourceFile } from "./scan";

const roots: string[] = [];
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "scan-test-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const file = (name: string, text: string): SourceFile => ({ file: name, text });
// Put together here so that this file does not itself hold what the scan looks for.
const scheme = (word: string) => `${word}${":"}`;
const quoted = (library: string) => JSON.stringify(library);

describe("reading the code files", () => {
  it("reads text files in the named folders, deep ones too, with paths from the repo folder", () => {
    const root = repo({
      "src/a.ts": "one",
      "src/deep/er/b.tsx": "two",
      "scripts/c.sql": "three",
      "docs/d.md": "not asked for",
    });
    expect(readSourceFiles(root, ["src", "scripts"])).toEqual([
      { file: "src/a.ts", text: "one" },
      { file: "src/deep/er/b.tsx", text: "two" },
      { file: "scripts/c.sql", text: "three" },
    ]);
  });

  it("skips installed libraries, build output and files that are not text", () => {
    const root = repo({
      "src/a.ts": "one",
      "src/node_modules/lib/x.ts": "library",
      "src/.next/y.js": "built",
      "src/logo.png": "picture",
      "src/dist/z.js": "built",
    });
    expect(readSourceFiles(root, ["src"])!.map((f) => f.file)).toEqual(["src/a.ts"]);
  });

  it("says the code is not there, instead of 'nothing found', when none of the folders exists", () => {
    const root = repo({ "other/a.ts": "one" });
    expect(readSourceFiles(root, ["src", "scripts"])).toBeNull();
    expect(readSourceFiles(root, ["src", "other"])).toHaveLength(1);
  });
});

describe("looking for a saved name in the code", () => {
  const city = (value: string, caseSensitive = false) => ({
    kind: "a saved city name",
    value,
    caseSensitive,
  });

  it("finds it as a whole word, in any letter case, with the line it is on", () => {
    const hits = findNames(
      [file("src/a.ts", "const x = 1;\n\n// search ZZPLACEVILLE first\n")],
      [city("Zzplaceville")],
    );
    expect(hits).toEqual([{ file: "src/a.ts", line: 3, kind: "a saved city name" }]);
  });

  it("does not take a part of a longer word or number for the name", () => {
    const files = [file("src/a.ts", "zzplacevilles; prezzplaceville; zzplaceville9; QQ91")];
    expect(findNames(files, [city("zzplaceville"), city("QQ9", true)])).toEqual([]);
  });

  it("finds the name when a longer word comes first on the way", () => {
    expect(
      findNames(
        [file("src/a.ts", "zzplacevilles\nin zzplaceville, today")],
        [city("zzplaceville")],
      ),
    ).toEqual([{ file: "src/a.ts", line: 2, kind: "a saved city name" }]);
  });

  it("finds it next to punctuation, quotes and line ends", () => {
    for (const text of [
      '"zzplaceville"',
      "(zzplaceville)",
      "zzplaceville",
      "x=zzplaceville;",
      "zz-zzplaceville-zz",
    ]) {
      expect(findNames([file("src/a.ts", text)], [city("zzplaceville")]), text).toHaveLength(1);
    }
  });

  it("matches a postcode district only in capitals", () => {
    expect(findNames([file("src/a.ts", "run('qq9 1aa')")], [city("QQ9", true)])).toEqual([]);
    expect(findNames([file("src/a.ts", "run('QQ9 1AA')")], [city("QQ9", true)])).toHaveLength(1);
  });

  it("reports one hit per name and file, each file and each name by itself, and ignores an empty name", () => {
    const files = [
      file("src/a.ts", "zzplaceville zzplaceville\nyytown"),
      file("src/b.ts", "zzplaceville"),
    ];
    expect(findNames(files, [city("zzplaceville"), city("yytown"), city("")])).toEqual([
      { file: "src/a.ts", line: 1, kind: "a saved city name" },
      { file: "src/a.ts", line: 2, kind: "a saved city name" },
      { file: "src/b.ts", line: 1, kind: "a saved city name" },
    ]);
  });
});

describe("looking for anything that could phone, email or message someone", () => {
  const LINK = "a link that opens a phone, mail or message app";

  it.each(["tel", "mailto", "sms", "whatsapp", "callto", "facetime"])("finds a %s link", (word) => {
    expect(
      findContactCode([file("src/a.tsx", `one\n<a href="${scheme(word)}0000">x</a>`)], null),
    ).toEqual([{ file: "src/a.tsx", line: 2, kind: LINK }]);
    expect(
      findContactCode(
        [file("src/a.tsx", `const href = \`${scheme(word.toUpperCase())}\${n}\`;`)],
        null,
      ),
    ).toHaveLength(1);
  });

  it("does not take a longer word, a type annotation or a double colon for such a link", () => {
    const text = [
      `const ${scheme("hotel")} string = "x";`,
      scheme("intel"),
      `${scheme("tel")}:after`,
    ].join("\n");
    expect(findContactCode([file("src/a.ts", text)], null)).toEqual([]);
  });

  it("leaves a test file's made-up page text alone, but still looks at what a test file imports", () => {
    const text = `const page = '<a href="${scheme("mailto")}x">';\nimport x from ${quoted("nodemailer")};`;
    expect(findContactCode([file("src/a.test.ts", text)], null)).toEqual([
      { file: "src/a.test.ts", line: 2, kind: "a mail or message library (nodemailer)" },
    ]);
  });

  it.each([
    [`import twilio from ${quoted("twilio")};`, "twilio"],
    [`const { Resend } = require(${quoted("resend")});`, "resend"],
    [`const sg = await import(${quoted("@sendgrid/mail")});`, "@sendgrid/mail"],
    [`import ${quoted("postmark/dist/client")};`, "postmark/dist/client"],
    [`export { send } from ${quoted("my-smtp-client").replaceAll('"', "'")};`, "my-smtp-client"],
  ])("finds a mail or message library: %s", (line, name) => {
    expect(findContactCode([file("src/a.ts", line)], null)).toEqual([
      { file: "src/a.ts", line: 1, kind: `a mail or message library (${name})` },
    ]);
  });

  it("does not take a library with a similar name, or the app's own imports, for one", () => {
    const text = [
      'import { z } from "zod";',
      'import x from "resendable";',
      'import y from "./twilio";',
      'import { db } from "@/lib/db";',
    ].join("\n");
    expect(findContactCode([file("src/a.ts", text)], null)).toEqual([]);
  });

  it("looks in the list of installed libraries too, development ones included", () => {
    const pkg = JSON.stringify({
      dependencies: { next: "1", "@sendgrid/mail": "1" },
      devDependencies: { vitest: "1", nodemailer: "1" },
    });
    expect(findContactCode([], pkg)).toEqual([
      { file: "package.json", line: 0, kind: "a mail or message library (@sendgrid/mail)" },
      { file: "package.json", line: 0, kind: "a mail or message library (nodemailer)" },
    ]);
    expect(findContactCode([], JSON.stringify({ dependencies: { next: "1" } }))).toEqual([]);
  });

  it("reports a list of installed libraries it cannot read, instead of passing", () => {
    expect(findContactCode([], "{ not json")).toEqual([
      { file: "package.json", line: 0, kind: "package.json could not be read" },
    ]);
  });
});
