import { requireActor } from "@/lib/auth/server";
import {
  backgroundWorkAge,
  isLate,
  waitedText,
  type BackgroundWorkAge,
} from "@/lib/background/due";
import { LEARNING_SETTINGS } from "@/lib/learning/settings";
import { pill, PILL_TONE } from "./ui";

/** How long the oldest background work has waited: the one place a person sees that the worker is stuck. */
export async function BackgroundWork() {
  await requireActor();
  const age = await backgroundWorkAge().catch(() => null);
  return <BackgroundWorkLine age={age} />;
}

/** `age` is null when the number could not be read. */
export function BackgroundWorkLine({ age }: { age: BackgroundWorkAge | null }) {
  const [tone, text] = !age
    ? ["neutral", "could not be read"]
    : age.oldestSeconds === null
      ? ["good", "none"]
      : [
          isLate(age) ? "bad" : "good",
          `${waitedText(age.oldestSeconds)} (limit ${waitedText(LEARNING_SETTINGS.backgroundWorkLimitSeconds)})`,
        ];
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm">
      Oldest waiting background work:
      <span className={`${pill} ${PILL_TONE[tone]}`}>{text}</span>
    </p>
  );
}
