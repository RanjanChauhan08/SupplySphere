'use client';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card } from '@/components/ui/Card';
import { Btn, TextField } from '@/components/ui/kit';
import { ErrorLine } from '@/components/ui/ListPage';
import { useAction } from '@/lib/queries';

export default function Scan() {
  const m = useAction<{ code: string }, Record<string, unknown>>('POST');
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code') ?? '').trim();
    if (code.length < 3) return setErr('Enter or scan a code such as ITEM:STEEL-ROD.');
    setErr(null); m.mutate({ path: 'scan', body: { code } });
  };
  return (
    <>
      <PageHeader title="Scan" description="Barcode/QR codes: ITEM:sku, BATCH:sku:batch, WH:code, WO:number. A scanner types the code and presses Enter." />
      <Card><form onSubmit={submit} className="flex items-end gap-3" noValidate><TextField id="code" name="code" label="Code" autoFocus /><Btn type="submit">Look up</Btn></form>
        {err && <p role="alert" className="mt-2 text-sm text-red-700">{err}</p>}<ErrorLine error={m.error} />
        {m.data && <pre className="mt-3 overflow-x-auto rounded bg-slate-50 p-3 text-xs">{JSON.stringify(m.data.data, null, 2)}</pre>}</Card>
    </>
  );
}
