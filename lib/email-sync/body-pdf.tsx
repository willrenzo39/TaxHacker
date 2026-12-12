import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer"

// Turns a receipt that sits in the email body (no attachment) into a one-file PDF, so it
// goes through the same AI read and save as an attached receipt.

const MAX_BODY_CHARS = 30_000

const styles = StyleSheet.create({
  page: { padding: 36, fontFamily: "Helvetica", fontSize: 10, lineHeight: 1.4 },
  header: { marginBottom: 16, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: "#999999" },
  label: { color: "#555555" },
  body: { whiteSpace: "pre-wrap" },
})

// The built-in PDF font covers Latin text only; drop emoji and control characters so they
// can't garble the page.
export function cleanBodyText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/[\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/[\u200B-\u200F\uFEFF]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_BODY_CHARS)
}

export async function renderEmailBodyPdf(email: {
  subject?: string
  from?: string
  date?: Date
  text: string
}): Promise<Buffer> {
  const doc = (
    <Document title={email.subject || "Email receipt"}>
      <Page size="A4" style={styles.page}>
        <View style={styles.header}>
          <Text>
            <Text style={styles.label}>From: </Text>
            {cleanBodyText(email.from || "")}
          </Text>
          <Text>
            <Text style={styles.label}>Date: </Text>
            {email.date ? email.date.toISOString().slice(0, 10) : ""}
          </Text>
          <Text>
            <Text style={styles.label}>Subject: </Text>
            {cleanBodyText(email.subject || "")}
          </Text>
        </View>
        <Text style={styles.body}>{cleanBodyText(email.text)}</Text>
      </Page>
    </Document>
  )
  return renderToBuffer(doc)
}

export function bodyPdfFilename(subject?: string): string {
  const slug = (subject || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
  return `${slug || "email-receipt"}.pdf`
}
