// The native socket admits four service instances. Keep two available for foreground commands.
export function librarySocket<Frame, Result>(send: (frame: Frame) => Promise<Result>) {
  const reads = new Map<string, Promise<Result>>();
  const waiting: (() => void)[] = [];
  let active = 0, commands = 0;

  return (frame: Frame, coalesce: boolean): Promise<Result> => {
    if (!coalesce) {
      if (commands >= 2) return Promise.reject(Error("Library command limit reached"));
      commands++;
      return send(frame).finally(() => commands--);
    }

    const key = JSON.stringify(frame);
    const shared = reads.get(key);
    if (shared) return shared;
    if (reads.size >= 14) return Promise.reject(Error("Library read queue is full"));
    const result = new Promise<Result>((resolve, reject) => {
      const read = () => {
        active++;
        void send(frame).then(resolve, reject).finally(() => {
          active--;
          waiting.shift()?.();
        });
      };
      if (active < 2) read();
      else waiting.push(read);
    }).finally(() => reads.delete(key));
    reads.set(key, result);
    return result;
  };
}
