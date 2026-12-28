"use client";

import { useEffect, useRef } from "react";

/** The head of a panel opened from the list, which takes the keyboard as it opens. */
export function PanelHead({ title, about }: { title: string; about?: string }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  return (
    <div className="flex-none border-b border-secondary px-6 py-3.5">
      <h1 ref={head} tabIndex={-1} className="text-name font-bold">{title}</h1>
      {about && <p className="text-secondary-foreground">{about}</p>}
    </div>
  );
}

/** The right side of Hospitals: one thing at a time, named for what it is. */
export function Panel({ label, children }: { label: string; children: React.ReactNode }) {
  return <section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">{children}</section>;
}
