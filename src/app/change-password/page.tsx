import type { Metadata } from "next";

import { firstParam, safeNext } from "@/lib/navigation";
import { en } from "@/strings/en";

import { ChangePassword } from "./change-password";

export const metadata: Metadata = { title: en.changePassword.title };

/**
 * Changing your own password, from your name at the top of every desk and of
 * Hospitals. `?next=` is the desk they came from, to go back to. Built from
 * the Rules board without a sketch: it is plumbing, like signing in.
 */
export default async function ChangePasswordPage({ searchParams }: PageProps<"/change-password">) {
  const { next } = await searchParams;
  return <ChangePassword next={safeNext(firstParam(next))} />;
}
