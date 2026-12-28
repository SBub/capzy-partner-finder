import { ResultsSkeleton } from "@/components/Skeleton";
import { h1 } from "@/components/ui";

export default function Loading() {
  return (
    <div className="space-y-5">
      <p className={h1}>Results</p>
      <ResultsSkeleton />
    </div>
  );
}
