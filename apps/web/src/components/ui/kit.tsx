'use client';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { Field, inputClassName } from '@/components/forms/Field';

export function TextField({ id, label, hint, error, ...rest }: { id: string; label: string; hint?: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return <Field id={id} label={label} hint={hint} error={error} required={rest.required}>{(c) => <input {...c} {...rest} className={inputClassName} />}</Field>;
}
export function SelectField({ id, label, children, ...rest }: { id: string; label: string; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  return <Field id={id} label={label} required={rest.required}>{(c) => <select {...c} {...rest} className={inputClassName}>{children}</select>}</Field>;
}
export function Btn({ tone = 'primary', ...rest }: { tone?: 'primary' | 'danger' | 'plain' } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const c = { primary: 'bg-indigo-600 text-white hover:bg-indigo-700', danger: 'bg-red-700 text-white hover:bg-red-800', plain: 'border border-slate-300 hover:bg-slate-100' }[tone];
  return <button type="button" {...rest} className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${c} ${rest.className ?? ''}`} />;
}
export const Stat = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs uppercase text-slate-500">{label}</p><p className="mt-1 text-2xl font-semibold">{value}</p></div>
);
export const KV = ({ k, v }: { k: string; v: ReactNode }) => (<div className="flex justify-between gap-4 border-b border-slate-100 py-1 text-sm"><dt className="text-slate-600">{k}</dt><dd className="text-right font-medium">{v}</dd></div>);
