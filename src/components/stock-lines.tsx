import type { StockAdjustment } from "@/lib/counts";

import { printedDate } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { unitsCounted } from "@/lib/stores";
import { en } from "@/strings/en";

const words = en.writeOffs;

/** What a stock request moves: each batch, which way and by how much, and what that is worth. On a tablet or a phone, a batch's expiry goes under its number. */
export function StockLines({ lines }: { lines: StockAdjustment["lines"] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <caption className="sr-only">{words.batches(lines.length)}</caption>
        <thead>
          <tr className="border-b border-border text-sm text-muted-foreground">
            <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.itemAndBatch}</th>
            <th scope="col" className="hidden py-2 pr-3 text-left font-semibold lg:table-cell">{words.expires}</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.change}</th>
            <th scope="col" className="py-2 text-right font-semibold">{words.value}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(line => (
            <tr key={line.batchId} className="border-b border-secondary align-middle">
              <td className="py-2.5 pr-3">
                <span className="font-semibold">{line.name}</span>
                <span className="block text-sm text-muted-foreground">{en.counts.batch(line.batchNumber)}</span>
                {line.expiresOn !== null && <span className="block text-sm text-muted-foreground lg:hidden">{words.expiresOn(printedDate(line.expiresOn))}</span>}
              </td>
              <td className="hidden py-2.5 pr-3 lg:table-cell">{line.expiresOn === null ? en.stock.noExpiry : printedDate(line.expiresOn)}</td>
              <td className="py-2.5 pr-3 text-right">{(line.quantity < 0 ? words.goesOff : words.goesOn)(unitsCounted(Math.abs(line.quantity), line.baseUnit))}</td>
              <td className="py-2.5 text-right sm:whitespace-nowrap">{formatKes(Math.abs(line.valueCents))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
