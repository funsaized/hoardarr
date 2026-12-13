// An image is resolved by catalog identity. The title and year remain visible without art.
export function jacket(el, row, klass, full = false) {
  const artwork = row?.artwork;
  return artwork
    ? el("img", {
      class: klass,
      src: full ? artwork.full : artwork.thumbnail,
      alt: "",
      width: artwork.width,
      height: artwork.height,
      loading: full ? "eager" : "lazy",
      decoding: "async",
    })
    : null;
}
