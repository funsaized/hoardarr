/** Produce transfer observations on a separate event loop, independent of the reader. */
const receiver = globalThis as unknown as {
  onmessage: (event: MessageEvent<Int32Array>) => void;
  postMessage: (value: unknown) => void;
};
receiver.onmessage = ({ data }) => {
  // Request sub-millisecond intervals even on runtimes that clamp JS timers.
  // This is a stress source. Record actual overlaps and ticks on the reader.
  const advance = () => {
    for (let i = 0; i < 128; i++) {
      const prior = Atomics.add(data, 0, 1);
      Atomics.notify(data, 0);
      if (prior === 0) receiver.postMessage("ready");
      Atomics.wait(data, 0, prior + 1, 0.1);
    }
    setTimeout(advance, 0);
  };
  advance();
};
