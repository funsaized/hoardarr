export function geometry(s) {
  let { w, h } = s;
  let wide = w >= 112 && h >= 30,
    small = w < 76 || h < 22;
  let left = small ? 0 : wide ? 17 : 15,
    right = wide ? w - 37 : w - 1;
  let bottom = h - (wide ? 6 : 3),
    line = wide ? 1 : small ? h - 8 : h - 10;
  return { wide, small, left, right, bottom, line, end: wide ? bottom : line };
}

// Reserve room for the heading and filter above the posters. Both arrow
// navigation and painting must use the same column count after a resize.
export function filmGrid(m, count) {
  const { left, right, end } = geometry(m);
  const columns = Math.min(count, Math.max(1, Math.floor((right - left - 2) / 19)), 5);
  const tracks = m.route.strip && end >= 24 && count > columns ? 2 : 1;
  return { columns, tracks };
}
