/**
 * M. Never let the tool contact anyone, never build in one city or one firm, and never put a key or a
 * private note in the repository.
 *
 * These are facts about the code, not about the database. The closest honest automated tests are
 * scans of the files git would commit (tracked files plus new files git does not ignore).
 * The place and firm names looked for are read from the local database, never written here, so this
 * file itself names no place and no firm.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { db, must } from "@/lib/db";
import { APP_ROOT } from "./helpers";

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: APP_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const listed = git("ls-files", "--cached", "--others", "--exclude-standard")
  .split("\n")
  .filter(Boolean);
const TEXT = /\.(ts|tsx|js|jsx|mjs|cjs|css|json|md|sql|html|txt|sh|yml|yaml|toml)$|^\.[a-z.]+$/i;
const files = listed
  .filter((f) => !f.startsWith(".yarn/") && f !== "yarn.lock" && TEXT.test(f))
  .filter(
    (f) => existsSync(path.join(APP_ROOT, f)) && statSync(path.join(APP_ROOT, f)).size < 2_000_000,
  )
  .map((file) => ({ file, text: readFileSync(path.join(APP_ROOT, file), "utf8") }));
const code = files.filter((f) => /^(src|scripts)\//.test(f.file) && !/\.test\.tsx?$/.test(f.file));
const where = (re: RegExp, among = files) =>
  among.flatMap((f) =>
    f.text.split("\n").flatMap((line, i) => (re.test(line) ? [`${f.file}:${i + 1}`] : [])),
  );

describe("M. nothing in the tool can phone, email or message anyone", () => {
  it("no link that starts a call, an email or a message", () => {
    // src/lib/checks/scan.ts is the tool's own check and lists these words in order to look for them.
    const hits = where(
      /["'`](tel|mailto|sms|whatsapp|callto|skype|facetime):|wa\.me\/|api\.whatsapp\.com/i,
      code,
    ).filter((h) => !h.startsWith("src/lib/checks/scan.ts"));
    expect(hits).toEqual([]);
  });

  it("no library that sends mail, texts or makes calls is installed", () => {
    const pkg = JSON.parse(readFileSync(path.join(APP_ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(
      names.filter((n) =>
        /twilio|nodemailer|sendgrid|resend|postmark|mailgun|mailchimp|vonage|nexmo|plivo|messagebird|telnyx|aws-sdk\/client-ses|ses|smtp|imap|sip\b|webrtc|slack|telegram|whatsapp/i.test(
          n,
        ),
      ),
    ).toEqual([]);
  });

  it("the code talks only to the known services", () => {
    const allowed = new Set([
      "api.company-information.service.gov.uk",
      "find-and-update.company-information.service.gov.uk", // Companies House
      "places.googleapis.com",
      "www.google.com", // Google listing lookup, and plain links to Google Maps and Google search
      "openrouter.ai", // the model that reads websites
      "eu.i.posthog.com", // product analytics
      "api.postcodes.io",
      "postcodes.io", // public postcode lookup
      "capzy.com", // a link in the script text
      "host.docker.internal", // this machine, seen from the local job runner in Docker (scripts/worker-dev.sh)
    ]);
    const hosts = new Set(
      code.flatMap((f) =>
        [...f.text.matchAll(/https?:\/\/([a-zA-Z0-9.-]+\.[a-z]{2,})/g)].map((m) =>
          m[1].toLowerCase(),
        ),
      ),
    );
    const unknown = [...hosts].filter(
      (h) =>
        !allowed.has(h) &&
        !/\.(example|test|invalid)$/.test(h) &&
        !/^(developers\.google\.com|developer-specs\.company-information\.service\.gov\.uk|resources\.companieshouse\.gov\.uk|www\.accaglobal\.com|nextjs\.org|vercel\.com|github\.com|www\.w3\.org)$/.test(
          h,
        ),
    );
    expect(unknown).toEqual([]);
  });
});

describe("M. no city, postcode or real firm is built in", () => {
  const isMadeUp = (s: string) => /zz|made-up|test|audit|example/i.test(s);

  it("no place that was ever searched is named in the code, the tests, the scripts or the migrations", async () => {
    const runs = must(await db().from("search_run").select("city_label").limit(1000)) as {
      city_label: string;
    }[];
    const places = [
      ...new Set(runs.map((r) => r.city_label.trim()).filter((p) => p.length >= 3 && !isMadeUp(p))),
    ];
    const hits = places.flatMap((p) =>
      where(
        new RegExp(`(^|[^\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "iu"),
      ),
    );
    expect(hits).toEqual([]);
  });

  it("no firm on a real list, and no postcode of one, is named anywhere in the repository", async () => {
    // Every saved firm, on a list or not: a name found by a search must not end up in a test either.
    const firms: { id: string; name: string; company_number: string | null }[] = [];
    for (let from = 0; ; from += 1000) {
      const page = must(
        await db()
          .from("firm")
          .select("id, name, company_number")
          .not("company_number", "is", null)
          .order("id")
          .range(from, from + 999),
      ) as typeof firms;
      firms.push(...page);
      if (page.length < 1000) break;
    }
    const members = must(
      await db().from("group_member").select("firm_id").eq("is_demo", false).limit(1000),
    ) as { firm_id: string }[];
    const ids = [...new Set(members.map((m) => m.firm_id))];
    const offices: { postcode: string }[] = [];
    for (let i = 0; i < ids.length; i += 50)
      offices.push(
        ...(must(
          await db()
            .from("firm_office")
            .select("postcode")
            .in("firm_id", ids.slice(i, i + 50))
            .eq("source", "companies_house"),
        ) as { postcode: string }[]),
      );
    // Only firms with a number in a real registry format count. Rows left by other tests use made-up prefixes.
    const real = firms.filter(
      (f) => /^(\d{8}|(SC|NI|OC|SO|NC)\d{6})$/.test(f.company_number ?? "") && !isMadeUp(f.name),
    );
    const needles = [
      ...real.flatMap((f) => [f.name, f.company_number ?? ""]),
      ...offices
        .map((o) => o.postcode)
        .filter((p) => /^[A-Z]{1,2}\d/.test(p) && !/^(ZZ|ZY|QQ)/.test(p)),
    ].filter((n) => n.length >= 6);
    const all = files.map((f) => f.text.toLowerCase()).join("\n");
    // The count only: a failure must not print a real name into a log.
    expect(needles.filter((n) => all.includes(n.toLowerCase())).length).toBe(0);
  });

  it("every postcode written in the repository is a made-up one", () => {
    // A postcode is real only if its first letters are one of the country's postcode areas (the whole
    // list, so no place is singled out). Anything else (ZZ1 ..., QQ9 ..., TT1 ...) is made-up. The
    // pattern example used in comments is allowed by its exact text.
    const areas = new Set(
      (
        "AB AL B BA BB BD BH BL BN BR BS BT CA CB CF CH CM CO CR CT CV CW DA DD DE DG DH DL DN DT DY E EC EH EN EX " +
        "FK FY G GL GU GY HA HD HG HP HR HS HU HX IG IM IP IV JE KA KT KW KY L LA LD LE LL LN LS LU M ME MK ML N NE " +
        "NG NN NP NR NW OL OX PA PE PH PL PO PR RG RH RM S SA SE SG SK SL SM SN SO SP SR SS ST SY SW TA TD TF TN TQ " +
        "TR TS TW UB W WA WC WD WF WN WR WS WV YO ZE"
      ).split(" "),
    );
    const example = ["AB1", "2CD"].join(" ");
    const hits = files.flatMap((f) =>
      f.text
        .split("\n")
        .flatMap((line, i) =>
          [...line.replaceAll(example, "").matchAll(/\b([A-Z]{1,2})\d[A-Z\d]? \d[A-Z]{2}\b/g)].some(
            (m) => areas.has(m[1]),
          )
            ? [`${f.file}:${i + 1}`]
            : [],
        ),
    );
    expect(hits).toEqual([]);
  });
});

describe("M. no key and no private note in the repository", () => {
  it("git ignores every .env file except the empty example, and none is tracked or staged", () => {
    const ignore = readFileSync(path.join(APP_ROOT, ".gitignore"), "utf8");
    expect(ignore).toMatch(/^\.env\*$/m);
    expect(listed.filter((f) => /(^|\/)\.env/.test(f))).toEqual([".env.example"]);
    expect(
      git("ls-files", "--cached")
        .split("\n")
        .filter((f) => /(^|\/)\.env/.test(f)),
    ).toEqual([".env.example"]);
    expect(
      git("check-ignore", ".env.development", ".env.production", ".env.local")
        .split("\n")
        .filter(Boolean),
    ).toHaveLength(3);
  });

  it("the example file holds names only, no secret values", () => {
    const filled = readFileSync(path.join(APP_ROOT, ".env.example"), "utf8")
      .split("\n")
      .filter((l) => /^[A-Z_]+=.+/.test(l))
      .filter((l) => !/^NEXT_PUBLIC_POSTHOG_HOST=https:\/\/eu\.i\.posthog\.com$/.test(l));
    expect(filled).toEqual([]);
  });

  it("no file git would commit contains something shaped like a key", () => {
    const shapes =
      /sk-or-v1-[a-f0-9]{20}|sk-ant-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30}|phc_[A-Za-z0-9]{30}|sb_secret_[A-Za-z0-9_-]{20}|eyJhbGciOi[A-Za-z0-9_-]{20}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
    expect(where(shapes)).toEqual([]);
  });

  it("the values of the local keys appear in no file git would commit", () => {
    const env = path.join(APP_ROOT, ".env.development");
    if (!existsSync(env)) return;
    const secrets = readFileSync(env, "utf8")
      .split("\n")
      .map((l) => l.match(/^([A-Z_]+)=(.+)$/))
      .filter(
        (m): m is RegExpMatchArray =>
          !!m && /KEY|SECRET|PASSWORD/.test(m[1]) && m[2].trim().length >= 8,
      )
      .map((m) => ({ name: m[1], value: m[2].trim().replace(/^["']|["']$/g, "") }));
    const leaked = secrets
      .filter((s) => files.some((f) => f.text.includes(s.value)))
      .map((s) => s.name); // names only, never the value
    expect(leaked).toEqual([]);
  });

  it("the private notes and the brief are not in the repository", () => {
    expect(listed.filter((f) => /^notes\/|BRIEF|design-method$/i.test(f))).toEqual([]);
    expect(existsSync(path.join(APP_ROOT, "notes"))).toBe(false);
  });
});
