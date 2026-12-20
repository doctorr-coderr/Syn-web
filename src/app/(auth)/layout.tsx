export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-lavender/40 p-6">
      <div className="mb-6 text-3xl font-bold tracking-tight text-navy">Syn</div>
      <div className="w-full max-w-md rounded-lg bg-white p-8 shadow-sm">{children}</div>
    </main>
  );
}
