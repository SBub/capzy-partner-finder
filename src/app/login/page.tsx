import { LoginForm } from "@/components/AuthForms";
import { card } from "@/components/ui";

export default function LoginPage() {
  return (
    <main className="mx-auto max-w-sm px-4 py-16">
      <div className={`${card} shadow-card`}>
        <h1 className="font-display text-xl font-extrabold tracking-[-0.03em]">
          Capzy partner finder
        </h1>
        <p className="mt-1 mb-4 text-sm text-stone-600">
          This tool is private. Enter the password you were given.
        </p>
        <LoginForm />
      </div>
    </main>
  );
}
