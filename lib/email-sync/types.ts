export type ImapAttachment = {
  filename: string
  contentType: string
  content: Buffer
  size: number
}

export type ImapMessage = {
  uid: number
  messageId?: string
  subject?: string
  from?: string
  date?: Date
  // Bare sender address, lower case (from the From header)
  fromAddress?: string
  // Plain-text body (mailparser builds it from the HTML part when there is no text part)
  text?: string
  attachments: ImapAttachment[]
}

export type ImapConnectConfig = {
  user: string
  password: string
  host: string
  port: number
  tls: boolean
}

export type ImapSearchCriteria = Array<string | string[] | Date>

export type EmailServer = {
  id: string
  username: string
  password: string
  host: string
  port: number
  useSSL: boolean
  isActive: boolean
  lastProcessedUid?: number
  allowedExtensions: string[]
  lastSyncedAt?: string
  syncInterval?: number
  // Read each new attachment with the AI as soon as it arrives (off unless switched on per mailbox).
  autoAnalyze?: boolean
  // Save a complete, new expense straight away after the AI read (needs autoAnalyze; off by default).
  autoSave?: boolean
  // Senders (addresses or domains) whose receipts sit in the email body with no attachment.
  // A listed sender's email with no matching attachment is turned into a PDF and imported.
  bodyReceiptSenders?: string[]
  status: string
}

export type ImapClient = {
  fetchMessages: (config: ImapConnectConfig, criteria: ImapSearchCriteria[]) => Promise<ImapMessage[]>
}

export type SyncResult = {
  serverId: string
  processed: number
  // Of processed: receipts taken from the email body
  fromBody?: number
  lastProcessedUid?: number
  status: "connected" | "error"
  errorMessage?: string
  // Only set when the mailbox has autoAnalyze on.
  analysis?: AnalysisSummary
}

export type AnalysisSummary = {
  analyzed: number
  failed: number
  skipped: number
  tokensUsed: number
  // Only counted when the mailbox has autoSave on: saved as expenses / left in Unsorted for a check.
  saved: number
  kept: number
}
