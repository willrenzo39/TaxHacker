import { Document, Font, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer"
import { existsSync } from "fs"
import path from "path"

// Turns a receipt that sits in the email body (no attachment) into a one-file PDF, so it
// goes through the same AI read and save as an attached receipt.

const MAX_BODY_CHARS = 30_000

// The PDF's built-in Helvetica only knows Western European characters and turns anything else
// (Greek, Cyrillic, many currency signs) into wrong letters that the AI would then misread.
// Inter ships with the app and covers Latin, Greek and Cyrillic. Scripts it lacks, such as
// Chinese or Japanese, are swapped for "?" so a reader sees that something is missing.
const INTER_PATH = path.join(process.cwd(), "public", "fonts", "Inter", "Inter-Regular.otf")
const HAS_INTER = existsSync(INTER_PATH)
if (HAS_INTER) Font.register({ family: "Inter", src: INTER_PATH })
Font.registerHyphenationCallback((word) => [word])

const styles = StyleSheet.create({
  page: { padding: 36, fontFamily: HAS_INTER ? "Inter" : "Helvetica", fontSize: 10, lineHeight: 1.4 },
  header: { marginBottom: 16, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: "#999999" },
  label: { color: "#555555" },
  body: { whiteSpace: "pre-wrap" },
})

// Drops emoji and control characters so they can't garble the page.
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

// Characters Helvetica can show: Latin-1 plus the Windows-1252 extras (euro sign, curly quotes, dashes, bullet)
const WIN_ANSI_EXTRAS = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"

// Swaps any character the page's font can't draw for "?", so the PDF never shows wrong
// letters in its place. With Inter that keeps Latin, Greek, Cyrillic and common symbols.
export function keepDrawableText(text: string, font: "Inter" | "Helvetica"): string {
  if (font === "Inter") {
    return text.replace(/[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]/gu, "?")
  }
  return Array.from(text, (ch) => (ch.charCodeAt(0) <= 0xff || WIN_ANSI_EXTRAS.includes(ch) ? ch : "?")).join("")
}

const FONT: "Inter" | "Helvetica" = HAS_INTER ? "Inter" : "Helvetica"
const pdfText = (text: string) => keepDrawableText(cleanBodyText(text), FONT)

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
            {pdfText(email.from || "")}
          </Text>
          <Text>
            <Text style={styles.label}>Date: </Text>
            {email.date ? email.date.toISOString().slice(0, 10) : ""}
          </Text>
          <Text>
            <Text style={styles.label}>Subject: </Text>
            {pdfText(email.subject || "")}
          </Text>
        </View>
        <Text style={styles.body}>{pdfText(email.text)}</Text>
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
