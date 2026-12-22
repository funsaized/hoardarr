/** Read-only presentation. A passing observation grants no permission to write. */
import { assertGuestReady, readGuest } from "../../extensions/models/guest_network.ts";
import type { Config } from "../config.ts";
import type { live } from "./live.ts";

export function fixedSampler(config: Config) {
  // The bundled meter has access to one local endpoint. Do not read a
  // different daemon when the operator selected a custom port or token.
  return config.providers.downloader === "torlink" && !config.torlink.token &&
    /^http:\/\/(127\.0\.0\.1|localhost):9161\/?$/.test(config.torlink.baseUrl);
}

type Rows = Awaited<ReturnType<typeof live>>;
export function sampleChange(a: Rows, b: Rows) {
  return a.length !== b.length || a.some((r, i) => {
    const n = b[i];
    return r.id !== n.id || r.session !== n.session || r.state !== n.state || r.seed !== n.seed ||
      r.recovery !== n.recovery || r.recoveryBlock !== n.recoveryBlock ||
      r.bytes !== n.bytes || r.total !== n.total || r.progress !== n.progress ||
      r.uploaded !== n.uploaded;
  });
}

export async function protection(config: Config, observe = readGuest) {
  const guest = config.guest;
  if (!guest) {
    return config.profile === "demo"
      ? { state: "not applicable", reason: "synthetic installation" }
      : { state: "unconfirmed", reason: "Check the VPN container before using network services" };
  }
  try {
    const reading = await observe({ signal: AbortSignal.timeout(8000) });
    try {
      assertGuestReady(reading, Date.now(), {
        guestInterface: guest.vpnInterface,
        guestProtocol: guest.vpnProtocol,
      });
      return {
        state: "guard ready",
        observedAt: reading.observedAt,
        reason: "Public egress not tested",
      };
    } catch {
      return {
        state: "blocked",
        observedAt: reading.observedAt,
        reason: "Check VPN, interface and egress guard",
      };
    }
  } catch {
    return { state: "unavailable", reason: "No current VPN observation" };
  }
}
