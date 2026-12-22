/** Local preference changes have no budget, grant or provider side effects. */
import { z } from "npm:zod@4.5.1";
import { canonical, digest, type Pick } from "./briefs.ts";
import { Taste } from "./curator.ts";
import { movieCatalogId, MovieSubject } from "./catalog_identity.ts";

export const PreferenceChange = z.strictObject({
  action: z.enum(["+", "-", "undo", "forget", "clear", "preferences"]),
  subject: MovieSubject.optional(),
  revision: z.int().nonnegative(),
  preferences: Taste.shape.preferences.unwrap().optional(),
}).refine((x) =>
  (x.action === "preferences") === (x.preferences !== undefined) &&
  !["clear", "preferences"].includes(x.action) === !!x.subject
);
export type PreferenceChange = z.infer<typeof PreferenceChange>;

export function preferenceChange(
  raw: unknown,
  input: PreferenceChange,
  films: Record<string, unknown>[],
  picks: z.infer<typeof Pick>[],
  at: string,
) {
  const { action, subject: target, revision, preferences } = PreferenceChange.parse(input);
  const taste = Taste.parse(raw ?? {});
  if (revision !== taste.revision) throw Error("Taste revision changed");
  if (action === "clear") return Taste.parse({ revision: revision + 1 });
  if (action === "preferences") {
    return Taste.parse({ ...taste, preferences, undo: undefined, revision: revision + 1 });
  }
  const previous = taste.votes.find((v) => v.target === target);
  const remaining = taste.votes.filter((v) => v.target !== target);
  if (action === "undo") {
    if (!taste.undo || taste.undo.target !== target) throw Error("Vote changed");
    if (taste.undo.previous) remaining.push(taste.undo.previous);
  }
  if (action === "forget" && !previous) throw Error("Vote changed");
  const vote = action === "+" || action === "-";
  if (vote) {
    const matches = films.filter((r) => "m-" + movieCatalogId(r) === target);
    if (matches.length !== 1) throw Error("Unknown catalog identity");
    const { tmdbId, localId } = matches[0];
    const source = picks.find((p) =>
      (tmdbId != null ? p.tmdbId === tmdbId : localId != null && p.localId === localId) &&
      p.evidence.some((e) => e.claims.includes("genre"))
    );
    if (previous?.vote === action) return taste;
    if (remaining.length >= 256) throw Error("Forget a vote before adding more");
    remaining.push({
      target: target!,
      vote: action,
      at,
      genres: source?.genres.map(canonical) ?? [],
      evidence: digest([target, source ?? null]),
    });
  }
  return Taste.parse({
    revision: revision + 1,
    votes: remaining,
    preferences: taste.preferences,
    undo: vote ? { target, previous } : undefined,
  });
}
