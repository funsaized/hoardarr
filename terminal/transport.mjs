export async function call(path, frame) {
  const socket = await Deno.connect({ transport: "unix", path });
  const timer = setTimeout(() => {
    try {
      socket.close();
    } catch {}
  }, 60000);
  try {
    let data = new TextEncoder().encode(JSON.stringify(frame) + "\n");
    if (data.length > 32768) throw Error();
    while (data.length) data = data.subarray(await socket.write(data));
    const bytes = new Uint8Array(1048576);
    let n = 0;
    while (n < bytes.length) {
      const count = await socket.read(bytes.subarray(n));
      if (!count) throw Error();
      n += count;
      if (bytes[n - 1] === 10) {
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, n)));
      }
    }
    throw Error();
  } finally {
    clearTimeout(timer);
    try {
      socket.close();
    } catch { /* timed out */ }
  }
}

export function persist(root, file, frame) {
  const tmp = file + "." + crypto.randomUUID();
  const out = Deno.openSync(tmp, { createNew: true, write: true, mode: 0o600 });
  try {
    let bytes = new TextEncoder().encode(JSON.stringify(frame));
    while (bytes.length) bytes = bytes.subarray(out.writeSync(bytes));
    out.syncSync();
  } finally {
    out.close();
  }
  Deno.renameSync(tmp, file);
  const dir = Deno.openSync(root);
  try {
    dir.syncSync();
  } finally {
    dir.close();
  }
}
