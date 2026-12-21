"use client";

import { createPortal } from "react-dom";

import type { Days, Register } from "@/lib/controlled-drugs";

import { useWorking } from "@/components/facility-gate";
import { useSession } from "@/lib/auth-client";
import { drugName } from "@/lib/consultation";
import { entrySaid, personSaid } from "@/lib/controlled-drugs";
import { businessDate, clockTime, printedDate } from "@/lib/dates";
import { unitName } from "@/lib/pharmacy";
import { grouped } from "@/lib/stores";
import { en } from "@/strings/en";

const words = en.controlledDrugs;

const cell = "border border-black px-1.5 py-1 text-left align-top";
const number = "border border-black px-1.5 py-1 text-right align-top";

/**
 * The register on paper, laid out as the paper one is: a drug to a page, its
 * head on every sheet, a line to an entry, and room for whoever checks it to
 * sign. It stands beside the app in the page, hidden until it is printed,
 * and is then all that is (`.print-sheet` in globals.css).
 */
export function RegisterSheet({ register, days, at, unit }: { register: Register; days: Days; at: Date; unit: string | null }) {
  const { facility } = useWorking();
  const { data: session } = useSession();
  const { drug, store, lines, balanceBefore } = register;
  const s = words.sheet;
  const total = lines.at(-1)?.balance ?? balanceBefore;
  const schedule = drug.controlledSchedule === null ? null : words.schedule(drug.controlledSchedule);
  return createPortal(
    <div className="print-sheet bg-white text-[9pt] leading-snug text-black">
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th colSpan={9} className="pb-2 text-left font-normal">
              <span className="block text-[14pt] font-bold">{[s.title, facility.name].join(", ")}</span>
              <span className="block text-[12pt] font-bold">{[drugName(drug), schedule].filter(Boolean).join(" · ")}</span>
              <span className="block">{[store.name, s.days(printedDate(days.from), printedDate(days.to)), unit && s.countedIn(unitName(unit, 2))].filter(Boolean).join(" · ")}</span>
            </th>
          </tr>
          <tr>
            {[s.dateAndTime, s.entry, s.patient, s.prescriber].map(title => <th key={title} className={cell}>{title}</th>)}
            {[words.in, words.out, words.balanceColumn].map(title => <th key={title} className={number}>{title}</th>)}
            {[s.by, s.witness].map(title => <th key={title} className={cell}>{title}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className={cell}>{printedDate(days.from)}</td>
            <td className={cell}>{words.broughtForward}</td>
            {[2, 3, 4, 5].map(column => <td key={column} className={cell} />)}
            <td className={number}>{grouped(balanceBefore)}</td>
            <td className={cell} />
            <td className={cell} />
          </tr>
          {lines.map((line, index) => {
            const recorded = new Date(line.at);
            return (
              <tr key={index} className="break-inside-avoid">
                <td className={cell}>{en.dates.dayAndTime(printedDate(businessDate(recorded)), clockTime(recorded))}</td>
                <td className={cell}>
                  {entrySaid(line)}
                  {line.expiresOn !== null && <span className="block">{s.expires(printedDate(line.expiresOn))}</span>}
                </td>
                <td className={cell}>{line.patientHidden ? words.privateRecord : [line.patient?.name, line.patient?.opNumber].filter(Boolean).join(", ")}</td>
                <td className={cell}>{personSaid(line.prescriber)}</td>
                <td className={number}>{line.quantityIn > 0 && grouped(line.quantityIn)}</td>
                <td className={number}>{line.quantityOut > 0 && grouped(line.quantityOut)}</td>
                <td className={number}>{grouped(line.balance)}</td>
                <td className={cell}>{personSaid(line.recordedBy)}</td>
                <td className={cell}>{line.witness}</td>
              </tr>
            );
          })}
          <tr>
            <td className={cell}>{printedDate(days.to)}</td>
            <td className={`${cell} font-bold`}>{s.carriedForward}</td>
            {[2, 3, 4, 5].map(column => <td key={column} className={cell} />)}
            <td className={`${number} font-bold`}>{grouped(total)}</td>
            <td className={cell} />
            <td className={cell} />
          </tr>
          {/* In the table, so the sheet it falls on carries the drug's name too. */}
          <tr className="break-inside-avoid">
            <td colSpan={9} className="pt-10">
              <div className="flex gap-8">
                {[s.checkedBy, s.signature, s.date].map(label => <span key={label} className="flex-1 border-t border-black pt-1">{label}</span>)}
              </div>
              <p className="pt-4">{s.printed(session?.user.name ?? "", en.dates.dayAndTime(printedDate(businessDate(at)), clockTime(at)))}</p>
            </td>
          </tr>
        </tbody>
      </table>
    </div>,
    document.body,
  );
}
