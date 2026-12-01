/** A record changed under this many reads in a row is read no more: what changed under the last is put into it. */
const READS = 3;

/**
 * Keeps what writes changed in place while a read of the same record was
 * under way. The read may have been made before them, and its answer would
 * take them off the screen: an order just placed, which the doctor would
 * place again. Or after them, and after something newer still, which putting
 * them in again would undo. Nothing in it says which, so it is read again: a
 * read sent once the writes were answered has them, and all that is newer.
 *
 * Typing is saved as it goes, so on a slow connection each read may be
 * changed under. The last of three has what changed under it put in, each
 * change doing nothing to a record that has it already, and undoing nothing
 * it can be seen to be older than (`consult-answers.ts`).
 */
export function keptChanges<Read>() {
  type Change = (known: Read) => Read;
  /** The changes made since each read under way was sent, by record. */
  const underWay = new Map<string, Set<Change[]>>();
  return {
    async read(record: string, send: () => Promise<Read>): Promise<Read> {
      for (let sent = 1; ; sent++) {
        const since: Change[] = [];
        const reads = underWay.get(record) ?? new Set();
        underWay.set(record, reads.add(since));
        try {
          let read: Read = await send();
          if (since.length > 0 && sent < READS)
            continue;
          for (const change of since)
            read = change(read);
          return read;
        }
        finally {
          reads.delete(since);
          if (reads.size === 0)
            underWay.delete(record);
        }
      }
    },
    changed(record: string, change: Change): void {
      underWay.get(record)?.forEach(since => since.push(change));
    },
  };
}
