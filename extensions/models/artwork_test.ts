import { deepStrictEqual, equal, throws } from "node:assert/strict";
import { ArtworkUrl, jpegDimensions } from "./_lib/artwork.ts";

Deno.test("Artwork reads dimensions and rejects non-JPEG or oversized inputs", () => {
  const jpeg = Uint8Array.of(255, 216, 255, 192, 0, 8, 8, 1, 144, 0, 200, 1, 255, 217);
  deepStrictEqual(jpegDimensions(jpeg), { width: 200, height: 400 });
  throws(() => jpegDimensions(Uint8Array.of(137, 80, 78, 71)), /JPEG/);
  jpeg[9] = 255;
  throws(() => jpegDimensions(jpeg), /dimensions/);
});

Deno.test("Artwork only accepts HTTPS images on the configured CDN paths", () => {
  for (
    const url of [
      "https://image.tmdb.org/t/p/w500/film.jpg",
      "https://static.tvmaze.com/uploads/images/medium_portrait/1/film.jpg",
    ]
  ) equal(ArtworkUrl.safeParse(url).success, true);
  for (
    const url of [
      "http://image.tmdb.org/t/p/w500/film.jpg",
      "https://image.tmdb.org:10000/t/p/w500/film.jpg",
      "https://image.tmdb.org@127.0.0.1/t/p/w500/film.jpg",
      "https://static.tvmaze.com/private",
    ]
  ) equal(ArtworkUrl.safeParse(url).success, false);
});
