import Link from 'next/link';

export default function Forbidden() {
  return (
    <main className="mx-auto max-w-lg p-8 text-center">
      <h1 className="text-2xl font-semibold">You don&apos;t have access to this page</h1>
      <p className="mt-2 text-slate-600">Your role does not include this area. If you think this is wrong, ask a SupplySphere administrator.</p>
      <Link href="/" className="mt-6 inline-block text-indigo-700 underline">
        Go to your home page
      </Link>
    </main>
  );
}
