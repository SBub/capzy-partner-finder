# Capzy partner finder

An internal tool for Capzy's sales team. For any UK city it finds the accountancy firms worth
calling first, shows a salesperson what to say on the call, records what happened, and learns
from the calls which wording of the script works.

It was built as a paid trial task. The brief: find the 20 accountancy firms in one city that
Capzy should talk to first, and help the team start a conversation with each one. Three rules:
contact nobody, everything shown must be true, and it must work for another city.

## Who it is for and what problem it solves

| Who                | Their problem                                                                                                      | What the tool does                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A salesperson**  | Does not know which of several hundred local accountants to call, who to ask for, or what to say.                  | A list of 20 firms they can phone today, each with a phone number, the person to ask for, one reason for the call and a script.                        |
| **The sales lead** | Cannot tell whether the list and the script are any good, or whether two people are calling the same practice.     | One call per practice enforced by the database, every status change kept, and a suggestion with evidence when the same doubt keeps coming up on calls. |
| **Capzy**          | Accountants are a channel to small businesses that need finance, but partners have to be found one city at a time. | The city is typed in, never written in the code. A second city needs no code change.                                                                   |

## Assumptions

The brief left these open, so I assumed them. The rest of the system follows from them.

| Assumption                                                                                | What it led to                                                                                                                                |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| The sales team works by phone, a few people at the same time.                             | A firm is in the 20 only if there is a number to call. Two people can never hold the same firm.                                               |
| A good partner is a practice with many small-business clients in the sectors Capzy funds. | Firms are ranked by an estimate of such clients, taken from the companies registered at the firm's address.                                   |
| The team calls a practice, not a legal company.                                           | Companies at one address with a shared director are one practice: one call, one status.                                                       |
| "Everything is true" means every fact can be traced.                                      | Each fact has a source, each quote is checked against the saved page, and what is unknown is shown as unknown and asked on the call.          |
| "Don't contact anyone" covers the tool itself.                                            | The tool cannot phone or email. Every call in the prototype is simulated.                                                                     |
| The first calls teach what to say on the next ones.                                       | Calls are analysed, repeated doubts become script suggestions, and a sales lead approves each change and promotes the approved ones together. |

## What it does

1. **Finds the firms.** Companies House gives every active company registered as accounting,
   bookkeeping or tax advice in and around the city. Google Places adds practices that are not
   companies.
2. **Estimates each firm's clients.** Many accountants act as the registered office of their
   clients. The tool counts the active companies registered at the firm's address, by sector.
   It is labelled an estimate everywhere, and it is not a score.
3. **Finds and reads the firm's own website.** A web search proposes sites. A site is accepted
   only when its own pages prove it: the company number, or the registered postcode with the
   name, or the full registered name. An AI model then answers fixed questions from the saved
   pages (is it a practice, which sectors, professional body, team size, phone number, does it
   help clients raise finance, is it a lender or broker). Every answer needs an exact quote,
   and code checks the quote is in the saved page.
4. **Picks the 20 by rules.** Rules decide who is in and in which order. The AI never does.
   See "How we chose" in the app, which prints the rules in use.
5. **Prepares the call.** Phone number, who to ask for, why this firm, the script with the
   firm's details filled in, likely doubts with answers, and a "Prep" tab with every fact next
   to its source, date and quote. For a firm on a list whose website was read, step 1 of the script
   says an opening line in place of the general reason for the call: one sentence that repeats
   what the firm's own website says, and a question about a funding situation typical for the
   kind of client it names. The exact quote and a link to its page are shown under the step.
6. **Records the call.** A reserved call, a result, a status and a history row. A firm that
   did not answer cannot be called again the same day. "Do not contact" is permanent.
7. **Learns from calls.** A transcript arrives on a signed webhook. An AI model lists the
   doubts the accountant raised, each with an exact quote that code verifies. When the same
   doubt repeats and the script does not answer it, one suggestion goes to the sales lead, who
   approves or rejects it. Approving changes nothing in use, and can be withdrawn until it is
   promoted. Promoting puts all approved suggestions into one new script version. It needs every
   suggestion approved or rejected: one that appears or is withdrawn in the meantime blocks it.

### What is real and what is simulated

| Real                                                                                                             | Simulated                                                                           |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| The firms, their facts, sources and quotes                                                                       | The call itself: nobody is phoned                                                   |
| The rules, the list, the statuses and the call rules                                                             | The accountant in the conversation: a made-up character, never a real person's name |
| The webhook, the AI analysis, the quote checks, the suggestion, the approval, the promotion, the script versions | The improvement seen in version 2, which follows a stated rule of the simulator     |

The simulation proves the pipeline, not the insight. Real insight needs real calls.

## Requirements and whether the system meets them

| Kind                | Requirement                                             | Met?                    | Evidence                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rule from the brief | Nobody is contacted                                     | Yes                     | No code path can phone, email or message. Phone numbers are plain text, with no button or link on them. A source scan is one of the checks.                                                                                                                                                                                                  |
| Rule from the brief | Everything shown is true                                | Yes, with stated limits | Each fact carries its source, date and, for website facts, a quote that code found in the saved page. Estimates are labelled. Limits are listed under "Trade-offs".                                                                                                                                                                          |
| Rule from the brief | The opening line says only what the firm's website says | Yes, with stated limits | The line is saved as a website fact, so the database refuses a quote that is not an exact piece of the firm's saved page. Code refuses a sentence with a word, number or name that is not in the quote. The question is general knowledge about a sector, written by us, and says nothing about the firm. The quote is shown under the line. |
| Rule from the brief | Works for another city                                  | Yes                     | No city, postcode or firm name in the code (a check scans for it). A second city was searched with no code change.                                                                                                                                                                                                                           |
| Hard guarantee      | Two people cannot hold the same firm                    | Yes                     | Starting a call is one database function that takes a lock and a lease with an expiry. Tested with calls started at the same moment.                                                                                                                                                                                                         |
| Hard guarantee      | One practice, one call                                  | Yes                     | Companies at one address with a shared director carry one practice key. The call in progress, the same-day rule, "do not contact" and an existing result apply to all of them, in the database.                                                                                                                                              |
| Hard guarantee      | "Do not contact" survives everything                    | Yes                     | A separate table with no link to the firm row that can be neither changed nor deleted, checked when a list is picked and when a call starts.                                                                                                                                                                                                 |
| Hard guarantee      | The day-one records are never rewritten                 | Yes                     | Profile at first contact, status history, script version on the call and the call result are append-only.                                                                                                                                                                                                                                    |
| Hard guarantee      | The AI never decides the order                          | Yes                     | Order is the client estimate, then sectors named, then id. AI answers are inputs with quotes; which ones can change who is in the list is stated under "Trade-offs".                                                                                                                                                                         |
| Soft target         | Nobody waits for a search                               | Yes                     | A search runs in the background in small resumable steps. Pages read only saved data.                                                                                                                                                                                                                                                        |
| Soft target         | A list of 20 a salesperson can phone today              | Yes                     | A firm takes a place only with a phone number, from its own website or its Google Maps listing. The others are listed under "Number needed".                                                                                                                                                                                                 |
| Scale               | Under 1,000 firms per city                              | Measured                | First city: 884 firms in the pool, 676 from Companies House, 331 map listings.                                                                                                                                                                                                                                                               |
| Speed               | First full search of a city                             | About 50 minutes        | Bound by outside rate limits and slow websites, not by the database. A repeat search does only what is new, in a few minutes.                                                                                                                                                                                                                |
| Speed               | The Firms page opens without a long wait                | Yes, measured locally   | Targets: rows under 1.5 s, "Number needed" under 2 s. With 200 ms added to every request (a stand-in, not a production measurement), two cities: rows 1.1 s and 0.9 s; "Number needed" 0.3 s and 0.4 s, before 15 s and 26 s. The pool is one read instead of one per 100 firms.                                                             |

An independent audit of these guarantees, with one database test per guarantee, is in
`tests/audit/`.

## Product decisions

| Decision                                | Choice                                                                                                                                                                                                      | Trade-off                                                                                                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What makes a firm a good partner        | Many active companies at its address in Capzy's sectors, a sole accountant or a small team, and not a lender or broker itself.                                                                              | Firms that do not register clients at their own address have no estimate and come later.                                                                  |
| Score or rules                          | Rules, printed in the app, versioned. No score.                                                                                                                                                             | A score would look more precise than the data is. With real results the rules can become one.                                                             |
| Missing information                     | Not a reason to leave a firm out. What we could not find becomes a "Find out" step in the script.                                                                                                           | Some calls start with less to say.                                                                                                                        |
| Missing phone number                    | The one exception: no number, no place in the 20. The firm goes to "Number needed".                                                                                                                         | A strong firm can sit outside the list until a person finds its number.                                                                                   |
| Larger firms                            | Kept and labelled, with a note to ask for the advisory partner. From list rules version 4 the place itself is saved as "larger firm"; the database refuses a list that saves one as a small team.           | They take team places that could go to small teams.                                                                                                       |
| Nearby towns                            | Kept: the city box is widened by 8 km.                                                                                                                                                                      | Some firms belong to a neighbouring city too. A firm found from two cities is still one record.                                                           |
| A firm that helps clients raise finance | Stays in, tagged, and the opening line uses it. Only lenders and brokers are left out.                                                                                                                      | This is the AI's weakest judgment; the tag and quote are shown so a person can overrule it.                                                               |
| The unit of contact                     | The practice, not the legal company. Website and phone belong to the practice.                                                                                                                              | A wrong "same practice" would hide a firm; the rule needs a shared address and a shared person.                                                           |
| What a salesperson sees                 | The Call tab shows only what is scanned during a call. Proof is one click away in Prep.                                                                                                                     | Sources are not in view by default.                                                                                                                       |
| Learning                                | The AI suggests, a sales lead approves each change, and once every suggestion is decided promotes the approved ones together as one script version.                                                         | Slower than automatic changes, but every change has an owner and a reason. The comparison of two versions shows the effect of the set, not of one change. |
| A firm with no usable quote             | No opening line. A firm whose website was not read, or says nothing specific about its clients, shows the script as it is. An answer the checks refuse is asked for once more, then dropped.                | About a quarter of a list has no opening line. An invented one would break "everything shown is true".                                                    |
| The question in an opening line         | Written by code from a table of about twenty kinds of client, each with a typical funding situation ("has to buy materials before the customer pays"). The model only chooses which one the quote supports. | The questions are less free than a person's, but none can state an invented fact, and firms next to each other on a list get different ones.              |
| Step 1 for a firm with an opening line  | The greeting, one sentence on who Capzy is, then the opening line. The script's general "I'm calling because ..." sentence is left out for that firm.                                                       | Two versions of step 1 exist: a result per script version mixes firms with and without an opening line.                                                   |
| Who gets an opening line                | Only the firms on a list, written when the search that makes the list ends (and by `yarn opening-lines` for older lists). Not the several hundred firms of the pool.                                        | A firm gets its line when it reaches a list, not before. The cost stays at a few cents per list.                                                          |
| Sites that refuse automated readers     | Not read. Shown as "likely website, not read" for a person to open.                                                                                                                                         | Fewer firms have website facts than a person with a browser could collect.                                                                                |

## Product metrics

Each metric has a question, a source and an action. Business numbers are counted from the
database, never from analytics events. There is no real call data yet: these are definitions
ready to use, and the 20 firms of one list show a direction, not proof.

**Main number: funded clients per partner.** Everything else explains why it moves.

| Metric                                   | Question it answers                                            | Source                                                            | Status                       | What we do with it                                                         |
| ---------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------- |
| Funded clients per partner               | Which firms actually bring business?                           | Results per firm, typed in by hand or from Capzy's partner portal | Defined, no data yet         | Order of the list; later a real score.                                     |
| Joined, by firm type and by estimate     | Was the client estimate useful? Sole accountant or small team? | `firm_profile_snapshot`, `status_change`                          | Recorded from the first call | Keep, fix or drop the estimate; change the 10 and 10 split.                |
| Result by script version                 | Which script version works?                                    | `sales_call.script_version`, `sales_call.result`                  | Recorded                     | Keep or revert a script change.                                            |
| Doubts raised and not answered           | Which doubts stop people?                                      | Call analysis rows, with quotes                                   | Built                        | Answers, materials, Capzy's offer.                                         |
| Call time per partner                    | Where does sales time go?                                      | Call pressed and result saved, per attempt                        | Recorded                     | "Call time in the tool", all firms included, divided by firms that joined. |
| Firms with no phone number               | Is the list reachable?                                         | "Number needed" list                                              | Built                        | Whether another source of phone numbers is worth paying for.               |
| Website facts found per firm             | How much can we know before a call?                            | `fact`                                                            | Built                        | Where the search and the AI reading need work.                             |
| Suggestion approved, changed or rejected | Is the AI useful to the sales lead?                            | Proposal decisions                                                | Built                        | A rejected suggestion becomes an eval case.                                |
| How the tool is used                     | Do people trust the order, open sources, copy the script?      | PostHog, fixed event list                                         | Built                        | Product changes. Never used for business results.                          |
| "Something is wrong" reports             | How good is our data?                                          | Database and one event                                            | Built                        | Fix the matching or the reading.                                           |

### What PostHog measures

PostHog answers one question: how is the tool used? It receives a fixed list of 15 events and
nothing else. A property that is not on the allow list is dropped before sending.

| Question                                                  | Events                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Do people get to a list, and for which city?              | `city_searched`, `list_shown` (the city is sent as a code, never as typed text) |
| Do they trust the order, or jump around?                  | `firm_opened`, with the firm's place in the list                                |
| Do they look at sources and likely doubts before calling? | `source_link_opened`, `doubt_opened`                                            |
| Do they use what the page prepares?                       | `script_copied` (also counts a copied opening line)                             |
| How many calls are started and finished?                  | `call_started`, `result_saved` (the result label and script version, no notes)  |
| Are results left unsaved?                                 | `notes_missing_shown`                                                           |
| How good is our data?                                     | `firm_reported_wrong`, with one of four fixed labels; `checks_run`              |
| Is the AI useful to the sales lead?                       | `suggestion_opened`, `suggestion_decided` (approved, changed or rejected)       |
| Is the simulation used?                                   | `list_simulated`                                                                |

Analytics is switched off when the app runs on a developer's machine, so testing never mixes
with real use.

PostHog does not measure business results. Joined firms, results per script version and doubts
are counted from the database, because an analytics event can be lost or blocked and a database
row cannot.

Analytics rules: only our own ids, labels and numbers are sent. Never a name, phone number,
note, quote or transcript. Autocapture and session recording are off. Simulated, test and
example data are marked and not counted. It measures the product, not individual people.

## Architecture

```
              Salesperson / sales lead (browser)
                          |
                          v
        Next.js app (pages, server actions, password gate)
          |            |               |              |
          |            |               |              +--> PostHog (usage events only)
          |            |               |
          |            |               +--> POST /api/webhooks/transcript  <-- recording tool
          |            |                    (signed, stored once)              (simulated today)
          |            |
          |            |    Job runner (Inngest) --> /api/inngest, one step per request
          |            |      transcript analysis, suggestion check, sweeper every 2 minutes
          |            v
          |      Background search, in small resumable steps
          |        Companies House   firms, directors, owners, companies at an address
          |        Ordnance Survey   the city's bounding box
          |        Google Places     practices that are not companies; place id only is stored
          |        Web search        candidate websites, proven on the site itself
          |        Firm websites     read politely, robots.txt honoured
          |        AI model          fixed questions, answers with quotes
          v
   Postgres (Supabase): the only source of truth
     facts with sources | links between records | lists and rules versions
     statuses, history, calls | do not contact | script versions, transcripts, analysis
```

The webhook only stores. In the same transaction the database holds what is owed: a transcript
that is not analysed, or a script version whose suggestions need a check. An event then wakes the
job runner, which does the work in steps and repeats only a step that failed. The event carries
ids, never words from a call. The database decides who may do the work, so an event may be lost or
sent twice: every 2 minutes a sweeper sends whatever is still owed. "Run simulated calls" uses the
same path. The checks page shows how long the oldest item has waited; above 5 minutes the check
fails.

Pages read only the database. Outside services are called by the background search, with one
exception: the firm page asks Google for the practice's phone number live, in its own slot
with a 3 second limit, because Google's terms forbid storing it.

## Is it a distributed system? The decision

**Yes for the processes, no for the data.** The browser, the app, the search, Companies
House, Google, the web search, the firms' websites, the AI model and the recording tool are
separate programs talking over a network. Any of them can fail, be slow, answer twice or
answer late. One Postgres database holds everything, so the guarantees are transactions and
constraints in one place.

| What can go wrong                                                       | Technique                                                                                                                              | Where                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| A city search stops half-way, or is started twice                       | One running search per city, a lease with an expiry, progress saved after each page                                                    | `search_run`, `src/lib/search`        |
| Two sources describe one firm                                           | A link row between the two records, never an overwrite, so a wrong match can be undone                                                 | `firm_link`                           |
| A new search while someone is calling                                   | Search writes facts only. Statuses and calls live in their own tables and a search never touches them                                  | schema                                |
| Two people press Call                                                   | A lock per practice, then a lease with an expiry, in one database function                                                             | `start_call`                          |
| The browser is closed mid-call                                          | The lease expires; the open call is closed as "not recorded", never as a guessed result                                                | `start_call`, `record_result`         |
| A list is created twice                                                 | One list per city and sequence number, by a unique constraint                                                                          | `firm_group`                          |
| The AI invents a quote                                                  | Every quote must be an exact piece of the saved text, or the answer is dropped                                                         | `src/lib/extract`, `src/lib/learning` |
| A page or transcript contains instructions for the AI                   | The text is passed as data, the questions are fixed, the model has no tools, the output is validated                                   | same                                  |
| A transcript arrives twice, late, or for the wrong call                 | Signature check, each event id once, attached only to a call that agreed to recording                                                  | webhook route                         |
| A transcript is stored and its analysis never starts, or stops half-way | The stored row is the outbox: a sweeper sends it again, under a new event id after each attempt; three failures set it aside for Retry | `due_work`, `src/lib/background`      |
| A call is analysed and the check for suggestions is lost                | The analysis and the request for the check are saved in one transaction; a request during a check runs it once more                    | `suggestion_check`                    |
| The same recording arrives under two event ids                          | A hash of the call and its words, unique in the database: the second one is answered as a duplicate                                    | `receive_transcript`                  |
| An event is sent twice, or lost                                         | An event only wakes the worker; a claim with an expiry in the database lets one run work, and a finished one is never redone           | `claim_transcripts`                   |
| The worker is down                                                      | The webhook still stores and answers; the age of the oldest waiting item is on the checks page and in the log                          | `background_work_age`                 |
| Two promotions at once                                                  | Under one lock: base version, undecided suggestions, approved wordings are checked; one new version                                    | `promote_approved`                    |
| An outside service is down                                              | Pages read saved data; the search retries later and says what is missing                                                               | pages, `search_run`                   |
| "Do not contact" must survive everything                                | A separate table with no link to the firm row, never changed or deleted                                                                | `do_not_contact`                      |

## How quality is ensured

The development gate runs lint, formatting, types, unit tests and database tests, and
migrations are applied automatically on merge to main. Not done yet: staging, end-to-end
tests, an automated smoke test after deploy, and evals for the four AI calls. Evals matter
most, because today the AI's answers are checked by code for honesty, but their quality is
not measured.

| Layer                        | What it checks                                                                                                                                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit tests                   | The rules that pick the list, the name and postcode matching, the script assembly, the quote checks, the analytics filter.                                                                                                    |
| Database tests               | The guarantees in the table above, against a real local database, including calls started at the same moment.                                                                                                                 |
| Audit tests (`tests/audit/`) | One file per guarantee, written by an independent review. A gap is recorded as a test marked as an expected failure until it is fixed.                                                                                        |
| Checks page in the app       | Eleven checks a reviewer can run on the live list: every fact has a source, every quote is in its page, nobody on the list is "do not contact", nothing can phone or email, no city in the code, no background work is stuck. |
| CI                           | See `docs/ci.md` for each step and for what is not done.                                                                                                                                                                      |

## AI quality: what is checked and what is not

The tool makes four kinds of AI call, all through OpenRouter with a small, cheap model.

| Call                     | Checked by code today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Not measured                                                                                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading a firm's website | The quote is in the saved page. A phone number's digits are in its quote. A professional body is refused when the quote says "studying" or "trainee". "Lender or broker" needs a lending word in the quote.                                                                                                                                                                                                                                                                                               | How often the right answer is missed, and how stable an answer is between two readings. On the finance question three borderline firms changed answer between readings of the same pages. |
| Writing an opening line  | The model picks a quote, writes one sentence and names one funding situation from a table kept in the code. The quote is in the saved page (in code and again in the database). Every word of the sentence is in the quote or is a plain framing word; no number or name that the quote does not print; nothing said for Capzy. The question is written by code, from a situation the quote itself must name (a "construction" question needs a construction word in the quote). One retry, then no line. | Whether the sentence sounds natural, and whether the quote chosen is the best one on the site. A person read the lines of the first two lists.                                            |
| Analysing a call         | Each doubt's quote is in an accountant line of the transcript. No doubt, no suggestion. An instruction hidden in a transcript is ignored (tested with the real model).                                                                                                                                                                                                                                                                                                                                    | Whether all doubts are found, and whether "answered" is judged well.                                                                                                                      |
| Drafting a script change | Only approved Capzy answers may be used; a draft with a number or claim that is not in them is replaced by the approved text. A person approves.                                                                                                                                                                                                                                                                                                                                                          | Whether the wording is good.                                                                                                                                                              |

What an eval suite would be: a fixed set of made-up pages and transcripts with the right
answers written down, run before any change of prompt or model, with a release blocked when
a category gets worse. A suggestion the sales lead rejects becomes a new case.

## Trade-offs and known limits

- **A phone works, but it had a first pass only.** Every screen fits a phone-sized window
  (checked from 320 to 500 pixels wide) with no sideways scrolling of the page: the header
  folds into a menu button, the Firms filters open as one full-screen panel, and buttons and
  fields are finger-sized. The Firms table keeps all its columns and scrolls sideways inside
  its card, so the status is a swipe away, not on screen at once. On a phone the Filter panel
  lists the saved cities only; a search for a new city is started from the City box on a wide
  screen. Not done: a check on real phones (it was checked in a desktop browser set to phone
  and tablet sizes), the screens of a call in progress on a phone, and a phone layout for the
  long Prep tab. The design is still made for a desktop first.
- **The client estimate favours firms that register clients at their own address.** Others
  have no estimate. It is an estimate of companies at an address, not a count of clients.
- **Most firms are confirmed by Companies House alone.** Many firms' sites refuse automated
  readers, and many small practices have no site under their registered name. For those the
  script asks what we could not find.
- **A map listing under a different trading name is not matched** to the company, because the
  names differ. The firm then has no phone number from that listing.
- **Google's phone number is shown live and never stored**, so the "has a number" check is
  repeated when a list is picked.
- **AI answers that can change who is in the list:** "is not an accounting practice",
  "national chain" and "lender or broker" leave a firm out; sectors named break ties; team
  size sets the label. Each has a quote. None sets the order by itself.
- **Identity is a shared password plus a chosen name and role.** Enough to record who did
  what in a trial; not authentication.
- **Calls are simulated.** No recording tool is connected. The webhook's signature format is
  our own; a real tool needs a small adapter.
- **Every call is saved as simulated, by one server setting** (`CALLS_ARE_SIMULATED`, true
  unless set; the value false stops the server with "real calls are not built in this
  prototype"). A real "do not contact" record, the permanent one, is written only by a real
  call, so none is written today: a simulated "do not contact" is a label that a reset removes.
- **The number of accountants is an estimate when the website does not print it.** A count
  the reader made from a list of names is saved and shown as an estimate; facts read before
  this rule keep their old mark until the site is read again.
- **The limit on wrong passwords can be used to keep everyone out for a few minutes.** 10
  tries per address in 15 minutes, and 20 tries from all addresses together in 5 minutes.
  Someone who keeps sending wrong passwords from many addresses holds the second limit shut
  for as long as they keep going. That is the price of a single shared password.
- **Version 2 looking better is a property of the simulator**, by a stated rule, not evidence.
- **The sweeper runs in the same job runner as the worker.** When the runner itself is down,
  nothing is lost and nothing is swept: only the number on the checks page shows it, to a person
  who looks. Nobody is alerted.
- **The job runner keeps what each step returned.** That includes the AI's answer with its short
  quotes from the call, never the transcript. This is fine for made-up calls; before real ones
  the step results need encryption.
- **The call page asks every few seconds whether the analysis is ready.** It only reads; the
  result is not pushed to the page.
- **The search has no schedule.** The next one should start by itself when the uncalled firms
  run low.
- **Not built:** see "Future steps" below.

## Future steps

This is a solid prototype, not a production app. The first three are the next things to improve; the rest follow in the order I would do them:

| Step                                                                       | Why                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Responsive design, second pass                                             | Phones and tablets had a first pass: no screen scrolls sideways and the controls are finger-sized. Still to do: test on real phones, check the screens of a call in progress there, show the status in the Firms table without a sideways swipe, and start a search for a new city from a phone. |
| Instrumentation: logs, traces and timings                                  | Today a slow search step or a failed AI call is only visible in the hosting platform's raw logs; late background work also shows on the checks page, but nobody is alerted. Structured logs and traces would show where time and money go, per step and per AI call.                             |
| An error reporting tool                                                    | Errors are caught and shown to the person, but nobody is told. An error tracker (for example Sentry, or PostHog error tracking, since PostHog is already in the project) would group them, alert, and link each one to the release that caused it.                                               |
| Evals for the four AI calls                                                | Today the AI's answers are checked by code for honesty, but their quality is not measured.                                                                                                                                                                                                       |
| Prompts in a prompt management system (such as Braintrust or PostHog)      | Prompts are versioned, compared and evaluated without a deploy. Goes together with evals.                                                                                                                                                                                                        |
| Production gate: end-to-end tests and an automated smoke test after deploy | The development gate exists; nothing yet proves a release works on the live site.                                                                                                                                                                                                                |
| Staging environment                                                        | Migrations and data loads are tried somewhere that is not production.                                                                                                                                                                                                                            |
| Real calls through a telephony and transcript service                      | Every call in the prototype is simulated. A real call needs the webhook adapter for the chosen service, and only a real call writes a permanent "do not contact" record.                                                                                                                         |
| Reminders for reserved firms and call-backs                                | Today a reservation simply expires after an hour and a call-back date is only shown on the firm. The reminder goes to the salesperson, inside the tool.                                                                                                                                          |
| Script version history with preview and switching                          | Every version is already kept in the database; there is no screen to browse or switch them.                                                                                                                                                                                                      |
| Live own-brand preview page for the accountant                             | The script promises a page in the accountant's own brand; showing it during the call is a differentiator.                                                                                                                                                                                        |
| Background search and monthly refresh of facts                             | A search advances only while a page or the script drives it. The job runner that analyses the calls could drive it too, and start the next one when uncalled firms run low.                                                                                                                      |
| A person decides possible duplicates                                       | Pairs the tool is not sure about are listed, but nobody can yet mark them "same" or "different".                                                                                                                                                                                                 |

## How to run it

### Prerequisites

Node 24, Yarn 4 (Corepack), Docker, the Supabase CLI. Keys for Companies House, Google Places
and OpenRouter are needed only to search a city, not to open the app on saved data.

### Run it locally

```bash
corepack enable
yarn install
supabase start                    # local Postgres in Docker
supabase migration up             # apply the migrations
cp .env.example .env.development  # then fill in the values
yarn dev                          # http://localhost:3000
```

Sign in with the password from `APP_PASSWORD`, then choose a name and a role.

Transcripts are analysed by a job runner. Set `INNGEST_DEV=1` in `.env.development` and start it in
a second terminal; it runs in Docker and shows its runs at http://localhost:8288:

```bash
yarn worker:dev                   # with PORT=... when the app is not on 3000
```

Without it everything else works: transcripts are stored and wait until it is started.

### Search a city and pick its list

```bash
yarn tsx --env-file=.env.development scripts/search.ts "<city>"
yarn tsx --env-file=.env.development scripts/pick.ts "<city>" --dry-run --reasons
yarn tsx --env-file=.env.development scripts/pick.ts "<city>"
yarn tsx --env-file=.env.development scripts/checks.ts "<city>"
```

Opening lines are written at the end of a search driven from the app. For a list made before
that existed, or made by `scripts/pick.ts`:

```bash
yarn opening-lines --dry-run          # prints firm, quote, line and cost; saves nothing
yarn opening-lines --city "<city>"    # or no --city for every list; a firm with a line is skipped
yarn opening-lines --env .env.production   # another database: the env file decides
```

A search can also be started from the app: type a new city in the City box. It can be stopped
and started again at any point.

### Automated tests

```bash
yarn typecheck
yarn lint
yarn test:unit     # the unit tests; no database, no network
yarn test:coverage # the unit tests, with how much of the code they run
yarn test          # everything; needs the local database
yarn test:audit    # the guarantees, one file each
```

How long the reads of the Firms page take, on the local database, with 200 ms added to every
request. It fails when a target is missed:

```bash
yarn tsx --env-file=.env.development scripts/time-firms-page.ts --delay 200
```

## Releasing

`develop` is the working branch. `main` is production. A merge into `main` applies the
pending migrations to the production database before the new code is served; a pull request
into `main` first compares production's migration history with the repository. The steps,
the one-time setup and what to do when a job fails are in `docs/ci.md`.

## Repo layout

| Path                                | What is there                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| `src/app`                           | Pages, the search step route, the transcript webhook, the job runner's route |
| `src/components`                    | Screens' building blocks                                                     |
| `src/lib/search`, `src/lib/sources` | The city search and the outside services                                     |
| `src/lib/extract`                   | Reading websites with the AI model, quote checks                             |
| `src/lib/pick`                      | The rules that choose and order the list, practices                          |
| `src/lib/opening-line`              | The opening line per list firm: prompt, checks, the search step              |
| `src/lib/playbook`                  | The script, the doubts and answers, the call sheet                           |
| `src/lib/learning`                  | Simulated calls, transcripts, analysis, suggestions, script versions         |
| `src/lib/background`                | What the job runner does: sending due work, the sweeper, the three functions |
| `src/lib/checks`                    | The eleven checks                                                            |
| `src/lib/analytics`                 | The fixed list of usage events                                               |
| `supabase/migrations`               | The schema and the database functions                                        |
| `supabase/tests`, `tests`           | Database tests and application tests                                         |
| `scripts`                           | Search, pick, checks, opening lines and CI helpers                           |
| `docs/ci.md`                        | The CI gate and what is not done                                             |
