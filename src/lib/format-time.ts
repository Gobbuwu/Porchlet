/** "2026-12-28 13:20 UTC". The server doesn't know the reader's time zone, so it names the one it uses. */
export function formatTime(timestamp: string): string {
  return `${new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
