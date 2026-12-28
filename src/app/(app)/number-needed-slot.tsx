import { Suspense } from "react";
import { NumberNeeded } from "@/components/NumberNeeded";
import { numberNeeded } from "@/lib/pick";

type Props = { cityKey: string; cityLabel: string };

/**
 * "Number needed" in a loading boundary of its own, one per city.
 * The key matters. Choosing another city is a transition, and in a transition React keeps the whole old
 * screen until a boundary that already shows something has its new content: without the key, the rows of
 * the new city waited for this section. A new key is a new boundary, which may start empty.
 */
export function NumberNeededSlot({ cityKey, cityLabel }: Props) {
  return (
    <Suspense key={cityKey} fallback={null}>
      <NumberNeededSection cityKey={cityKey} cityLabel={cityLabel} />
    </Suspense>
  );
}

/** Firms left out of the 20 only because no phone number was found. Loaded after the list; shows nothing when there are none. */
async function NumberNeededSection({ cityKey, cityLabel }: Props) {
  let firms: Awaited<ReturnType<typeof numberNeeded>> = [];
  try {
    firms = await numberNeeded(cityKey, 200);
  } catch (error) {
    // Secondary: the list above does not depend on it. The log says why the section is missing.
    console.error(
      "Number needed could not be read:",
      error instanceof Error ? error.message : "unknown error",
    );
  }
  return <NumberNeeded firms={firms} cityLabel={cityLabel} />;
}
