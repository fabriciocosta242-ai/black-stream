// Sample existing receiver stats, never open an extra poll or restart audio.
export class DesktopDecodeGuard {
  private last: {received: number; decoded: number; since: number; attempts: number} | null = null;

  sample(received: number | null | undefined, decoded: number | null | undefined, now: number): boolean {
    if (received == null || decoded == null || !Number.isSafeInteger(received) ||
        !Number.isSafeInteger(decoded) || received < 0 || decoded < 0) {
      this.last = null;
      return false;
    }
    const last = this.last;
    if (!last || received < last.received || decoded !== last.decoded) {
      this.last = {received, decoded, since: now, attempts: 0};
      return false;
    }
    if (received === last.received) {
      last.since = now;
      return false;
    }
    last.received = received;
    if (last.attempts >= 2 || now - last.since < 3000) return false;
    last.attempts++;
    last.since = now;
    return true;
  }
}

// Ignore the cached tab echoed by mini-black-ready until the main renderer
// acknowledges the click. Expire the guard if the command was lost.
export class MiniTabSelection {
  private pending?: {tab: string; until: number};
  select(tab: string, now: number) {
    this.pending = {tab, until: now + 1500};
  }
  accept(tab: string | undefined, now: number) {
    if (this.pending && this.pending.tab !== tab && now < this.pending.until) return false;
    this.pending = undefined;
    return true;
  }
}
