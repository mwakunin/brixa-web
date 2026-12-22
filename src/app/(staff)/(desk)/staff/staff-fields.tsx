"use client";

import { useId } from "react";

import type { MembershipRole } from "@/lib/facility";
import type { LicenceDraft, LicenceProblems, Profession } from "@/lib/staff";

import { Pressed } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { roleNames } from "@/lib/facility";
import { councilFor, keptRoles, OFFERED_ROLES, professionsOf } from "@/lib/staff";
import { en } from "@/strings/en";

const words = en.staffDesk.member;

/** The roles given here, each pressed on or off; one held that the desk does not offer is named, and kept. */
export function RoleChoice({ legend, roles, onChange, problem, disabled }: {
  legend: string;
  roles: readonly MembershipRole[];
  onChange: (roles: MembershipRole[]) => void;
  problem?: string;
  disabled?: boolean;
}) {
  const problemId = useId();
  const kept = keptRoles(roles);
  return (
    <fieldset className="flex min-w-0 flex-col gap-2.5" aria-describedby={problem ? problemId : undefined}>
      <legend className="pb-2.5 text-lg font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {OFFERED_ROLES.map(role => (
          <Pressed
            key={role}
            pressed={roles.includes(role)}
            disabled={disabled}
            describedBy={problem ? problemId : undefined}
            onClick={() => onChange(roles.includes(role) ? roles.filter(one => one !== role) : [...roles, role])}
          >
            {en.roles[role]}
          </Pressed>
        ))}
      </div>
      {kept.length > 0 && <p className="text-secondary-foreground">{words.alsoKept(roleNames(kept))}</p>}
      {problem && <p id={problemId} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
    </fieldset>
  );
}

/**
 * A practising licence, for roles that need one: its number and last valid
 * day, and the profession it is held in only when the roles span two.
 */
export function LicenceFields({ roles, licence, onChange, problems, today, disabled }: {
  roles: readonly MembershipRole[];
  licence: LicenceDraft;
  onChange: (licence: LicenceDraft) => void;
  problems: LicenceProblems;
  today: string;
  disabled?: boolean;
}) {
  const professionProblem = useId();
  const professions = professionsOf(roles);
  return (
    <div className="flex flex-col gap-4">
      {professions.length > 1 && (
        <fieldset className="flex min-w-0 flex-col" aria-describedby={problems.profession ? professionProblem : undefined}>
          <legend className="pb-2.5 font-semibold">{words.profession}</legend>
          <div className="flex flex-wrap gap-2">
            {professions.map((profession: Profession) => (
              <Pressed
                key={profession}
                pressed={licence.profession === profession}
                disabled={disabled}
                describedBy={problems.profession ? professionProblem : undefined}
                onClick={() => onChange({ ...licence, profession })}
              >
                {words.professions[profession]}
              </Pressed>
            ))}
          </div>
          {problems.profession && <p id={professionProblem} data-problem className="pt-1.5 text-sm font-semibold text-problem-foreground">{words.problems.profession}</p>}
        </fieldset>
      )}
      <div className="grid grid-cols-2 items-start gap-4">
        <TextField
          label={words.licenceNumber(councilFor(roles, licence.profession))}
          autoComplete="off"
          required
          disabled={disabled}
          value={licence.number}
          problem={problems.number ? words.problems.number : undefined}
          onChange={event => onChange({ ...licence, number: event.target.value })}
        />
        <TextField
          label={words.lastValidDay}
          type="date"
          required
          min={today}
          disabled={disabled}
          value={licence.expiresOn}
          problem={problems.expiresOn ? words.problems.expiresOn : undefined}
          onChange={event => onChange({ ...licence, expiresOn: event.target.value })}
        />
      </div>
    </div>
  );
}
