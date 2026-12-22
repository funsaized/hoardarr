/** Extend the installed TMDB integration with isolated, scoped request metadata. */
import { ResolutionSchema, ResolveArgs, TargetsArgs, TargetsResult } from "./_lib/requests.ts";
import { z } from "npm:zod@4.5.1";
import {
  type MetadataContext,
  requestTargets,
  resolveTitle,
  tmdbReader,
} from "./_lib/request_metadata.ts";

const LocalMovie = z.object({
  catalogId: z.number().int().positive(),
  localId: z.uuid(),
  imdbId: z.string().regex(/^tt[0-9]{7,12}$/),
});
const LinkBatch = z.object({ movies: z.array(LocalMovie).max(20) });
const LinkedMovie = LocalMovie.extend({ tmdbId: z.number().int().positive() });

/** Resolve request titles, aliases, artwork and targets through the TMDB provider. */
export const extension = {
  type: "@keeb/tmdb-lookup",
  resources: {
    movieArtwork: {
      schema: z.object({
        id: z.number().int().positive(),
        poster: z.string().regex(/^\/[A-Za-z0-9_-]+\.jpg$/i).nullable(),
        language: z.string().nullable(),
      }),
      description: "Poster path tied to the queried TMDB movie identity",
      lifetime: "30d",
      garbageCollection: 2,
    },
    movieAliasEvidence: {
      schema: z.object({ movies: z.array(LinkedMovie), checkedAt: z.iso.datetime() }),
      description: "Exact movie matches returned for confirmed IMDb IDs",
      lifetime: "30d",
      garbageCollection: 2,
    },
    requestResolution: {
      schema: ResolutionSchema,
      description: "Request title candidates; never acquisition discoveries",
      lifetime: "30d",
      garbageCollection: 20,
    },
    requestTargets: {
      schema: TargetsResult,
      description: "Complete scoped request targets or a retryable metadata failure",
      lifetime: "infinite",
      garbageCollection: 20,
    },
  },
  methods: [{
    movieArtwork: {
      description: "Read poster metadata for one confirmed movie ID.",
      arguments: z.object({ id: z.number().int().positive() }),
      execute: async ({ id }: { id: number }, ctx: MetadataContext) => {
        const response = z.object({
          id: z.number(),
          poster_path: z.string().regex(/^\/[A-Za-z0-9_-]+\.jpg$/i).nullable(),
          original_language: z.string().nullable(),
        }).parse(await tmdbReader(ctx)("/movie/" + id));
        if (response.id !== id) throw Error("Artwork provider identity differs");
        return {
          dataHandles: [
            await ctx.writeResource("movieArtwork", "artwork-" + id, {
              id,
              poster: response.poster_path,
              language: response.original_language,
            }),
          ],
        };
      },
    },
  }, {
    findMovieAliases: {
      description: "Resolve confirmed IMDb aliases to TMDB movie IDs.",
      arguments: LinkBatch,
      execute: async ({ movies }: z.infer<typeof LinkBatch>, ctx: MetadataContext) => {
        const read = tmdbReader(ctx), verified = [];
        for (const movie of movies) {
          const response = z.object({
            movie_results: z.array(z.object({ id: z.number().int().positive() })),
          }).parse(await read("/find/" + movie.imdbId + "?external_source=imdb_id"));
          if (response.movie_results.length === 1) {
            verified.push({ ...movie, tmdbId: response.movie_results[0].id });
          }
        }
        return {
          dataHandles: [
            await ctx.writeResource("movieAliasEvidence", "movie-alias-evidence", {
              movies: verified,
              checkedAt: new Date().toISOString(),
            }),
          ],
        };
      },
    },
  }, {
    resolveTitle: {
      description: "Resolve a movie or series to explicit TMDB candidates without queueing media",
      arguments: ResolveArgs,
      execute: resolveTitle,
    },
  }, {
    requestTargets: {
      description: "Expand a bounded batch of requests into complete, isolated target sets",
      arguments: TargetsArgs,
      execute: requestTargets,
    },
  }],
};
