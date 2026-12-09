import type { ReactNode } from 'react';

interface SubmitButtonProps {
  pending: boolean;
  pendingLabel: string;
  children: ReactNode;
  fullWidth?: boolean;
}

export function SubmitButton({ pending, pendingLabel, children, fullWidth = true }: SubmitButtonProps) {
  return (
    <button
      type="submit"
      disabled={pending}
      className={`${fullWidth ? 'w-full' : ''} rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60`}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}
