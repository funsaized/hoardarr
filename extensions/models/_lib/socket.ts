/** Bounded read-only response from a root-owned local observation socket. */
export async function readObservation(path: string, signal: AbortSignal): Promise<unknown> {
  const socket = await Deno.connect({ transport: "unix", path }),
    reader = socket.readable.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  const close = () => {
    try {
      socket.close();
    } catch { /* already closed */ }
  };
  timeout.addEventListener("abort", close, { once: true });
  try {
    timeout.throwIfAborted();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 32768) throw new Error("Observation response exceeds its bound");
      chunks.push(value);
    }
  } finally {
    timeout.removeEventListener("abort", close);
    reader.releaseLock();
    close();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function socketCall(path: string, value: unknown, timeout = 120000) {
  const socket = await Deno.connect({ transport: "unix", path });
  return await sendFrame(socket, value, timeout);
}

/** Send exactly one frame. A connection opened early can already be waiting on its first byte. */
export async function sendFrame(
  socket: Deno.UnixConn,
  value: unknown,
  timeout = 120000,
  first?: Promise<Uint8Array | undefined>,
) {
  const cancel = setTimeout(() => {
    try {
      socket.close();
    } catch { /* closed */ }
  }, timeout);
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(value) + "\n");
    for (let n = 0; n < bytes.length;) n += await socket.write(bytes.subarray(n));
    await socket.closeWrite();
    const buffer = new Uint8Array(1024 * 1024);
    let used = 0;
    if (first) {
      const chunk = await first;
      if (!chunk) throw Error("Library connection closed");
      buffer.set(chunk);
      used = chunk.byteLength;
    }
    while (used < buffer.length) {
      const count = await socket.read(buffer.subarray(used));
      if (count === null) break;
      used += count;
    }
    if (used === buffer.length) throw Error("Library response exceeded its bound");
    return JSON.parse(new TextDecoder().decode(buffer.subarray(0, used)));
  } finally {
    clearTimeout(cancel);
    try {
      socket.close();
    } catch { /* closed */ }
  }
}

/** Consume the inbox agent's newline-framed display previews followed by its final decision. */
export async function streamingSocketCall(
  path: string,
  input: unknown,
  onPreview: (value: string) => Promise<void>,
) {
  const socket = await Deno.connect({ transport: "unix", path });
  const timeout = setTimeout(() => {
    try {
      socket.close();
    } catch { /* closed */ }
  }, 120000);
  try {
    const frame = new TextEncoder().encode(JSON.stringify(input) + "\n");
    for (let offset = 0; offset < frame.length;) {
      offset += await socket.write(frame.subarray(offset));
    }
    await socket.closeWrite();
    let buffer = "", result: unknown;
    for await (const part of socket.readable.pipeThrough(new TextDecoderStream())) {
      buffer += part;
      let end;
      while ((end = buffer.indexOf("\n")) !== -1) {
        if (end > 65536) throw Error("Oversized agent frame");
        const event = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (result !== undefined) throw Error("Unexpected frame after agent decision");
        if (typeof event.preview === "string") await onPreview(event.preview.slice(0, 2000));
        else result = event;
      }
      if (buffer.length > 65536) throw Error("Oversized agent frame");
    }
    if (buffer.trim() || result === undefined) throw Error("Incomplete agent response");
    return result;
  } finally {
    clearTimeout(timeout);
    try {
      socket.close();
    } catch { /* closed */ }
  }
}
