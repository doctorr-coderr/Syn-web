export default function SubmitButton({ pending, children }: { pending: boolean; children: React.ReactNode }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60"
    >
      {pending ? "Please wait..." : children}
    </button>
  );
}
