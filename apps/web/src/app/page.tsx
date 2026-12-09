import { redirect } from 'next/navigation';

// The middleware sends signed-in users to their own role's home page; this is only the fallback.
export default function Home() {
  redirect('/login');
}
