"use client";

import Image from "next/image";

import { useFacilityPicture } from "@/hooks/use-setup";
import { cn } from "@/lib/utils";

/** A logo or letterhead the API keeps, once it is read. One that cannot be read leaves its place empty: the hospital's name is always beside it. */
export function FacilityPicture({ id, alt, className }: { id: string; alt: string; className?: string }) {
  const picture = useFacilityPicture(id);
  return picture.data ? <Picture url={picture.data} alt={alt} className={className} /> : null;
}

/** A picture held in memory, in its own shape and at the size its class gives it. */
export function Picture({ url, alt, className }: { url: string; alt: string; className?: string }) {
  return <Image src={url} alt={alt} width={0} height={0} unoptimized className={cn("object-contain", className)} />;
}
