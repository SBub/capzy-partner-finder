import { AppLink as Link } from "@/components/AppLink";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CallScreen } from "@/components/CallScreen";
import { RecordingAnswer } from "@/components/RecordingAnswer";
import { ScriptPanel, type CommissionRule, type OpeningLineView } from "@/components/Script";
import { CallSkeleton } from "@/components/Skeleton";
import { errorBox, h1, link, muted, okBox } from "@/components/ui";
import { requireActor } from "@/lib/auth/server";
import type { Fill } from "@/components/fill";
import { displayName } from "@/components/names";
import { displayActor } from "@/lib/auth/actor-name";
import { LEARNING_SETTINGS, getCallLearning } from "@/lib/learning";
import { assembleScript, callSheet } from "@/lib/playbook";
import { stepLabel, type Step } from "@/components/script-text";
import { firstNameOf } from "@/lib/playbook/sheet";
import { getCall } from "@/lib/queries/calls";
import { RESULT_LABEL, UUID, formatDay, formatDayTime } from "@/lib/queries/format";

type Props = { params: Promise<{ callId: string }> };

export default function CallPage({ params }: Props) {
  return (
    <div className="fill-page space-y-4 desk:flex desk:h-full desk:min-h-0 desk:flex-col">
      <Suspense fallback={<CallSkeleton />}>
        <Call params={params} />
      </Suspense>
    </div>
  );
}

async function Call({ params }: Props) {
  const actor = await requireActor();
  const { callId } = await params;
  if (!UUID.test(callId)) notFound();
  const [call, learning] = await Promise.all([getCall(callId), getCallLearning(callId)]);
  if (!call || !learning) notFound();

  // The opening line of the script is filled in as on the firm page. If the sheet cannot be built, the gaps stay highlighted.
  const fill: Fill = { theirName: null, myName: displayActor(call.actor), reason: null };
  // The steps come from the script version this call was started with, put together for this firm.
  let steps: Step[] = call.script
    ? assembleScript(call.script, { askForNames: [], askOnCall: [], version: call.scriptVersion })
        .steps
    : [];
  let commission: CommissionRule | null = null;
  let opening: OpeningLineView | null = null;
  try {
    const sheet = await callSheet(call.firmId);
    if (sheet.openingLine)
      opening = { ...sheet.openingLine, firmId: call.firmId, scriptVersion: call.scriptVersion };
    fill.theirName = sheet.askFor[0] ? firstNameOf(sheet.askFor[0].name) : null;
    fill.reason = sheet.openingReason;
    commission = {
      bodyName: sheet.professionalBody.name,
      note: sheet.professionalBody.note,
      sourceUrl: sheet.professionalBody.sourceUrl,
    };
    if (sheet.script.version === call.scriptVersion) steps = sheet.script.steps;
    else if (call.script)
      steps = assembleScript(call.script, {
        askForNames: sheet.askFor.map((person) => person.name),
        askOnCall: sheet.askOnCall,
        version: call.scriptVersion,
      }).steps;
  } catch {
    // the script is still shown, with its gaps highlighted
  }

  // A call saved by "Run simulated calls" stores the doubt's id; a person's form stores its words.
  const doubtText = (value: string) =>
    call.script?.doubts.find((doubt) => doubt.id === value)?.doubt ?? value;
  const done = call.endedAt !== null;
  const mine = call.actor === actor.name;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  // A call back agreed in a simulated call is offered on the date the simulator itself would use.
  const callbackDefault = call.isSimulated
    ? new Date(now.getTime() + LEARNING_SETTINGS.simulatedCallbackDays * 86_400_000)
        .toISOString()
        .slice(0, 10)
    : undefined;
  const stepLabels: Record<string, string> = { find_out: "Find out" };
  for (const step of steps) stepLabels[step.id] = stepLabel(step);

  return (
    <>
      <header className="desk:flex-none">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h1 className={h1}>Call with {displayName(call.firmName)}</h1>
          <Link href={`/firms/${call.firmId}`} className={`${link} text-sm`}>
            Back to the firm
          </Link>
        </div>
        <p className={muted}>
          Started {formatDayTime(call.startedAt)} by {displayActor(call.actor)}. Script version{" "}
          {call.scriptVersion}.
        </p>
      </header>

      <CallScreen
        callId={call.id}
        initial={learning}
        stepLabels={stepLabels}
        recording={
          call.recording === "agreed" || call.recording === "refused" ? call.recording : null
        }
        recordingStep={steps.find((step) => step.id === "recording")?.number ?? null}
        script={
          call.script ? (
            <ScriptPanel
              steps={steps}
              doubts={call.script.doubts}
              version={call.scriptVersion}
              fill={fill}
              commission={commission}
              opening={opening}
              openingAtFirstStep
              under={{ recording: <RecordingAnswer /> }}
            />
          ) : (
            <p className={muted}>The script for this call could not be loaded.</p>
          )
        }
        saved={
          done ? (
            <div className="space-y-2 text-sm">
              <p role="status" className={okBox}>
                Saved: {RESULT_LABEL[call.result ?? ""] ?? call.result}
                {call.result === "call_back" && call.callbackAt
                  ? ` on ${formatDay(call.callbackAt)}`
                  : ""}
                , {formatDayTime(call.endedAt)}.
              </p>
              {call.mainDoubt ? (
                <p>
                  <span className="font-medium">Main doubt: </span>
                  {doubtText(call.mainDoubt)}
                </p>
              ) : null}
              <p>
                <Link href="/" className={link}>
                  Back to the list
                </Link>
              </p>
            </div>
          ) : mine ? null : (
            <p className={errorBox}>
              {displayActor(call.actor)} started this call. Only they can save its result.
            </p>
          )
        }
        form={
          done || !mine
            ? null
            : {
                doubts: (call.script?.doubts ?? []).map((doubt) => doubt.doubt),
                today,
                callbackDefault,
              }
        }
      />
    </>
  );
}
