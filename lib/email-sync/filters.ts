import { ImapSearchCriteria } from "./types"

export function attachmentMatchesExtensions(filename: string, allowedExtensions: string[]): boolean {
  if (!filename) return false
  const lower = filename.toLowerCase()
  return allowedExtensions.some((ext) => {
    const normalized = ext.toLowerCase().startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`
    return lower.endsWith(normalized)
  })
}

// Turns the form's comma-separated text into a clean list. Run on submit, not on each keystroke,
// so a trailing comma survives while the next sender is being typed.
export function parseSenderList(text: string): string[] {
  return text
    .split(",")
    .map((sender) => sender.trim())
    .filter(Boolean)
}

// True when the sender is on the list. An entry is a full address ("billing@linear.app") or a
// domain ("linear.app" or "@linear.app"); a domain also covers its subdomains.
export function senderIsListed(fromAddress: string | undefined, senders: string[] | undefined): boolean {
  if (!fromAddress || !senders?.length) return false
  const address = fromAddress.trim().toLowerCase()
  const at = address.lastIndexOf("@")
  if (at < 1) return false
  const domain = address.slice(at + 1)
  return senders.some((raw) => {
    const entry = raw.trim().toLowerCase()
    if (!entry) return false
    if (entry.includes("@") && !entry.startsWith("@")) return entry === address
    const listedDomain = entry.replace(/^@/, "")
    return listedDomain.length > 0 && (domain === listedDomain || domain.endsWith(`.${listedDomain}`))
  })
}

export function buildSearchCriteria(server: { initialSince?: string; lastProcessedUid?: number }): ImapSearchCriteria[] {
  // Once we have a watermark, only fetch newer messages by UID.
  if (server.lastProcessedUid && server.lastProcessedUid > 0) {
    return [["UID", `${server.lastProcessedUid + 1}:*`]]
  }
  // First run: bound the initial grab by the user-chosen "since" date, if valid.
  if (server.initialSince) {
    const since = new Date(server.initialSince)
    if (!isNaN(since.getTime())) {
      return [["SINCE", since]]
    }
  }
  // Default: no window set → scan the entire mailbox.
  return [["ALL"]]
}
