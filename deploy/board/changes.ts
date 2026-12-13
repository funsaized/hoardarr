import { mark } from "../../src/owner_trace.ts";
// Notifications carry no library data. Every client reads an authorized fresh snapshot on reconnect.
export function boardChanges() {
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder(), boot = crypto.randomUUID();
  let revision = 0;
  function frame(kind: string) {
    return encoder.encode(
      "id: " + boot + ":" + revision + "\ndata: " +
        JSON.stringify({ kind, revision: boot + ":" + revision }) + "\n\n",
    );
  }
  function publish(kind: "catalog" | "live" | "briefs" | "arrivals" | "messages") {
    revision++;
    mark("notice", { generation: revision, clients: clients.size });
    const event = frame(kind);
    for (const client of clients) {
      try {
        if ((client.desiredSize ?? 0) > 0) client.enqueue(event);
        else {
          client.close();
          clients.delete(client);
        }
      } catch {
        clients.delete(client);
      }
    }
  }
  return {
    publish,
    get revision() {
      return boot + ":" + revision;
    },
    get watching() {
      return clients.size > 0;
    },
    stream(headers: Record<string, string>) {
      if (clients.size >= 64) return new Response(null, { status: 503, headers });
      let connection: ReadableStreamDefaultController<Uint8Array>;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            connection = controller;
            clients.add(controller);
            controller.enqueue(frame("sync"));
          },
          cancel() {
            clients.delete(connection);
          },
        }),
        { headers: { ...headers, "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" } },
      );
    },
  };
}
