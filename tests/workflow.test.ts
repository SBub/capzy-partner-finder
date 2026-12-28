import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, must } from "@/lib/db";
import { PRACTICE_WORDS, sisterBlock, sisterRefusal } from "@/components/practice";
import { getPracticeState } from "@/lib/queries/practice";
import {
  TEST_SCRIPT_VERSION,
  assertLocalDatabase,
  cleanUp,
  ensureTestScript,
  firmStatus,
  makeFirm,
  makeSisters,
  startCall,
  testNumber,
} from "./helpers";
import { NO_RIGHT, ownerRefusal, ownerUpdate } from "./setup/owner";

beforeAll(async () => {
  assertLocalDatabase();
  await ensureTestScript();
});
afterAll(cleanUp);

describe("start_call: one firm, one caller", () => {
  it("two people press Call at the same moment: exactly one gets the firm, the other gets firm_taken", async () => {
    const firm = await makeFirm();
    const [a, b] = await Promise.all([
      startCall(firm.id, "TEST Person A"),
      startCall(firm.id, "TEST Person B"),
    ]);
    const won = [a, b].filter((r) => !r.error);
    const lost = [a, b].filter((r) => r.error);
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].error?.message).toContain("firm_taken");

    const calls = must(
      await db().from("sales_call").select("id, actor").eq("firm_id", firm.id),
    ) as { id: string; actor: string }[];
    expect(calls).toHaveLength(1);
    const status = await firmStatus(firm.id);
    expect(status.reserved_by).toBe(calls[0].actor);
    expect(new Date(status.reserved_until ?? 0).getTime()).toBeGreaterThan(Date.now());
  });

  it("a reservation older than 1 hour can be taken by someone else", async () => {
    const firm = await makeFirm();
    expect((await startCall(firm.id, "TEST Person A")).error).toBeNull();
    expect((await startCall(firm.id, "TEST Person B")).error?.message).toContain("firm_taken");

    // Move the reservation to just over an hour ago.
    ownerUpdate(
      "firm_status",
      { reserved_until: new Date(Date.now() - 60_000).toISOString() },
      { firm_id: firm.id },
    );
    const second = await startCall(firm.id, "TEST Person B");
    expect(second.error).toBeNull();
    expect((await firmStatus(firm.id)).reserved_by).toBe("TEST Person B");

    // The call the first person left open is closed, so there is never more than one open call.
    const open = must(
      await db().from("sales_call").select("id, actor").eq("firm_id", firm.id).is("ended_at", null),
    ) as { actor: string }[];
    expect(open).toHaveLength(1);
    expect(open[0].actor).toBe("TEST Person B");
  });

  it("the first call saves the firm's profile, and a later call does not change it", async () => {
    const firm = await makeFirm(undefined, "TEST Profile Before");
    const first = await startCall(firm.id, "TEST Person A");
    expect(first.error).toBeNull();
    const before = must(
      await db()
        .from("firm_profile_snapshot")
        .select("snapshot, taken_at")
        .eq("firm_id", firm.id)
        .single(),
    ) as {
      snapshot: { firm: { name: string; size_label: string } };
      taken_at: string;
    };
    expect(before.snapshot.firm.name).toBe("TEST Profile Before");
    expect(before.snapshot.firm.size_label).toBe("solo");

    must(
      await db().rpc("record_result", {
        p_call_id: first.data,
        p_actor: "TEST Person A",
        p_result: "call_back",
        p_callback_at: new Date().toISOString(),
      }),
    );
    must(
      await db()
        .from("firm")
        .update({ name: "TEST Profile After", size_label: "small_team" })
        .eq("id", firm.id),
    );
    expect((await startCall(firm.id, "TEST Person A")).error).toBeNull();

    const after = must(
      await db().from("firm_profile_snapshot").select("snapshot, taken_at").eq("firm_id", firm.id),
    ) as (typeof before)[];
    expect(after).toHaveLength(1);
    expect(after[0]).toEqual(before);

    // It cannot be changed or deleted by hand either.
    expect(
      (await db().from("firm_profile_snapshot").update({ snapshot: {} }).eq("firm_id", firm.id))
        .error,
    ).not.toBeNull();
    expect(
      (await db().from("firm_profile_snapshot").delete().eq("firm_id", firm.id)).error,
    ).not.toBeNull();
  });
});

describe("no answer: not twice on the same day", () => {
  it("after 'no answer' today, nobody can press Call for that firm again today", async () => {
    const firm = await makeFirm(undefined, "TEST No Answer Today");
    const first = await startCall(firm.id, "TEST Person A");
    must(
      await db().rpc("record_result", {
        p_call_id: first.data,
        p_actor: "TEST Person A",
        p_result: "no_answer",
      }),
    );

    for (const actor of ["TEST Person A", "TEST Person B"]) {
      const again = await startCall(firm.id, actor);
      expect(again.error?.message).toContain("called_today");
    }
    const calls = must(await db().from("sales_call").select("id").eq("firm_id", firm.id)) as {
      id: string;
    }[];
    expect(calls).toHaveLength(1);
  });
});

describe("one practice, one call: two sister companies", () => {
  /** What the firm page works out for the second sister before anyone presses Call. */
  const before = async (firmId: string) =>
    sisterBlock(await getPracticeState(firmId), firmId, false);

  it("while one sister is being called, the other says so, before and after a press on Call", async () => {
    const [a, b] = await makeSisters();
    expect(await before(b.id)).toBeNull();
    expect((await startCall(a.id, "TEST Person A")).error).toBeNull();

    expect((await before(b.id))?.text).toBe(
      "Someone is calling another company of this practice right now.",
    );
    const pressed = await startCall(b.id, "TEST Person B");
    expect(pressed.error?.message).toContain("firm_taken");
    expect(pressed.error?.details).toBe(a.id);
    expect(sisterRefusal(pressed.error!, b.id)?.text).toBe(PRACTICE_WORDS.firm_taken);
    // The person who holds the first sister sees their own firm as theirs, not as blocked by a sister.
    expect(sisterBlock(await getPracticeState(a.id), a.id, true)).toBeNull();
    expect(must(await db().from("sales_call").select("id").eq("firm_id", b.id))).toHaveLength(0);
  });

  it("after 'no answer' on one sister today, the other cannot be called today", async () => {
    const [a, b] = await makeSisters();
    const first = await startCall(a.id, "TEST Person A");
    must(
      await db().rpc("record_result", {
        p_call_id: first.data,
        p_actor: "TEST Person A",
        p_result: "no_answer",
      }),
    );

    expect((await before(b.id))?.text).toBe(
      "This practice was called today with no answer. Try again tomorrow.",
    );
    const pressed = await startCall(b.id, "TEST Person B");
    expect(pressed.error?.message).toContain("called_today");
    expect(sisterRefusal(pressed.error!, b.id)?.text).toBe(PRACTICE_WORDS.called_today);
    // On the firm that was called itself, the sister sentence is not used.
    const own = await startCall(a.id, "TEST Person B");
    expect(own.error?.message).toContain("called_today");
    expect(sisterRefusal(own.error!, a.id)).toBeNull();
  });

  it("after a result on one sister, the other points to that firm", async () => {
    const [a, b] = await makeSisters();
    const first = await startCall(a.id, "TEST Person A");
    must(
      await db().rpc("record_result", {
        p_call_id: first.data,
        p_actor: "TEST Person A",
        p_result: "call_back",
        p_callback_at: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    );

    const shown = await before(b.id);
    expect(shown?.text).toBe(
      "Another company of this practice has already been contacted. Open that firm to see the result.",
    );
    expect(shown?.otherFirmId).toBe(a.id);
    const state = await getPracticeState(b.id);
    expect(state).toMatchObject({
      firmId: a.id,
      name: "TEST Sister One Ltd",
      status: "call_back",
      size: 2,
    });

    const pressed = await startCall(b.id, "TEST Person B");
    expect(pressed.error?.message).toContain("practice_already_contacted");
    expect(pressed.error?.hint).toBe("call_back");
    expect(sisterRefusal(pressed.error!, b.id)).toMatchObject({
      text: PRACTICE_WORDS.practice_already_contacted,
      otherFirmId: a.id,
    });
  });

  it("a firm with no sister is never blocked by these rules", async () => {
    const firm = await makeFirm();
    expect(await before(firm.id)).toBeNull();
  });
});

describe("record_result: everything in one step", () => {
  it("saves the call result, the status change and the firm status together, and only once", async () => {
    const firm = await makeFirm();
    const started = await startCall(firm.id, "TEST Person A");
    expect(started.error).toBeNull();
    const callId = started.data as string;

    // Someone else cannot save it, and nothing is written when they try.
    const other = await db().rpc("record_result", {
      p_call_id: callId,
      p_actor: "TEST Person B",
      p_result: "joined",
    });
    expect(other.error?.message).toContain("not_your_call");
    // A call back needs a date; again nothing is written.
    const noDate = await db().rpc("record_result", {
      p_call_id: callId,
      p_actor: "TEST Person A",
      p_result: "call_back",
    });
    expect(noDate.error?.message).toContain("callback_date_required");
    expect((await firmStatus(firm.id)).status).toBe("new");

    const callbackAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    const saved = await db().rpc("record_result", {
      p_call_id: callId,
      p_actor: "TEST Person A",
      p_result: "call_back",
      p_callback_at: callbackAt,
      p_main_doubt: "TEST doubt",
      p_notes: { text: "TEST note" },
    });
    expect(saved.error).toBeNull();

    const call = must(await db().from("sales_call").select("*").eq("id", callId).single()) as {
      result: string;
      started_at: string;
      ended_at: string;
      script_version: number;
      main_doubt: string;
      is_simulated: boolean;
    };
    expect(call.result).toBe("call_back");
    expect(call.script_version).toBe(TEST_SCRIPT_VERSION);
    expect(call.main_doubt).toBe("TEST doubt");
    expect(call.is_simulated).toBe(true);
    expect(new Date(call.ended_at).getTime()).toBeGreaterThanOrEqual(
      new Date(call.started_at).getTime(),
    );

    const status = await firmStatus(firm.id);
    expect(status.status).toBe("call_back");
    expect(status.callback_owner).toBe("TEST Person A");
    expect(new Date(status.callback_at ?? 0).toISOString()).toBe(callbackAt);
    expect(status.reserved_by).toBeNull();
    expect(status.reserved_until).toBeNull();

    const changes = must(
      await db()
        .from("status_change")
        .select("event, from_status, to_status, actor, call_id, at")
        .eq("firm_id", firm.id)
        .order("at"),
    ) as {
      event: string;
      from_status: string;
      to_status: string;
      actor: string;
      call_id: string;
    }[];
    expect(changes.map((c) => c.event)).toEqual(["call_started", "result_saved"]);
    expect(changes[1]).toMatchObject({
      from_status: "new",
      to_status: "call_back",
      actor: "TEST Person A",
      call_id: callId,
    });

    const again = await db().rpc("record_result", {
      p_call_id: callId,
      p_actor: "TEST Person A",
      p_result: "joined",
    });
    expect(again.error?.message).toContain("result_already_saved");
    expect((await firmStatus(firm.id)).status).toBe("call_back");
    expect(must(await db().from("status_change").select("id").eq("firm_id", firm.id))).toHaveLength(
      2,
    );

    // The call back belongs to the person who agreed it.
    expect((await startCall(firm.id, "TEST Person B")).error?.message).toContain("firm_taken");
    // Status changes are permanent.
    expect((await db().from("status_change").delete().eq("firm_id", firm.id)).error).not.toBeNull();
  });
});

describe("do not contact is for good", () => {
  it("can never change, cannot be deleted, and holds when the firm is found again", async () => {
    const number = testNumber();
    const firm = await makeFirm(number);
    // A real call: a simulated "do not contact" is not permanent (tests/learning.test.ts).
    const started = await startCall(firm.id, "TEST Person A", false);
    expect(started.error).toBeNull();
    must(
      await db().rpc("record_result", {
        p_call_id: started.data,
        p_actor: "TEST Person A",
        p_result: "do_not_contact",
      }),
    );
    expect((await firmStatus(firm.id)).status).toBe("do_not_contact");

    // The status can never change afterwards.
    for (const status of ["new", "joined", "call_back"]) {
      const change = await db()
        .from("firm_status")
        .update({ status })
        .eq("firm_id", firm.id)
        .select();
      expect(change.error?.message).toMatch(NO_RIGHT);
      expect(
        ownerRefusal(
          `update public.firm_status set status = '${status}' where firm_id = '${firm.id}'`,
        ),
      ).toContain("do_not_contact is permanent");
    }
    expect((await firmStatus(firm.id)).status).toBe("do_not_contact");
    expect((await startCall(firm.id, "TEST Person B")).error?.message).toContain("do_not_contact");

    // The record of the request cannot be deleted or edited.
    const tombstone = must(
      await db().from("do_not_contact").select("id").eq("company_number", number),
    ) as { id: string }[];
    expect(tombstone).toHaveLength(1);
    expect(
      (await db().from("do_not_contact").delete().eq("id", tombstone[0].id)).error,
    ).not.toBeNull();
    expect(
      (
        await db()
          .from("do_not_contact")
          .update({ company_number: "TEST-CHANGED" })
          .eq("id", tombstone[0].id)
      ).error,
    ).not.toBeNull();
    expect(
      must(await db().from("do_not_contact").select("id").eq("company_number", number)),
    ).toHaveLength(1);

    // The call is a permanent record too, and it holds the firm row: neither can be deleted.
    expect((await db().from("sales_call").delete().eq("firm_id", firm.id)).error?.message).toMatch(
      NO_RIGHT,
    );
    expect(ownerRefusal(`delete from public.sales_call where firm_id = '${firm.id}'`)).toContain(
      "permanent",
    );
    expect((await db().from("firm").delete().eq("id", firm.id)).error).not.toBeNull();
    expect((await db().from("firm_status").delete().eq("firm_id", firm.id)).error).not.toBeNull();
    // The record does not depend on the firm row. If the row loses its number (an edit by hand, a
    // merge) and a new search finds the firm again, the new row starts as do not contact.
    must(
      await db()
        .from("firm")
        .update({ company_number: `${number}X` })
        .eq("id", firm.id),
    );
    const back = await makeFirm(number, "TEST Found Again");
    expect((await firmStatus(back.id)).status).toBe("do_not_contact");
    expect((await startCall(back.id, "TEST Person A")).error?.message).toContain("do_not_contact");
  });
});

describe("the recording answer is given during the call", () => {
  const start = (firmId: string, actor: string) =>
    db().rpc("start_call", {
      p_firm_id: firmId,
      p_actor: actor,
      p_script_version: TEST_SCRIPT_VERSION,
      p_number_checked: true,
      p_recording: "not_asked",
      p_is_simulated: true,
    });
  const answer = (callId: string, actor: string, value: string) =>
    db().rpc("set_recording", { p_call_id: callId, p_actor: actor, p_answer: value });
  const recording = async (callId: string) =>
    (
      must(await db().from("sales_call").select("recording").eq("id", callId).single()) as {
        recording: string;
      }
    ).recording;

  it("is saved once, by the person on the call, and written to the history", async () => {
    const firm = await makeFirm();
    const callId = must(await start(firm.id, "TEST Person A")) as string;
    expect(await recording(callId)).toBe("not_asked");

    expect((await answer(callId, "TEST Person B", "agreed")).error?.message).toContain(
      "not_your_call",
    );
    expect((await answer(callId, "TEST Person A", "maybe")).error?.message).toContain(
      "answer_not_allowed",
    );
    expect(await recording(callId)).toBe("not_asked");

    expect((await answer(callId, "TEST Person A", "agreed")).error).toBeNull();
    expect(await recording(callId)).toBe("agreed");
    // The same answer again is fine and writes nothing; a different one is refused.
    expect((await answer(callId, "TEST Person A", "agreed")).error).toBeNull();
    expect((await answer(callId, "TEST Person A", "refused")).error?.message).toContain(
      "recording_already_answered",
    );
    expect(await recording(callId)).toBe("agreed");
    // Not through a plain update either.
    expect(
      (await db().from("sales_call").update({ recording: "refused" }).eq("id", callId).select())
        .error,
    ).not.toBeNull();
    const history = must(
      await db()
        .from("status_change")
        .select("detail, actor")
        .eq("firm_id", firm.id)
        .eq("event", "recording_answered"),
    ) as { detail: string; actor: string }[];
    expect(history).toEqual([{ detail: "agreed", actor: "TEST Person A" }]);
  });

  it("cannot be given after the call is closed, and a call closed without it counts as not recorded", async () => {
    const firm = await makeFirm();
    const callId = must(await start(firm.id, "TEST Person A")) as string;
    must(
      await db().rpc("record_result", {
        p_call_id: callId,
        p_actor: "TEST Person A",
        p_result: "not_interested",
      }),
    );
    expect((await answer(callId, "TEST Person A", "agreed")).error?.message).toContain(
      "call_closed",
    );
    expect(await recording(callId)).toBe("not_asked");
    // No recording, and no short notes yet: the firm is flagged, as after a refusal.
    expect((await firmStatus(firm.id)).notes_missing).toBe(true);
    // No transcript is accepted for it.
    const received = must(
      await db().rpc("receive_transcript", {
        p_event_id: `test-${testNumber()}`,
        p_call_id: callId,
        p_source: "test",
        p_occurred_at: new Date().toISOString(),
        p_lines: [{ speaker: "TEST Made-up Accountant", text: "Made-up words." }],
      }),
    ) as { reason?: string };
    expect(received.reason).toBe("recording_refused");
  });
});
