import { CallSkeleton } from "@/components/Skeleton";

export default function Loading() {
  return (
    <div className="fill-page space-y-4 desk:flex desk:h-full desk:min-h-0 desk:flex-col">
      <CallSkeleton />
    </div>
  );
}
