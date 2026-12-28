import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export type SourceFile = { file: string; text: string };

const TEXT_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|css|json|md|sql|html|txt)$/i;
const SKIP_DIR = new Set(["node_modules", ".next", ".git", "dist", "build"]);

/** Every text file under the given folders of the repo. Returns null when none of the folders exists here. */
export function readSourceFiles(root: string, folders: string[]): SourceFile[] | null {
  const files: SourceFile[] = [];
  let anyFolder = false;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        if (!SKIP_DIR.has(name)) walk(full);
      } else if (TEXT_FILE.test(name) && stat.size < 2_000_000) {
        files.push({ file: path.relative(root, full), text: readFileSync(full, "utf8") });
      }
    }
  };
  for (const folder of folders) {
    const dir = path.join(root, folder);
    if (!existsSync(dir)) continue;
    anyFolder = true;
    walk(dir);
  }
  return anyFolder ? files : null;
}

export type Hit = { file: string; line: number; kind: string };

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
}

/** Finds whole-word occurrences of saved names in the files. The names come from the database, never from code. */
export function findNames(
  files: SourceFile[],
  names: { kind: string; value: string; caseSensitive: boolean }[],
): Hit[] {
  const hits: Hit[] = [];
  for (const f of files) {
    const lower = f.text.toLowerCase();
    for (const n of names) {
      const haystack = n.caseSensitive ? f.text : lower;
      const needle = n.caseSensitive ? n.value : n.value.toLowerCase();
      if (!needle) continue;
      let at = haystack.indexOf(needle);
      while (at >= 0) {
        if (!isWordChar(haystack[at - 1]) && !isWordChar(haystack[at + needle.length])) {
          hits.push({ file: f.file, line: f.text.slice(0, at).split("\n").length, kind: n.kind });
          break; // one hit per name and file is enough to report
        }
        at = haystack.indexOf(needle, at + 1);
      }
    }
  }
  return hits;
}

// The words are kept apart from the ":" on purpose, so this file does not contain what it looks for.
const CONTACT_SCHEMES = ["tel", "mailto", "sms", "whatsapp", "callto", "facetime"];
const CONTACT_LIBRARIES = [
  "nodemailer",
  "resend",
  "@sendgrid/",
  "sendgrid",
  "twilio",
  "postmark",
  "mailgun",
  "mailgun.js",
  "@aws-sdk/client-ses",
  "@aws-sdk/client-sesv2",
  "@aws-sdk/client-sns",
  "messagebird",
  "@vonage/",
  "plivo",
  "smtp",
  "emailjs",
  "mailersend",
  "@mailchimp/",
  "telnyx",
  "sinch",
  "@slack/web-api",
  "whatsapp",
];

function isContactLibrary(name: string): boolean {
  const n = name.toLowerCase();
  return CONTACT_LIBRARIES.some(
    (lib) => n === lib || n.startsWith(lib.endsWith("/") ? lib : `${lib}/`) || n.includes("smtp"),
  );
}

/** Anything in the app's code that could phone, email or message someone. */
export function findContactCode(files: SourceFile[], packageJsonText: string | null): Hit[] {
  const hits: Hit[] = [];
  const scheme = new RegExp(`(^|[^a-z])(${CONTACT_SCHEMES.join("|")}):(?!:)`, "i");
  const imported = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["']([^"']+)["']/g;
  for (const f of files) {
    const lines = f.text.split("\n");
    const isTestFile = /\.test\.[cm]?[jt]sx?$/.test(f.file);
    lines.forEach((line, i) => {
      // A test file is not part of the app: its made-up page text may hold such a link as plain data.
      if (!isTestFile && scheme.test(line))
        hits.push({
          file: f.file,
          line: i + 1,
          kind: "a link that opens a phone, mail or message app",
        });
      for (const m of line.matchAll(imported)) {
        if (isContactLibrary(m[1]))
          hits.push({ file: f.file, line: i + 1, kind: `a mail or message library (${m[1]})` });
      }
    });
  }
  if (packageJsonText) {
    try {
      const pkg = JSON.parse(packageJsonText) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
        if (isContactLibrary(name))
          hits.push({ file: "package.json", line: 0, kind: `a mail or message library (${name})` });
      }
    } catch {
      hits.push({ file: "package.json", line: 0, kind: "package.json could not be read" });
    }
  }
  return hits;
}
