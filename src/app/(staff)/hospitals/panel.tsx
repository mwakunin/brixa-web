/** The right side of Hospitals: one thing at a time, named for what it is. */
export function Panel({ label, children }: { label: string; children: React.ReactNode }) {
  return <section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">{children}</section>;
}
