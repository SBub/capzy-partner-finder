# Chore: Firm page: remove the unused "Follow-up message" tab

## Metadata

issue_number: `3`
adw_id: `8a124d37`
issue_json: `{"number":3,"title":"Firm page: remove the unused \"Follow-up message\" tab","body":"## Problem\n\nThe firm page has four tabs: Call, Prep, Follow-up message and History. The \"Follow-up message\" tab is not used in the sales flow: the tool contacts nobody, a salesperson records the result on the call page, and nothing sends or tracks a message.\n\n## Expected\n\n- The firm page has three tabs: Call, Prep, History.\n- The follow-up template and the code that only serves this tab are removed (component, query, texts, tests), not just hidden.\n- An old link with `?tab=follow-up` (or its alias) opens the Call tab.\n- The README and the checks page no longer mention a follow-up message, if they do.\n\n## Acceptance criteria\n\n- No \"Follow-up message\" tab on the firm page.\n- No unused code left behind: lint, typecheck and the unused-code scan stay clean.\n- Tests for the tabs are updated."}`

## Chore Description

The firm page (`/firms/<firmId>`) shows four tabs: Call, Prep, Follow-up message and History. Remove
the third one together with everything that exists only for it, so that the page has Call, Prep and
History.

What the code looks like today, checked while planning:

- The tab's real id is `message`, and it has no alias. `follow-up` was never an id. Both must open
  Call. `activeTabId` in `src/components/tabs-keys.ts` already falls back to the first tab for an
  unknown name, so removing the tab is enough: add no alias and no redirect.
- The message is not a query of its own. It is the field `firstMessage` of the call sheet, built by
  `firstMessage()` in `src/lib/playbook/sheet.ts`. The call sheet stays: Call, Prep and the simulator
  use its other fields.
- `firstMessage()` is the only user of `timingAsk()`, which is the only user of `monthName()` and
  `BUSY_MONTH`. It is also the only reason `buildCallSheet()` takes a date (`now`).
- `openGaps()` in `src/components/fill.ts` is used only by this tab. `fillPlaceholders()` and
  `piecesToText()` are also used by the script and the simulator, so they stay.
- The analytics event `first_message_copied` and its property `edited` are sent only by this tab.
- The README mentions the tab only through that event, and through the number of events (16).
- The checks page (`src/app/(app)/checks/page.tsx`, `src/components/ChecksRunner.tsx`,
  `src/lib/checks/`) does not mention a follow-up message: nothing to change there.

There is no database, migration or script change.

## Relevant Files

Use these files to resolve the chore:

- `README.md`: "What PostHog measures" gives the number of events and lists `first_message_copied`.
- `AGENTS.md`, `docs/ci.md`: conventions and the gate. Read only, no change.
- `src/app/(app)/firms/[firmId]/page.tsx`: defines the tabs and prepares the message.
- `src/components/CopyButton.tsx`: holds the `FirstMessage` component, next to two buttons that stay.
- `src/components/fill.ts`: holds `openGaps` and a comment that names the follow-up message.
- `src/components/Skeleton.tsx`: `FirmPageSkeleton` draws four grey tab names, one per tab.
- `src/lib/playbook/sheet.ts`: the template, its timing sentence and `buildCallSheet`.
- `src/lib/playbook/index.ts`, `src/lib/learning/simulate.ts`: the two callers of `buildCallSheet`.
- `src/lib/contracts.ts`: the `CallSheet` type with the field `firstMessage`.
- `src/lib/analytics/events.ts`: the event, its place in `EVENT_NAMES` and the property `edited`.
- `src/components/tabs-keys.ts`, `src/components/Tabs.tsx`: the fallback to the first tab. Read only,
  no change.
- `src/lib/playbook/sheet.test.ts` (unit) and `src/lib/playbook/playbook.test.ts` (database): tests
  of the template, of the timing sentence and of `buildCallSheet`.
- `src/lib/analytics/events.test.ts` (unit): the fixed list of events and the use of `edited`.
- `tests/fill.test.ts`, `tests/tabs-keys.test.ts` (unit): the gaps, and a sample row of four tabs.
- `tests/audit/k-analytics-without-people.test.ts` (database project): an exception made only for the
  `edited: text !== initial` value of this tab.

### New Files

- `tests/firm-page-tabs.test.ts`: renders the real firm page and checks its tabs and old links.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the test of the firm page's tabs, and see it fail

- Create `tests/firm-page-tabs.test.ts` with this content. It was run against the current code while
  planning: 2 of its 6 cases fail (the list of tabs, and `?tab=message`), and it passes ESLint,
  Prettier and TypeScript.

```ts
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FirmPageData } from "@/lib/queries/firms";

const FIRM = "11111111-1111-4111-8111-111111111111";
let query = "";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  useSearchParams: () => new URLSearchParams(query),
  usePathname: () => `/firms/${FIRM}`,
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));
vi.mock("@/lib/auth/server", () => ({ requireActor: async () => ({ displayName: "TEST Alex" }) }));
vi.mock("@/lib/actions/calls", () => ({
  recordResultAction: async () => ({}),
  reportWrongAction: async () => ({}),
  startCallAction: async () => ({}),
  setRecordingAction: async () => ({ ok: true }),
}));
vi.mock("@/lib/search", () => ({ practicePlaceId: async () => null }));
vi.mock("@/lib/queries/practice", () => ({ getPracticeState: async () => null }));
// The call sheet is an extra on this page: without it the facts and the tabs are still shown.
vi.mock("@/lib/playbook", () => ({
  ensureSeed: async () => {
    throw new Error("TEST no call sheet");
  },
}));
vi.mock("@/lib/queries/firms", () => ({
  getFirmPage: async () =>
    ({
      firm: {
        id: FIRM,
        name: "TEST Made-up Accountants",
        companyNumber: "TEST0001",
        sizeLabel: "solo",
        callLabel: "not_checked",
        googlePlaceId: null,
      },
      website: null,
      status: { raw: "new", statusKey: "new", statusText: "New", detail: "New" },
      places: [],
      facts: [],
      possibleDuplicates: [],
      listPlace: null,
      samePracticeAs: null,
      openCall: null,
      history: [],
    }) as unknown as FirmPageData,
}));

const { default: FirmPage } = await import("@/app/(app)/firms/[firmId]/page");

async function tabs(address: string) {
  query = address;
  const { prelude } = await prerender(
    createElement(FirmPage, { params: Promise.resolve({ firmId: FIRM }) }),
  );
  const html = await new Response(prelude).text();
  return [...html.matchAll(/<button[^>]*role="tab"[^>]*>([^<]*)/g)].map(([tag, label]) => ({
    label,
    selected: tag.includes('aria-selected="true"'),
  }));
}

describe("the tabs of the firm page", () => {
  beforeEach(() => {
    query = "";
  });

  it("are Call, Prep and History, with Call open", async () => {
    expect(await tabs("")).toEqual([
      { label: "Call", selected: true },
      { label: "Prep", selected: false },
      { label: "History", selected: false },
    ]);
  });

  it.each(["message", "follow-up"])("an old link to ?tab=%s opens Call", async (old) => {
    const shown = await tabs(`tab=${old}`);
    expect(shown.filter((tab) => tab.selected).map((tab) => tab.label)).toEqual(["Call"]);
  });

  it.each([
    ["prep", "Prep"],
    ["evidence", "Prep"],
    ["history", "History"],
  ])("a link to ?tab=%s still opens %s", async (id, label) => {
    const shown = await tabs(`tab=${id}`);
    expect(shown.filter((tab) => tab.selected).map((tab) => tab.label)).toEqual([label]);
  });
});
```

- Run `yarn test:unit tests/firm-page-tabs.test.ts` and confirm that exactly those two cases fail.

### 2. Remove the tab from the firm page

In `src/app/(app)/firms/[firmId]/page.tsx`:

- Delete the whole tab object with `id: "message"`.
- Delete the line `const message = sheet ? fillPlaceholders(sheet.firstMessage, fill) : [];`.
- Change the comment above `const fill` to
  `// The gaps of the script, filled with what we know.` Keep `fill`: the script uses it.
- Imports: drop `FirstMessage` from `@/components/CopyButton`. From `@/components/fill` keep only the
  type: `import type { Fill } from "@/components/fill";`. Keep `h2` and `card`: History uses them.

In `src/components/Skeleton.tsx`, `FirmPageSkeleton`:

- Delete the third grey tab name, `<Skeleton className="h-4 w-32" />`, so that three remain.

### 3. Remove the component and the gap helper

- `src/components/CopyButton.tsx`: delete `FirstMessage` and its comment. Import only `useState` from
  `react` and only `btn` from `./ui`. Keep `copy`, `useCopied`, `CopyScriptButton` and
  `CopyPhoneButton`. Keep `label` and `textarea` in `ui.ts`: other components use them.
- `src/components/fill.ts`: delete `openGaps` and its comment. In the top comment write "the script
  leaves open" in place of "the script and the follow-up message leave open". In the comment of
  `piecesToText` write "Plain text for copying." because nothing is edited any more.
- Keep `[your name]` in `PLACEHOLDER` and `slot`: a sales lead can write their own script wording,
  and the page shows this gap to them as "your name".

### 4. Remove the template from the call sheet

- `src/lib/playbook/sheet.ts`:
  - Delete `firstMessage()`, `timingAsk()`, `monthName()` and `BUSY_MONTH`, with their comments.
  - In `buildCallSheet()` delete the `firstMessage` field and the parameter `now`. The new signature
    is `(firm, facts, script, scriptVersion?)`. Its comment becomes "Pure: same rows give the same
    sheet."
  - In the comment of `firstNameOf` write "the script keeps" in place of "the message keeps".
  - Keep `sectorWords`, `SECTOR_PHRASE`, `leadingSector`, `helpsRaiseFinance` and `firstNameOf`: the
    opening reason, the tag and the pages use them.
- `src/lib/contracts.ts`: delete `firstMessage` and its comment from `CallSheet`.
- `src/lib/playbook/index.ts`: remove the `new Date()` argument from the `buildCallSheet` call.
- `src/lib/learning/simulate.ts`: remove the `new Date(call.started_at)` argument from the
  `buildCallSheet` call. Keep `started_at` in the query: `occurred_at` uses it.

### 5. Remove the analytics event

- `src/lib/analytics/events.ts`: delete `first_message_copied` from `AnalyticsEvents` and from
  `EVENT_NAMES`, and `"edited"` from `ALLOWED_PROPS`.
- Leave `proposal.decision?.edited` in `src/lib/actions/learning.ts` alone: it is a field of a script
  suggestion, not this property.

### 6. Update the existing tests

- `src/lib/analytics/events.test.ts`: delete `first_message_copied: true` from the record of every
  event, and `edited: false` from both the input and the expected value of the `cleanProps` case that
  has it. `is_demo: true` still covers yes/no values there.
- `src/lib/playbook/sheet.test.ts`:
  - Delete the blocks "the ask for time" and "the first message to edit and send by hand".
  - In "the whole call sheet" delete the two `sheet.firstMessage` assertions and the `MARCH`
    arguments, and rename the first case to "... and is the same for the same facts".
  - Delete the constant `MARCH` and the imports `firstMessage`, `timingAsk` and `SectorId`.
- `src/lib/playbook/playbook.test.ts`:
  - Delete the case "asks for February when today is in January, whatever the year" and the case
    "leads with trust and the own-brand page, commission second". Rename their block from "message,
    timing and professional body" to "professional body, question and whole sheet".
  - Delete the remaining `sheet.firstMessage` assertions (in "names the leading sector at the office
    address ..." and in "opens with that, carries a tag, ...").
  - Remove the date argument from every `buildCallSheet` call, and the imports `firstMessage` and
    `timingAsk`. TypeScript reports any call that was missed.
- `tests/fill.test.ts`:
  - Rename the block to "filling the gaps in the script". Delete the `openGaps` import.
  - Keep each case. Where it called `openGaps`, check the gap pieces instead, for example
    `expect(pieces.filter((piece) => piece.kind === "gap")).toEqual([{ kind: "gap", label: "their name" }, { kind: "gap", label: "reason for the call" }]);`
  - The case "lists an open gap once and leaves other brackets alone" becomes "leaves other brackets
    alone": keep its `piecesToText` assertion only.
  - Replace the multi-line `MESSAGE` sample with one script line that has both spellings, for example
    `"Hi [name], it's [me] from Capzy. Ask for [your name]."`, and adjust the expected text.
- `tests/tabs-keys.test.ts`: make the sample row match the page:
  `[{ id: "call" }, { id: "prep", aliases: ["evidence"] }, { id: "history" }]`. Use `evidence` in place
  of `facts`, add that `message` and `follow-up` give `call`, and use a count of 3 in the keyboard
  cases (Right from 2 goes to 0, Left from 0 goes to 2, End goes to 2).
- `tests/audit/k-analytics-without-people.test.ts`: delete the two comment lines about
  `text !== initial` and the `.replace(...)` that served only that value, and check `call.props`
  directly. This makes the check stricter.

### 7. Update the README

- In "What PostHog measures" write "a fixed list of 15 events" in place of 16.
- In the row "Do they use what the page prepares?" keep `phone_copied` and `script_copied`, and
  remove `first_message_copied`. Let `yarn format` realign the table.

### 8. Check that nothing is left

- Run the two searches in `Validation Commands`. The first may find only
  `tests/firm-page-tabs.test.ts` and `tests/tabs-keys.test.ts`, which name old links. The second must
  find nothing.

### 9. Run the validation commands

- Run `yarn format`, then every command in `Validation Commands`, in order. Fix the cause of any
  failure; never weaken a rule or a test.

## Test Coverage

- Unit, new `tests/firm-page-tabs.test.ts`: the real page shows exactly Call, Prep and History, and
  `?tab=message` and `?tab=follow-up` open Call. Nothing checks the page's own list of tabs today.
  It fails without this change. It also proves that `prep`, `evidence` and `history` links still work.
- Unit, `src/lib/analytics/events.test.ts`: the fixed list no longer has `first_message_copied`. It
  fails if the event stays in `EVENT_NAMES`.
- Unit, `tests/tabs-keys.test.ts` and `tests/fill.test.ts`: updated to the new row of tabs and to the
  helpers that remain. They protect behaviour that does not change.
- The tests of the template, the timing sentence and `openGaps` are deleted with their code.
- pgTAP: none needed, `supabase/` is not touched. E2E: the project has none.
- Review screenshots: `/firms/<firmId>` (Call tab), `/firms/<firmId>?tab=history` and
  `/firms/<firmId>?tab=message` (must show Call), each at 1920x1080 and 375x667. Look only, press
  nothing that writes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `git grep -niE "follow-?up|first_?message" -- src tests README.md docs`: finds leftovers. Only the
  two test files named in step 8 may appear.
- `git grep -nE "openGaps|timingAsk|monthName|BUSY_MONTH" -- src tests`: finds leftovers of the
  helpers. No output is the pass, and `git grep` then exits with 1.
- `yarn check:em-dash`: no em-dash in any file.
- `yarn lint`: ESLint.
- `yarn format:check`: Prettier, this plan included.
- `yarn typecheck`: proves that no caller still uses a removed field, event or parameter.
- `yarn tsc --noEmit --noUnusedLocals --noUnusedParameters`: the project has no unused-code scan, so
  this is the nearest check for unused imports, locals and parameters. It is clean before the change.
- `yarn test:unit`: the unit tests, with the new one.
- `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=placeholder-not-a-key APP_PASSWORD=placeholder-not-a-password SESSION_SECRET=placeholder-session-secret-of-32-chars WEBHOOK_SECRET=placeholder-not-a-secret NEXT_TELEMETRY_DISABLED=1 yarn build`:
  the production build with placeholder values.
- `yarn test:db`: the database tests. Needed because `playbook.test.ts`, the learning tests and audit
  K run only here. It uses the shared local database with made-up rows and cleans up after itself.

## Notes

- The issue asks for a clean "unused-code scan". `docs/ci.md` lists a dead-code check under "Not done
  yet". Adding such a tool is outside this chore. TypeScript does not report unused exports, so the
  two searches cover the exports removed here.
- `CallSheet.goodQuestion` is also shown on no page, but it never belonged to this tab. Leave it, and
  raise it separately if it should go.
- Past `first_message_copied` events stay in PostHog. A chart built on them will stop growing.
- Keep the sentence "never sends a message" on the "How we chose" page: it is still true and is not
  about this tab.
- Suggested commit: `chore: remove the unused follow-up message tab from the firm page`, with no
  trailer.
