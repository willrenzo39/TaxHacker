"use client"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { parseSenderList } from "@/lib/email-sync/filters"
import { useState } from "react"
import { EmailProvider, EmailServer } from "../page"
import { EMAIL_PROVIDER_PRESETS } from "../presets"

const SYNC_INTERVAL_OPTIONS = [
  { value: 15, label: "Every 15 minutes" },
  { value: 30, label: "Every 30 minutes" },
  { value: 60, label: "Hourly" },
  { value: 360, label: "Every 6 hours" },
  { value: 720, label: "Every 12 hours" },
  { value: 1440, label: "Daily" },
]

type ServerConfigFormProps = {
  server?: EmailServer
  selectedProvider?: EmailProvider | null
  onSubmit: (data: Omit<EmailServer, "id" | "status" | "lastSync" | "addedAt">) => void
  onCancel: () => void
  onBack?: () => void
  isPending: boolean
}

export function ServerConfigForm({
  server,
  selectedProvider,
  onSubmit,
  onCancel,
  onBack,
  isPending,
}: ServerConfigFormProps) {
  const provider = selectedProvider || server?.provider || "gmail"
  const preset = EMAIL_PROVIDER_PRESETS[provider]

  const [formData, setFormData] = useState({
    name: server?.username || "", // Use username as name
    provider: provider,
    host: server?.host || preset?.host || "",
    port: server?.port || preset?.port || 993,
    username: server?.username || "",
    password: "",
    useSSL: server?.useSSL ?? preset?.useSSL ?? true,
    isActive: server?.isActive ?? true,
    allowedExtensions: server?.allowedExtensions || [".pdf", ".jpg", ".jpeg", ".png"],
    syncInterval: server?.syncInterval || 60,
    autoAnalyze: server?.autoAnalyze ?? false,
    autoSave: server?.autoSave ?? false,
    initialSince: server?.initialSince || "",
  })
  // Kept as typed and parsed on submit, so a trailing comma isn't eaten mid-typing
  const [bodyReceiptSendersText, setBodyReceiptSendersText] = useState(
    (server?.bodyReceiptSenders || []).join(", ")
  )

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()

    // Auto-generate name from username if not editing existing server
    const serverData = {
      ...formData,
      bodyReceiptSenders: parseSenderList(bodyReceiptSendersText),
      name: server?.name || formData.username, // Use username as server name
    }

    onSubmit(serverData)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid grid-cols-3 gap-4">
        <div className="col-span-2 space-y-2">
          <Label htmlFor="host">IMAP Host</Label>
          <Input
            id="host"
            value={formData.host}
            onChange={(e) => setFormData((prev) => ({ ...prev, host: e.target.value }))}
            placeholder="imap.gmail.com"
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="port">Port</Label>
          <Input
            id="port"
            type="number"
            value={formData.port}
            onChange={(e) => setFormData((prev) => ({ ...prev, port: parseInt(e.target.value) }))}
            required
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="username">Email Address</Label>
          <Input
            id="username"
            type="email"
            value={formData.username}
            onChange={(e) => setFormData((prev) => ({ ...prev, username: e.target.value }))}
            placeholder="your-email@example.com"
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">
            Password/App Password
            {server && <span className="ml-1 text-xs text-muted-foreground">(leave blank to keep current)</span>}
          </Label>
          <Input
            id="password"
            type="password"
            value={formData.password}
            onChange={(e) => setFormData((prev) => ({ ...prev, password: e.target.value }))}
            placeholder="Your app password"
            required={!server}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="extensions">Allowed File Extensions (comma-separated)</Label>
          <Input
            id="extensions"
            value={formData.allowedExtensions.join(", ")}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                allowedExtensions: e.target.value
                  .split(",")
                  .map((ext) => ext.trim())
                  .filter(Boolean),
              }))
            }
            placeholder=".pdf, .jpg, .png, .docx"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="syncInterval">Sync frequency</Label>
          <Select
            value={String(formData.syncInterval)}
            onValueChange={(value) => setFormData((prev) => ({ ...prev, syncInterval: parseInt(value) }))}
          >
            <SelectTrigger id="syncInterval">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SYNC_INTERVAL_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={String(opt.value)}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="initialSince">
          Fetch emails since
          <span className="ml-1 text-xs text-muted-foreground">(blank = entire mailbox; only applies to the first sync)</span>
        </Label>
        <Input
          id="initialSince"
          type="date"
          value={formData.initialSince}
          onChange={(e) => setFormData((prev) => ({ ...prev, initialSince: e.target.value }))}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="bodyReceiptSenders">Senders whose receipts are in the email body (comma-separated)</Label>
        <Input
          id="bodyReceiptSenders"
          value={bodyReceiptSendersText}
          onChange={(e) => setBodyReceiptSendersText(e.target.value)}
          placeholder="receipts@example.com, example.com"
        />
        <p className="text-xs text-muted-foreground">
          An email from one of these with no attachment is saved as a PDF of its text and imported like an
          attachment. A domain covers its subdomains. Leave empty to import attachments only.
        </p>
      </div>

      <div className="flex items-start space-x-2">
        <Checkbox
          id="autoAnalyze"
          checked={formData.autoAnalyze}
          onCheckedChange={(checked) =>
            setFormData((prev) => ({ ...prev, autoAnalyze: checked === true, autoSave: checked === true && prev.autoSave }))
          }
        />
        <Label htmlFor="autoAnalyze" className="leading-snug">
          Read new attachments with AI as they arrive
          <span className="block text-xs text-muted-foreground">
            Uses one AI scan per attachment. Results wait in Unsorted for you to check.
          </span>
        </Label>
      </div>

      <div className="flex items-start space-x-2">
        <Checkbox
          id="autoSave"
          checked={formData.autoSave}
          disabled={!formData.autoAnalyze}
          onCheckedChange={(checked) => setFormData((prev) => ({ ...prev, autoSave: checked === true }))}
        />
        <Label htmlFor="autoSave" className="leading-snug">
          Save complete receipts as expenses
          <span className="block text-xs text-muted-foreground">
            Saves only when the AI read a total, a date and a merchant and no matching expense exists. Foreign
            currency is converted at the receipt date&apos;s rate. Everything else waits in Unsorted. Saved ones are
            noted &quot;Auto-saved from email&quot; so you can check them.
          </span>
        </Label>
      </div>

      <div className="flex justify-between pt-4">
        {onBack && (
          <Button type="button" variant="outline" onClick={onBack}>
            ← Back
          </Button>
        )}
        <div className="flex space-x-2 ml-auto">
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={isPending}>
            {isPending ? "Saving..." : server ? "Update Server" : "Add Server"}
          </Button>
        </div>
      </div>
    </form>
  )
}
