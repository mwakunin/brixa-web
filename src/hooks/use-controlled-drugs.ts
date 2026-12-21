"use client";

import { useQuery } from "@tanstack/react-query";

import type { Days, Register } from "@/lib/controlled-drugs";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

export const controlledDrugsKey = ["controlled-drugs"] as const;

/** The most entries the API gives in one read of the register (its `REGISTER_PAGE`). */
const REGISTER_PAGE = 500;

/** The drugs controlled here, by name, with each store's balance (`GET /controlled-drugs`): it names no patient, so it is not audited. Read each time the desk is opened: a delivery or a hand-over just made moved the balance. */
export function useControlledDrugs() {
  return useQuery({
    queryKey: controlledDrugsKey,
    queryFn: async () => (await unwrap(api.GET("/controlled-drugs"))).drugs,
    refetchOnMount: "always",
  });
}

/**
 * A drug's register in a store over the days asked for, every entry of it
 * (`GET /controlled-register`, 500 at a time). It names patients, so each
 * read is audited: read when it is opened or asked for again, and never
 * because the window was looked at.
 */
export function useRegister(drugCode: string, storeId: string, { from, to }: Days) {
  return useQuery({
    queryKey: ["controlled-register", storeId, drugCode, from, to],
    queryFn: async () => {
      const read = (offset: number) => unwrap(api.GET("/controlled-register", { params: { query: { drugCode, storeId, from, to, offset } } }));
      const register: Register = await read(0);
      for (let last = register.lines.length; last === REGISTER_PAGE;) {
        const { lines } = await read(register.lines.length);
        register.lines.push(...lines);
        last = lines.length;
      }
      return register;
    },
    // Days shown a moment ago are read again too.
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
