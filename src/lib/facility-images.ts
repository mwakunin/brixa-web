import type { FacilityDetails } from "@/lib/setup";

/**
 * The hospital's logo and letterhead, apart from the screens that show them.
 * A picture chosen is drawn afresh here, at the size the API keeps, before
 * it is sent: a photo of several megabytes becomes a small file, which a
 * slow connection can carry before the write stops waiting for its answer.
 * The API checks the picture, draws it afresh again, and refuses.
 */

export type ImageKind = "logo" | "letterhead";

/** The id of the picture in use now, or null. */
export function imageInUse(facility: Pick<FacilityDetails, "logoId" | "letterheadId">, kind: ImageKind): string | null {
  return kind === "logo" ? facility.logoId : facility.letterheadId;
}

/** A picture chosen: the file's name, and the picture as it is shown and sent, a data URL. */
export interface Picture { name: string; url: string }

/** How large each is sent, and as what: a logo keeps its clear background. */
const SENT = {
  logo: { width: 400, height: 400, type: "image/png" },
  letterhead: { width: 1600, height: 1600, type: "image/jpeg" },
} as const;

/** The size a picture is sent at: made to fit, in its own shape, and never larger than it is. */
export function sentSize(kind: ImageKind, { width, height }: { width: number; height: number }): { width: number; height: number } {
  const scale = Math.min(1, SENT[kind].width / width, SENT[kind].height / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The picture in base64, as the API takes it. */
export function base64Of(picture: Picture): string {
  return picture.url.slice(picture.url.indexOf(",") + 1);
}

/** Reads the file chosen, or gives null when the browser cannot open it as a picture. */
export async function readPicture(kind: ImageKind, file: File): Promise<Picture | null> {
  const opened = await createImageBitmap(file).catch(() => null);
  if (!opened)
    return null;
  const { width, height } = sentSize(kind, opened);
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d");
  if (!context)
    return null;
  if (kind === "letterhead") {
    // A JPEG has no clear background: what was clear would be black.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingQuality = "high";
  context.drawImage(opened, 0, 0, width, height);
  opened.close();
  return { name: file.name, url: canvas.toDataURL(SENT[kind].type, 0.95) };
}

/** A picture the API gave, as a page shows it. */
export function shownPicture(bytes: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(bytes);
  });
}
