import Image from "next/image";

import { en } from "@/strings/en";

/** The logo at the left of the desks' header. Pulled left by the margin inside its file, so its B lines up with the desk below. */
export function HeaderLogo() {
  return <Image src="/logo.svg" alt={en.app.name} width={157} height={40} loading="eager" className="-ml-1.5 flex-none" />;
}

/** The logo above an invitation, a password reset and the pages like them. */
export function Brand() {
  return <Image src="/logo.svg" alt={en.app.name} width={300} height={76} loading="eager" />;
}

/** The logo with what the letters stand for, above the sign-in form alone: smaller than this, the line cannot be read. */
export function BrandWithTagline() {
  return <Image src="/logo-tagline.svg" alt={en.app.nameInFull} width={420} height={144} loading="eager" className="h-auto max-w-full" />;
}
