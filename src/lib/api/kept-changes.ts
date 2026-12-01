/**
 * Keeps what writes changed in place while a read of the same record was
 * under way. The read may have been made before them, so its answer alone
 * would take them off the screen: an order just placed, which the doctor
 * would place again. Each change is made again on the answer, which may
 * have been made after it: so a change must do nothing to a record that has
 * it already, and undo nothing newer (`consult-answers.ts`).
 */
export function keptChanges<Read>() {
  type Change = (known: Read) => Read;
  /** The changes made since each read under way was sent, by record. */
  const underWay = new Map<string, Set<Change[]>>();
  return {
    async read(record: string, send: () => Promise<Read>): Promise<Read> {
      const since: Change[] = [];
      const reads = underWay.get(record) ?? new Set();
      underWay.set(record, reads.add(since));
      try {
        let read: Read = await send();
        for (const change of since)
          read = change(read);
        return read;
      }
      finally {
        reads.delete(since);
        if (reads.size === 0)
          underWay.delete(record);
      }
    },
    changed(record: string, change: Change): void {
      underWay.get(record)?.forEach(since => since.push(change));
    },
  };
}
