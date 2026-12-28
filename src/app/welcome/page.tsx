import { WelcomeForm } from "@/components/AuthForms";
import { card } from "@/components/ui";

export default function WelcomePage() {
  return (
    <main className="mx-auto max-w-sm px-4 py-16">
      <div className={`${card} shadow-card`}>
        <h1 className="font-display text-xl font-extrabold tracking-[-0.03em]">
          Who is using the tool?
        </h1>
        <p className="mt-1 mb-4 text-sm text-stone-600">
          You only need to do this once on this computer.
        </p>
        <WelcomeForm />
      </div>
    </main>
  );
}
