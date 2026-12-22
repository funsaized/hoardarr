import { z } from "npm:zod@4.5.1";
import { digest, PublicLink } from "./briefs.ts";

export const Subject = z.string().regex(/^[mse]-[1-9][0-9]{0,15}$/);
export const ArtworkUrl = PublicLink.refine((url) => {
  const { hostname, pathname, port } = new URL(url);
  return !port && (
    (hostname === "static.tvmaze.com" && pathname.startsWith("/uploads/images/")) ||
    (hostname === "image.tmdb.org" && /^\/t\/p\/w(?:185|342|500|780)\//.test(pathname))
  );
}, "Choose a JPEG from the TVmaze or TMDB image service");
export const ArtworkChoice = z.strictObject({
  subject: Subject,
  source: ArtworkUrl,
  attribution: z.string().trim().min(1).max(200),
});
const Hex = z.string().regex(/^[a-f0-9]{64}$/);
// Compare the owner's choice, including a pin still waiting to be fetched.
// Provider refreshes of the rendered image do not change this revision.
export const ArtworkEdit = ArtworkChoice.extend({
  source: ArtworkUrl.refine(
    (value) => !/[?#]/.test(value),
    "Use the image path without credentials, a query or a fragment",
  ),
  revision: Hex.nullable().optional(),
});
export const ArtworkReset = z.strictObject({
  subject: Subject,
  reset: z.literal(true),
  revision: Hex,
});
export const ArtworkUpdate = z.union([ArtworkEdit, ArtworkReset]);
// A reset is retained as evidence. It invalidates an older pin even if the provider is offline.
export const ArtworkSelection = z.strictObject({
  subject: Subject,
  source: ArtworkUrl.optional(),
  attribution: ArtworkChoice.shape.attribution.optional(),
  reset: z.literal(true).optional(),
}).refine((value) =>
  value.reset ? !value.source && !value.attribution : !!value.source && !!value.attribution
);
export function artworkRevision(raw: unknown) {
  if (ArtworkSelection.parse(raw).reset) return null;
  const choice = ArtworkChoice.parse(raw);
  return digest([choice.subject, choice.source, choice.attribution]);
}
export const ArtworkRecord = ArtworkChoice.extend({
  role: z.enum(["poster", "still"]),
  language: z.string().nullable(),
  digest: Hex,
  thumbnail: Hex,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  override: z.boolean(),
  checkedAt: z.iso.datetime(),
  creditUrl: PublicLink,
  terms: PublicLink,
});
export const ArtworkAsset = z.object({
  digest: Hex,
  jpeg: z.base64().max(500000),
});

export function jpegDimensions(bytes: Uint8Array) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw Error("JPEG image required");
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 8 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    const size = data.getUint16(at + 2);
    if (size < 2 || at + size + 2 > bytes.length || marker === 0xda) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
      const width = data.getUint16(at + 7), height = data.getUint16(at + 5);
      if (width < 1 || height < 1 || width > 4096 || height > 4096) break;
      return { width, height };
    }
    at += size + 2;
  }
  throw Error("Unsupported image dimensions");
}
