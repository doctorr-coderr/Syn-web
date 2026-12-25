import { Suspense } from "react";
import ThanksStatus from "@/components/public/ThanksStatus";

// A static shell: the client component reads ?gift= and the slug itself, so nothing here is dynamic.
export default function ThanksPage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center gap-6 px-4 py-8">
      <Suspense fallback={<h1 className="text-3xl font-bold">Confirming your gift...</h1>}>
        <ThanksStatus />
      </Suspense>
    </main>
  );
}
