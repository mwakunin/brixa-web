import type { PriceChange } from "@/lib/approvals";

import { usePriceList } from "@/hooks/use-desk";
import { failureText } from "@/lib/api/refusal";
import { formatKes } from "@/lib/money";
import { en } from "@/strings/en";

const words = en.approvals.prices;

/**
 * The new prices asked for, each beside today's while the request waits: once
 * it is decided, today's may be the new one. A stocked item's says what it is
 * for one of, and its pack, so a pack's price asked for a tablet is seen.
 */
export function PriceLines({ lines, waits }: { lines: PriceChange["lines"]; waits: boolean }) {
  const list = usePriceList();
  const now = new Map((list.data ?? []).map(item => [item.id, item.cashPriceCents]));

  function priceNow(id: string): string {
    if (!list.data)
      return list.isError ? words.notRead : words.reading;
    const cents = now.get(id) ?? null;
    return cents === null ? words.noPrice : formatKes(cents);
  }

  return (
    <div className="overflow-x-auto">
      {waits && list.isError && <p role="alert" className="pb-2">{words.nowFailed(failureText(list.error))}</p>}
      <table className="w-full border-collapse">
        <caption className="sr-only">{words.items(lines.length)}</caption>
        <thead>
          <tr className="border-b border-border text-sm text-muted-foreground">
            <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.item}</th>
            {waits && <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.now}</th>}
            <th scope="col" className="py-2 text-right font-semibold">{words.newPrice}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(line => (
            <tr key={line.billableItemId} className="border-b border-secondary align-middle">
              <td className="py-2.5 pr-3">
                <span className="block font-semibold">{line.name}</span>
                {line.packSize != null && <span className="block text-sm text-muted-foreground">{en.prices.packOf(line.packSize)}</span>}
              </td>
              {waits && <td className="py-2.5 pr-3 text-right sm:whitespace-nowrap">{priceNow(line.billableItemId)}</td>}
              <td className="py-2.5 text-right sm:whitespace-nowrap">
                <span className="font-semibold">{formatKes(line.unitPriceCents)}</span>
                {line.baseUnit && ` ${en.prices.perUnit(line.baseUnit)}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
