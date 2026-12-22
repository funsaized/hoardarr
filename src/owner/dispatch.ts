/** A broker-only header precedes one unchanged command. A spare gets EOF on shutdown.
 * Limit both lines before decoding. No public socket can supply the header.
 */
export async function dispatch(input: ReadableStream<Uint8Array>) {
  const data = new Uint8Array(37 + 32768);
  let n = 0;
  for await (const chunk of input) {
    if (n + chunk.length > data.length) throw Error("Oversized dispatch");
    data.set(chunk, n);
    n += chunk.length;
  }
  if (!n) return;
  const boundary = data.indexOf(10);
  if (
    boundary < 0 || boundary > 36 || n - boundary - 1 > 32768 || data[n - 1] !== 10 ||
    data.indexOf(10, boundary + 1) !== n - 1
  ) throw Error("Malformed dispatch");
  const decode = new TextDecoder("utf-8", { fatal: true });
  const revision = decode.decode(data.subarray(0, boundary));
  if (revision && revision !== "unavailable" && !/^[a-f0-9-]{36}$/i.test(revision)) {
    throw Error("Malformed revision");
  }
  const frame = JSON.parse(decode.decode(data.subarray(boundary + 1, n)));
  return { revision, frame };
}
