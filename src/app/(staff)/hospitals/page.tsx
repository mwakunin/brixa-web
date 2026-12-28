import type { Metadata } from "next";

import { en } from "@/strings/en";

import { Hospitals } from "./hospitals";

export const metadata: Metadata = { title: en.hospitals.pageTitle };

/** Hospitals, Brixa support's: those on Brixa, and adding one. Built from the Rules board, without a sketch. */
export default function HospitalsPage() {
  return <Hospitals />;
}
