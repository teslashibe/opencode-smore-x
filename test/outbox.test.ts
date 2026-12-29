import { expect, mock, test } from "bun:test"
import { SubmitRejected } from "../gui/api"
import { listsPath } from "../gui/lists"
import { applyReceipt, contextPath, displayStatus, issue, parseQueue, postLink, queuePath, update, visibleItems } from "../gui/queue"
import { encodeWav, prepareSpeech, speechEdit } from "../gui/voice"

mock.module("@opencode/plugin", () => ({ default: { defineWindow: (fn: Function) => fn } }))
mock.module("@opencode/ui", () => ({ default: new Proxy({}, {
  get: (_, kind) => (...args: unknown[]) => ({ kind, args }),
}) }))
const { setup } = await import("../gui/init")

function sample() {
  const items = ["one", "two"].map((id, i) => ({
    id, handle: `@${id}`, postUrl: `https://x.com/${id}/status/${i + 1}`,
    originalPost: `Question ${id}?`, replyText: `Reply ${id}`, dmText: `Private ${id}`, mode: i ? "reply" : "both", status: "pending",
  }))
  return JSON.stringify({ channel: "x", sender: { handle: "@from", connectionId: "c", accountId: "a" }, items })
}

function signal() {
  const listeners = new Set<Function>()
  return {
    Connect(fn: Function) { listeners.add(fn); return { Disconnect() { listeners.delete(fn) } } },
    Fire(...args: any[]) { listeners.forEach(fn => fn(...args)) },
    Version: () => 1,
  }
}

function recording(volume = 3200) {
  const wav = Buffer.alloc(44 + 32000)
  wav.write("RIFF")
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  for (let i = 0; i < 8000; i++) wav.writeInt16LE(Math.round(volume * Math.sin(i / 8)), 44 + i * 2)
  return wav
}

function editor() {
  let value = "", start = 0, stop = 0
  return {
    Changed: signal(), KeyPressed: signal(), Focus() {}, Version: () => value.length,
    Text: () => value,
    SetText(s: string) { value = s; start = stop = s.length },
    SelectionUtf16: () => ({ start, stop }),
    SetSelectionUtf16(a: number, b: number) { start = a; stop = b },
    SelectAll() { start = 0; stop = value.length },
    Insert(s: string) {
      value = value.slice(0, start) + s + value.slice(stop)
      start = stop = start + s.length
      this.Changed.Fire(value)
    },
  }
}

const settle = () => new Promise(resolve => setImmediate(resolve))
const sender = { handle: "@from", connectionId: "c", accountId: "a", userId: "123", sentRepliesCount: 0 }

async function host(raw = sample(), live = false, signedIn = true, saved = new Map<string, any>()) {
  const timers = new Set<Function>()
  let activeTimer: Function | undefined
  globalThis.task = {
    delay(_sec: number, fn: Function) {
      timers.add(fn)
      return { cancel() {
        if (activeTimer === fn) h.selfCancellations++
        timers.delete(fn)
      } }
    },
    defer: queueMicrotask,
    wait: settle,
  }
  const h = {
    commands: [] as CommandSpec[], toggled: [] as string[], panel: undefined as any, review: undefined as any, reviewing: false, disposing: signal(),
    settings: { deviceId: "", live }, choice: "", options: [] as any[], level: signal(),
    record: recording(), cancelled: 0, connected: true,
    session: { id: "ses_1", title: "Review", serverId: "local", directory: "/one" },
    afterWrite: undefined as any, denied: false, context: "{}", lists: "", saved,
    files: new Map([["/one", raw], ["/two", sample()]]),
    copied: [] as string[], dialogs: [] as any[], requests: [] as any[], calls: [] as any[], selfCancellations: 0,
    confirm: async () => true, fileChanged: signal(), accountChanged: signal(), binding: signedIn ? "account" : "", senders: [{ ...sender }],
    approvals: [] as any[], reviewReply: async () => "11111111-2222-4333-8444-555555555555",
    searches: [] as any[], results: { output: { data: [] } } as any, drafts: [] as any[], fact: "One detail",
    draftResult: { draft_id: "draft", platform: "x", type: "reply", state: "ready",
      options: [{ body: "A draft to review.", facts: { local_check: "pass" } }] } as any,
    response: async (): Promise<any> => ({ batch_id: "batch" }),
    delivery: "queued", reads: [] as string[], mutateReceipt: (_receipt: any) => {},
    async tick() {
      for (const fn of [...timers]) if (timers.delete(fn)) {
        activeTimer = fn
        try { await fn() } finally { activeTimer = undefined }
      }
      await settle()
    },
    disk() { return JSON.parse(this.files.get(this.session.directory)!) },
    change(fn: Function) { const q = this.disk(); fn(q); this.files.set(this.session.directory, JSON.stringify(q)) },
    route(directory: string, serverId = "local") {
      this.session = { ...this.session, id: "ses_2", directory, serverId }
      services.Sessions.RoutedChanged.Fire()
    },
    render(width = 500) {
      const view = { Memo: (_key: string, _version: string, fn: Function) => fn() }
      return JSON.stringify(this.panel.render(view, { width, height: 660, sessionId: this.session.id }))
    },
    rpc: async (method: string): Promise<any> => ({
      nemotronCaptureStart: { id: "take" }, nemotronCapturePoll: { committed: "Testing", tentative: "one" },
      nemotronStop: { text: "Testing one, two." }, nemotronCancel: { ok: true },
      nemotronTranscribe: { text: "Desktop audio." },
    }[method]),
  }
  const views = new Map()
  const files = (path: string) => path === queuePath ? h.files.get(h.session.directory) : path === listsPath ? h.lists :
    path === contextPath ? h.context : undefined
  const value = (key: string, initial: any) => {
    const changed = signal()
    if (!saved.has(key)) saved.set(key, key === "microphone" ? h.settings : initial)
    return { Changed: changed, Get: () => saved.get(key), Set: (val: any) => { saved.set(key, val); changed.Fire(val) } }
  }
  const services = {
    Layout: { PanelState: () => "visible", TogglePanel: (id: string) => h.toggled.push(id) },
    System: { RandomId: () => crypto.randomUUID(), CopyText: (value: string) => h.copied.push(value) },
    Sessions: { Routed: () => h.session, RoutedChanged: signal() },
    Server: {
      IsLocal: () => h.session.serverId === "local",
      async RpcAsync(id: string, method: string, input: object, opts: object) {
        h.calls.push({ id, method, input, opts })
        return { ok: true, json: { output: await h.rpc(method) } }
      },
      RequestAsync() { h.requests.push("chat"); throw Error("Unexpected request to a chat") },
    },
    Workspace: {
      async ReadFileAsync(path: string) { return { text: files(path) } },
      async StatAsync(path: string) { return { exists: !!files(path) } },
      async WriteFileAsync(path: string, data: string, opts: any) {
        if (h.denied || !opts?.createDirs) return { ok: false }
        if (path === queuePath) h.files.set(h.session.directory, data)
        else if (path === listsPath) h.lists = data
        else throw Error("Unexpected write")
        h.afterWrite?.()
        return { ok: true }
      },
      WatchPath: () => ({ Changed: h.fileChanged, Close() {} }),
    },
    Dialog: {
      AnyOpen: () => h.reviewing,
      IsOpen: (id: string) => h.reviewing && id === "review",
      Close() { h.reviewing = false },
      Open(id: string) {
        expect(id).toBe("review")
        h.reviewing = true
        const nodes: any[] = []
        function visit(node: any) {
          if (!node?.kind) return
          nodes.push(node)
          if (Array.isArray(node.args[1])) node.args[1].forEach(visit)
        }
        visit(h.review.render())
        const texts = nodes.filter(node => node.kind === "text").map(node => node.args[0])
        const button = (key: string) => nodes.find(node => node.kind === "button" && node.args[0].key === key).args[0]
        h.dialogs.push({ texts, confirmLabel: button("confirm-send").text })
        void h.confirm().then(ok => button(ok ? "confirm-send" : "keep-editing").onPress())
      },
      ConfirmAsync(d: any) { h.dialogs.push(d); return h.confirm() },
      async PromptAsync(d: any) { h.dialogs.push(d); return h.fact },
    },
    Store: {
      SessionValue: () => ({ Get: (id: string) => views.get(id), Set: (id: string, val: any) => views.set(id, val) }),
      Value: value, Memory: value,
    },
    Menu: { OpenAsync: async () => h.choice },
    Audio: {
      ListInputDevicesAsync: async () => [{ id: "mac", name: "MacBook Pro Microphone", isDefault: true },
        { id: "iphone", name: "iPhone Microphone", isDefault: false }],
      StartCaptureAsync: async (opts: any) => {
        h.options.push(opts)
        return { Level: h.level, Recording: () => h.connected, Cancel() { h.cancelled++ }, StopAsync: async () => h.record }
      },
    },
  }
  const api = {
    accountChanged: h.accountChanged,
    async session() { return h.binding },
    async signIn() { return h.binding = "account" },
    async signOut() { h.binding = "" },
    cancel() {},
    async connections() { return structuredClone(h.senders) },
    async search(_binding: string, query: string, limit: number, cursor?: string, valid?: () => Promise<boolean>) {
      if (valid && !await valid()) throw Error("Cancelled")
      h.searches.push({ query, limit, cursor })
      if (typeof h.results === "function") return h.results()
      return h.results
    },
    async reviewReply(account: string, body: object, valid: () => boolean) {
      if (!valid() || account !== h.binding) throw new Error("Cancelled")
      h.approvals.push(structuredClone(body))
      return h.reviewReply()
    },
    async submit(account: string, body: any, valid: () => boolean | Promise<boolean>) {
      if (!await valid() || account !== h.binding) throw new SubmitRejected("Sign in again")
      h.requests.push({ account, body, reserved: h.disk() })
      return h.response()
    },
    async receipt(_binding: string, id: string) {
      h.reads.push(id)
      const request = h.requests.find(r => id.endsWith(r.body.idempotency_key))
      if (h.delivery === "missing" || !request) throw new Error("No response")
      const receipt = {
        batch_id: "batch", sender: { ...request.body.reviewed_sender, submitted_connection_id: request.body.connection_id },
        rows: [{ ...request.body.rows[0], status: h.delivery, ...(h.delivery === "sent" ? { external_id: "8976" } : {}) }],
      }
      h.mutateReceipt(receipt)
      return receipt
    },
    async draft(_binding: string, body: any, valid?: () => Promise<boolean>) {
      if (valid && !await valid()) throw Error("Cancelled")
      h.drafts.push(body)
      return "draft"
    },
    async getDraft() { return h.draftResult },
  }
  const env = setup({
    GetService: (k: keyof typeof services) => services[k], CreateEditor: editor, CreateSignal: signal,
    AddSlot() {}, AddDialog(spec: any) { h.review = spec }, AddCommand(spec: CommandSpec) { h.commands.push(spec) },
    AddPanel(spec: any) { h.panel = spec }, Disposing: h.disposing,
  } as any, api)
  await settle()
  return Object.assign(h, { env, editors: env.editors, state: env.state })
}

test("/smore-x toggles the outbox and keeps both keyboard shortcuts", async () => {
  const h = await host()
  const commands = h.commands.filter(c => c.slash)
  expect(commands).toHaveLength(1)
  expect(commands[0]).toMatchObject({
    id: "open", slash: { name: "smore-x" }, bind: "alt+shift+o", requiresSession: true,
  })
  expect(h.commands.find(c => c.id === "dictate")?.bind).toBe("mod+alt+m")
  commands[0].run("")
  expect(h.toggled).toEqual(["main"])
})

test("the signed-out and remote views cannot submit, draft or tick", async () => {
  const h = await host(sample(), false, false)
  expect(h.render(330)).toContain("Sign in to S’more")
  expect(h.render()).not.toContain("Check chat")
  h.env.copyDraft()
  expect(h.copied).toEqual(["Reply one"])
  await h.env.decide("approve")
  await h.env.draft()
  await h.env.createList()
  await h.env.tick()
  expect(h.lists).toBe("")
  expect(h.requests).toBeEmpty()
  expect(h.searches).toBeEmpty()
  expect(h.drafts).toBeEmpty()
  await h.env.signIn()
  expect(h.env.canSend()).toBe(true)
  await h.env.signOut()
  expect(h.env.canSend()).toBe(false)
  h.route("/two", "remote")
  await h.env.signIn()
  expect(h.state.queue).toBeNull()
  expect(h.binding).toBe("")
})

test("only an authorized exact sender can send a legacy queue", async () => {
  for (const change of [{ handle: "@other" }, { accountId: "b" }, { connectionId: "different" }]) {
    const h = await host()
    Object.assign(h.senders[0], change)
    await h.env.reload()
    expect(h.env.canSend()).toBe(false)
    await h.env.decide("approve")
    expect(h.dialogs).toBeEmpty()
    expect(h.requests).toBeEmpty()
  }
  const h = await host()
  h.env.select("two")
  h.editors.reply.Insert(" edited")
  h.route("/one")
  await settle()
  expect(h.state.selectedId).toBe("two")
  expect(h.editors.reply.Text()).toBe("Reply two edited")
  await h.env.decide("approve")
  expect(h.requests).toHaveLength(1)
  expect(h.requests[0].body.rows[0]).toMatchObject({ handle: "two", message: "Reply two edited" })
})

test("a legacy uncertain delivery stays locked and a blocked draft keeps its history", async () => {
  const h = await host()
  h.change(q => {
    q.items[0].status = "queued"
    q.items[1].handoffId = "msg_blocked"
  })
  await h.env.reload()
  h.env.select("one")
  await h.env.decide("approve")
  expect(update(h.state.queue!.items[0], "reply", "again")).toBe(false)
  expect(h.requests).toBeEmpty()
  h.env.select("two")
  expect(displayStatus(h.state.queue!.items[1])).toBe("blocked")
  h.env.field("notes")
  h.editors.notes.Insert("No retry")
  await h.tick()
  expect(displayStatus(h.disk().items[1])).toBe("blocked")
  h.env.field("reply")
  h.editors.reply.Insert(" updated")
  await h.tick()
  expect(displayStatus(h.disk().items[1])).toBe("pending")
  expect(h.disk().items[1].previousHandoffs).toEqual([{ id: "msg_blocked", mode: "reply", text: "Reply two", status: "pending" }])
})

test("legacy dual approval is dropped, an edit invalidates approval and safety checks remain", () => {
  const q = parseQueue(sample()), item = q.items[0]
  expect(item.mode).toBe("reply")
  item.status = "approved"
  item.approvedText = JSON.stringify(["@from", "c", "a", item.id, item.postUrl, item.handle, "reply", item.replyText, ""])
  expect(parseQueue(JSON.stringify(q)).items[0].status).toBe("approved")
  update(item, "reply", "New wording")
  expect(item.status).toBe("pending")
  expect(item.approvedText).toBeUndefined()
  item.replyText = "👋".repeat(140)
  expect(issue(item, "reply")).toBe("")
  item.replyText += "!"
  expect(issue(item, "reply")).toContain("Shorten")
  item.replyText = "See https://example.org"
  expect(issue(item, "reply")).toContain("links")
  item.postUrl = "https://x.com/other/status/1?next=/one/status/1"
  expect(issue(item, "reply")).toContain("recipient")
  q.items[1].postUrl = "https://twitter.com/one/status/1?s=2"
  expect(() => parseQueue(JSON.stringify(q))).toThrow()
})

test("confirming one exact public reply saves a key before POST and counts only a verified delivery", async () => {
  const h = await host()
  h.editors.reply.Insert(" ✨")
  h.editors.notes.Insert("My note")
  await Promise.all([h.env.decide("approve"), h.env.decide("approve")])
  expect(h.requests).toHaveLength(1)
  const { body, reserved } = h.requests[0]
  expect(h.dialogs[0].texts.slice(0, 4)).toEqual(["Send public reply to @one?", "From @from", "https://x.com/one/status/1", "Reply one ✨"])
  expect(h.dialogs[0].texts).toContain("My note")
  expect(h.dialogs[0].confirmLabel).toBe("Send & learn")
  expect(body.reviewed_sender).toEqual({ handle: "from", x_user_id: "123" })
  expect(body.connection_id).toBe("c")
  expect(body.rows).toEqual([{ action: "reply", row_id: "1", handle: "one", reply_url: "https://x.com/one/status/1", message: "Reply one ✨" }])
  expect(body.voice_confirmation).toEqual({ row_id: "1", final_reply_text: "Reply one ✨", sender_user_id: "123",
    confirmed: true, learn: true, notes: "My note", thread_context: "", approval_id: "11111111-2222-4333-8444-555555555555" })
  expect(h.approvals).toHaveLength(1)
  expect(h.approvals[0].voice_confirmation.approval_id).toBeUndefined()
  expect({ ...h.approvals[0], voice_confirmation: { ...h.approvals[0].voice_confirmation, approval_id: body.voice_confirmation.approval_id } }).toEqual(body)
  expect(JSON.stringify(reserved)).not.toContain(body.voice_confirmation.approval_id)
  expect(JSON.stringify(body)).not.toContain("Private")
  expect(reserved.items[0]).toMatchObject({ send: { key: body.idempotency_key, mode: "reply" }, status: "checking" })
  expect(h.reads).toEqual([`key:123:${body.idempotency_key}`])
  expect(h.state.sender?.sentRepliesCount).toBe(0)
  expect(h.disk().items[0].status).toBe("checking")
  h.delivery = "sent"
  h.senders[0].sentRepliesCount = 1
  await h.tick()
  expect(h.state.sender?.sentRepliesCount).toBe(1)
  expect(h.disk().items[0]).toMatchObject({ batchId: "batch", status: "sent", replyUrl: "https://x.com/i/web/status/8976" })
  expect(h.state.receipt?.kind).toBe("success")
  h.env.dismissReceipt()
  expect(h.state.receipt).toBeUndefined()
  await h.env.decide("approve")
  await h.env.checkDelivery()
  expect(h.requests).toHaveLength(1)
  expect(h.reads).toHaveLength(2)
  h.env.select("two")
  await h.env.decide("approve")
  expect(h.requests).toHaveLength(2)
  expect(h.requests[1].body.idempotency_key).not.toBe(body.idempotency_key)
  expect(JSON.stringify(h.requests[1].body)).not.toContain("Reply one")
})

test("a missing or cancelled browser decision or an edit during approval keeps the reply pending", async () => {
  for (const reason of ["expired", "panel", "dismissed", "disk", "settings", "account", "route"]) {
    const h = await host()
    h.reviewReply = async () => {
      expect(h.disk().items[0].send).toBeUndefined()
      expect(h.state.receipt?.text).toContain("browser")
      if (reason === "expired") throw new Error("Expired")
      if (reason === "panel") h.state.receipt!.cancelReview!()
      if (reason === "dismissed") h.panel.onClose()
      if (reason === "disk") h.change(q => q.items[0].notes = "Changed")
      if (reason === "settings") h.saved.set("settings", { ...h.state.settings, learning: false })
      if (reason === "account") h.binding = "other"
      if (reason === "route") h.route("/one")
      return "11111111-2222-4333-8444-555555555555"
    }
    await h.env.decide("approve")
    expect(h.approvals).toHaveLength(1)
    expect(h.requests).toBeEmpty()
    expect(h.reads).toBeEmpty()
    expect(h.disk().items[0].status).toBe("pending")
    expect(h.disk().items[0].send).toBeUndefined()
  }
})

test("a completed autosave after typing or dictation leaves review usable", async () => {
  for (const dictate of [false, true]) {
    const h = await host()
    h.editors.reply.SelectAll()
    if (dictate) {
      await h.env.dictate()
      await h.env.voice.stop()
    } else h.editors.reply.Insert("Typed reply")
    await h.tick()
    const expected = dictate ? "Desktop audio." : "Typed reply"
    expect(h.selfCancellations).toBe(0)
    expect(h.disk().items[0].replyText).toBe(expected)
    expect(h.state.dirty).toBe(false)
    expect(h.requests).toHaveLength(0)
    h.fileChanged.Fire()
    await h.env.decide("approve")
    expect(h.dialogs[0].texts[3]).toBe(expected)
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0].body.rows[0].message).toBe(expected)
    expect(h.state.busy).toBe(false)
  }
})

test("cancellation, failed reservation, changed draft, sender, learning, route or saved key never posts", async () => {
  for (const change of ["cancel", "disk", "recipient", "sender", "route", "editor", "settings", "refused", "saved key", "account"]) {
    const h = await host()
    h.confirm = async () => {
      if (change === "disk") h.change(q => q.items[0].replyText = "Revised elsewhere")
      if (change === "recipient") h.change(q => q.items[0].handle = "@other")
      if (change === "sender") h.change(q => q.sender.accountId = "different")
      if (change === "editor") h.editors.reply.Insert(" later edit")
      if (change === "route") h.route("/one")
      if (change === "settings") h.saved.set("settings", { ...h.state.settings, learning: false })
      if (change === "refused") h.denied = true
      if (change === "saved key") h.afterWrite = () => h.change(q => q.items[0].send.key = "changed")
      if (change === "account") h.binding = "other"
      return change !== "cancel"
    }
    await h.env.decide("approve")
    expect(h.requests).toHaveLength(0)
    expect(h.reads).toHaveLength(0)
    if (change !== "saved key") expect(h.disk().items[0].status).toBe("pending")
    if (["disk", "recipient", "sender", "editor", "settings", "saved key"].includes(change)) expect(h.state.error).toContain("changed")
  }
})

test("concurrent delivery of another message is retained during confirmation", async () => {
  const h = await host()
  h.env.select("two")
  h.confirm = async () => {
    h.change(q => q.items[0].status = "sent")
    return true
  }
  await h.env.decide("approve")
  expect(h.state.error).toBe("")
  expect(h.requests[0].body.rows[0].message).toBe("Reply two")
  expect(h.disk().items.map((i: any) => i.status)).toEqual(["sent", "checking"])
})

test("uncertain delivery stays locked across reloads; the client only reads by the original key", async () => {
  for (const delivery of ["missing", "send_unknown", "queued", "sending"]) {
    const h = await host()
    h.delivery = delivery
    h.response = async () => { throw Error("Connection lost") }
    await h.env.decide("approve")
    const key = h.requests[0].body.idempotency_key
    expect(h.state.receipt?.kind).toBe("warning")
    await h.env.reload()
    await h.env.decide("approve")
    h.env.decide("restore")
    h.editors.reply.Insert(" change")
    await h.tick()
    expect(h.disk().items[0]).toMatchObject({ status: "checking", replyText: "Reply one", send: { key } })
    expect(h.state.sender?.sentRepliesCount).toBe(0)
    h.delivery = "sent"
    await h.env.checkDelivery()
    expect(h.reads.length).toBeGreaterThan(1)
    expect(new Set(h.reads)).toEqual(new Set([`key:123:${key}`]))
    expect(h.requests).toHaveLength(1)
    expect(h.disk().items[0].status).toBe("sent")
    expect(h.state.sender?.sentRepliesCount).toBe(0)
  }
})

test("a receipt must identify the exact actor, sender, batch, target, action, text and external ID", async () => {
  const h = await host()
  await h.env.decide("approve")
  h.delivery = "sent"
  for (const mutate of [
    (r: any) => r.sender.x_user_id = "456", (r: any) => r.sender.handle = "other",
    (r: any) => r.sender.submitted_connection_id = "other", (r: any) => r.batch_id = "other",
    (r: any) => r.rows.push(r.rows[0]), (r: any) => r.rows[0].row_id = "2", (r: any) => r.rows[0].action = "dm",
    (r: any) => r.rows[0].message += "?", (r: any) => r.rows[0].reply_url += "1",
    (r: any) => r.rows[0].handle = "other", (r: any) => r.rows[0].external_id = "unknown",
  ]) {
    h.mutateReceipt = mutate
    await h.env.checkDelivery()
    expect(h.disk().items[0].status).toBe("checking")
    expect(h.state.sender?.sentRepliesCount).toBe(0)
  }
  expect(applyReceipt(h.disk().items[0], null)).toBe("unknown")
  expect(h.requests).toHaveLength(1)
})

test("receipt polling is bounded to the submitting window and cannot be restarted by a file or account change", async () => {
  const h = await host()
  await h.env.decide("approve")
  expect(h.dialogs[0].texts.at(-1)).toContain("8 automatic delivery checks")
  for (let i = 0; i < 10; i++) await h.tick()
  expect(h.reads).toHaveLength(8)
  await h.env.reload()
  await h.tick()
  expect(h.reads).toHaveLength(8)
  const other = await host(h.files.get("/one"), false, true, h.saved)
  await other.tick()
  expect(other.reads).toBeEmpty()
  other.env.select("one")
  await other.env.checkDelivery()
  await other.tick()
  expect(other.reads).toHaveLength(1)
  expect(other.requests).toBeEmpty()
  expect(other.disk().items[0].status).toBe("checking")
  const switched = await host()
  switched.response = async () => {
    switched.binding = "different"
    switched.accountChanged.Fire()
    await settle()
    throw Error("No response")
  }
  await switched.env.decide("approve")
  await switched.tick()
  expect(switched.requests).toHaveLength(1)
  expect(switched.reads).toBeEmpty()
  expect(switched.disk().items[0].status).toBe("checking")
})

test("a definite rejection or failed receipt requires fresh review; no automatic retry", async () => {
  for (const result of ["failed", "cancelled", "rejected"]) {
    const h = await host()
    h.delivery = result
    if (result === "rejected") h.response = async () => { throw new SubmitRejected("Rejected") }
    await h.env.decide("approve")
    await h.tick()
    expect(h.state.receipt?.kind).toBe("warning")
    expect(h.requests).toHaveLength(1)
    expect(h.disk().items[0].status).toBe("pending")
    expect(h.disk().items[0].send).toBeUndefined()
    expect(h.state.sender?.sentRepliesCount).toBe(0)
    await h.env.decide("approve")
    expect(h.dialogs).toHaveLength(2)
    expect(h.requests[1].body.idempotency_key).not.toBe(h.requests[0].body.idempotency_key)
  }
})

test("S’more receipts open on X but cannot replace the named recipient’s target", () => {
  const link = "https://x.com/i/web/status/1234567890123456789"
  expect(postLink(link)).toBe(true)
  expect(postLink("https://x.com/i/web/status/not-a-number")).toBe(false)
  expect(postLink("https://x.com.example.org/i/web/status/123")).toBe(false)
  const item = parseQueue(sample()).items[0]
  item.postUrl = link
  expect(issue(item, "reply")).toContain("recipient")
})

test("a follow-up retains the public receipt and batch and counts DM code points like S’more", async () => {
  const h = await host()
  h.change(q => Object.assign(q.items[0], { status: "sent", handoffId: "msg_sent", batchId: "batch",
    replyUrl: "https://x.com/i/web/status/123" }))
  await h.env.reload()
  h.env.field("dm")
  await h.env.consent()
  await h.tick()
  const item = h.disk().items[0]
  expect(item.replyUrl).toBe("https://x.com/i/web/status/123")
  expect(item.batchId).toBeUndefined()
  expect(item.previousHandoffs[0]).toMatchObject({ id: "msg_sent", batchId: "batch", status: "sent" })
  item.dmText = "🦦".repeat(4000)
  expect(issue(item, "dm")).toBe("")
  item.dmText += "!"
  expect(issue(item, "dm")).toContain("4,000")
})

test("DM needs a delivered reply, recorded opt-in and separate confirmation; it never includes learning data", async () => {
  const h = await host()
  h.env.field("dm")
  await h.env.consent()
  await h.env.decide("approve")
  expect(h.dialogs).toHaveLength(0)
  h.env.field("reply")
  h.delivery = "sent"
  await h.env.decide("approve")
  h.env.field("dm")
  await h.env.decide("approve")
  expect(h.requests).toHaveLength(1)
  await h.env.consent()
  expect(h.requests).toHaveLength(1)
  await h.env.decide("approve")
  expect(h.dialogs).toHaveLength(3)
  expect(h.requests[1].body.rows).toEqual([{ action: "dm", message: "Private one", row_id: "1", handle: "one" }])
  expect(h.requests[1].body.reviewed_sender).toEqual({ x_user_id: "123", handle: "from" })
  expect(h.requests[1].body.voice_confirmation).toBeUndefined()
  expect(h.approvals).toHaveLength(1)
  expect(h.disk().items[0]).toMatchObject({ status: "sent", dmStatus: "sent", replyUrl: "https://x.com/i/web/status/8976" })
  expect(h.disk().items[0].previousHandoffs[0].id).toBe(h.requests[0].body.idempotency_key)
})

test("the full DM and sender stay visible for review and dismissal defeats a late confirmation", async () => {
  const h = await host()
  h.change(q => Object.assign(q.items[0], { status: "sent", mode: "dm", optedInAt: "2026-12-25T10:00:00Z",
    dmText: "🦦".repeat(4000), notes: "Excluded" }))
  await h.env.reload()
  h.env.select("one", "dm")
  h.confirm = async () => { h.review.onDismiss(); return true }
  await h.env.decide("approve")
  expect(h.dialogs[0].texts.slice(0, 4)).toEqual(["Send DM to @one?", "From @from", "https://x.com/one/status/1", "🦦".repeat(4000)])
  expect(h.dialogs[0].texts).not.toContain("Excluded")
  expect(h.requests).toBeEmpty()
  expect(h.disk().items[0].send).toBeUndefined()
})

test("settings persist, validate whole numbers and turn off learning without disabling replies", async () => {
  const h = await host()
  expect(h.state.settings).toEqual({ learning: true, threshold: 100, maxPostsPerTick: 25, cadence: "off" })
  h.env.screen("settings")
  expect(h.render()).toContain("Settings")
  for (const [threshold, count] of [["0", "1"], ["1", "101"], ["-1", "2"], ["a", "1"], ["1", "1.5"], ["1", "0"]]) {
    h.editors.threshold.SetText(threshold)
    h.editors.maxPostsPerTick.SetText(count)
    h.env.saveSettings()
    expect(h.state.formError).not.toBe("")
    expect(h.state.settings.threshold).toBe(100)
  }
  h.editors.threshold.SetText("1")
  h.editors.maxPostsPerTick.SetText("100")
  h.env.toggleSetting("cadence")
  h.env.toggleSetting("learning")
  h.env.saveSettings()
  const next = await host(sample(), false, true, h.saved)
  expect(next.state.settings).toEqual({ threshold: 1, maxPostsPerTick: 100, cadence: "hourly", learning: false })
  next.editors.notes.Insert("Private")
  await next.env.decide("approve")
  expect(next.dialogs[0].confirmLabel).toBe("Send now")
  expect(next.requests[0].body).not.toHaveProperty("voice_confirmation")
  expect(next.approvals).toBeEmpty()
  expect(JSON.stringify(next.requests[0].body)).not.toContain("Private")
})

test("prose-1 is an explicit, threshold-gated draft with the sender’s server count and no private notes", async () => {
  const h = await host()
  h.change(q => q.items[0].replyText = "")
  h.senders[0].sentRepliesCount = 99
  await h.env.reload()
  h.editors.notes.Insert("Private note")
  await h.env.draft()
  expect(h.drafts).toBeEmpty()
  h.senders[0].sentRepliesCount = 100
  await h.env.reload()
  expect(h.render()).toContain("Draft with prose-1")
  expect(h.editors.reply.Text()).toBe("")
  expect(h.drafts).toBeEmpty()
  await h.env.draft()
  expect(h.drafts[0]).toMatchObject({ model: "prose-1", platform: "x", type: "reply", sender_user_id: "123",
    learning_threshold: 100, thread: [{ from: "one", body: "Question one?" }], facts: ["One detail"] })
  expect(JSON.stringify(h.drafts[0])).not.toContain("Private")
  expect(h.disk().items[0]).toMatchObject({ status: "pending", replyText: "A draft to review." })
  expect(h.state.sender?.sentRepliesCount).toBe(100)
  expect(h.requests).toBeEmpty()
  await h.env.draft()
  expect(h.drafts).toHaveLength(1)
})

test("list setup from an empty folder, a metered tick, manual edits and concurrent file changes", async () => {
  const h = await host("")
  expect(h.render()).toContain("Lists")
  h.env.toggleSheet()
  h.editors.name.SetText("Research")
  h.editors.queries.SetText("new releases")
  await h.env.createList()
  expect(JSON.parse(h.lists).lists[0]).toMatchObject({ name: "Research", queries: ["new releases"], cadence: "off" })
  expect(h.searches).toBeEmpty()
  const post = { id: "1770000000000000001", author: { userName: "one", name: "One" }, text: "One",
    createdAt: "2026-02-01T10:00:00Z", url: "https://x.com/one/status/1770000000000000001" }
  h.results = { output: { data: [post] } }
  await h.env.tick()
  expect(h.searches).toHaveLength(1)
  expect(h.searches[0]).toMatchObject({ query: "new releases", limit: 25 })
  expect(h.disk().items).toHaveLength(1)
  expect(h.disk().items[0]).toMatchObject({ replyText: "", status: "pending" })
  expect(JSON.parse(h.lists).lists[0].lastTickedAt).toBeTruthy()
  h.env.select(h.disk().items[0].id)
  expect(h.editors.reply.Text()).toBe("")
  h.editors.reply.Insert("My take")
  h.results = () => {
    h.change(q => { q.items[0].notes = "Edited elsewhere" })
    return { output: { data: [post, { ...post, id: "1770000000000000002", url: post.url.slice(0, -1) + "2" }] } }
  }
  await h.env.tick()
  expect(h.disk().items).toHaveLength(2)
  expect(h.disk().items[0]).toMatchObject({ replyText: "My take", notes: "Edited elsewhere" })
  expect(h.requests).toBeEmpty()
})

test("workspace files cannot opt into spending; an interrupted paid tick pauses the schedule", async () => {
  const h = await host()
  h.lists = JSON.stringify({ schemaVersion: 1, lists: [{ id: "a", name: "Research", queries: ["posts"], cadence: "hourly" }] })
  await h.env.reload()
  await h.tick()
  expect(h.searches).toBeEmpty()
  expect(h.state.autoEnabled).toBe(false)
  h.confirm = async () => false
  await h.env.toggleAuto()
  expect(h.state.autoEnabled).toBe(false)
  h.confirm = async () => true
  await h.env.toggleAuto()
  expect(h.state.autoEnabled).toBe(true)
  h.results = () => { throw Error("Unknown cost") }
  await h.tick()
  expect(h.searches).toHaveLength(1)
  expect(h.state.autoEnabled).toBe(false)
  await h.tick()
  await h.env.reload()
  await h.tick()
  expect(h.searches).toHaveLength(1)
  expect(JSON.parse(h.lists).lists[0].lastTickedAt).toBeUndefined()
  expect(h.files.get("/one")).toBe(sample())
})

test("a changed query, folder or account cannot reuse hourly tick permission", async () => {
  const h = await host()
  h.env.toggleSheet()
  h.editors.name.SetText("My list")
  h.editors.queries.SetText("lighting")
  h.env.toggleCadence()
  await h.env.createList()
  expect(h.state.autoEnabled).toBe(true)
  await h.tick()
  await h.tick()
  expect(h.searches).toHaveLength(1)
  const saved = h.lists
  const earlier = JSON.parse(saved)
  delete earlier.lists[0].lastTickedAt
  h.lists = JSON.stringify(earlier)
  await h.env.reload()
  await h.tick()
  expect(h.state.autoEnabled).toBe(false)
  expect(h.searches).toHaveLength(1)
  h.lists = saved.replace("lighting", "sound")
  await h.env.reload()
  expect(h.state.autoEnabled).toBe(false)
  h.lists = saved
  h.binding = "other"
  await h.env.reload()
  expect(h.state.autoEnabled).toBe(false)
  h.binding = "account"
  h.route("/two")
  await settle()
  expect(h.state.autoEnabled).toBe(false)
  h.disposing.Fire()
  await h.tick()
  expect(h.searches).toHaveLength(1)
})

test("changing accounts during list approval or a paid search cannot authorize a list or write the results", async () => {
  for (const stage of ["approval", "results"]) {
    const h = await host("")
    const changeAccount = async () => {
      h.binding = "other"
      h.accountChanged.Fire()
      await settle()
    }
    h.editors.name.SetText("Research")
    h.editors.queries.SetText("first\nsecond")
    h.env.toggleCadence()
    if (stage === "approval") h.confirm = async () => { await changeAccount(); return true }
    await h.env.createList()
    const previous = h.lists
    h.results = async () => { await changeAccount(); return { output: { data: [] } } }
    await h.tick()
    await h.tick()
    expect(h.searches).toHaveLength(stage === "approval" ? 0 : 1)
    if (stage === "approval") expect(h.lists).toBe("")
    expect(h.lists).toBe(previous)
    expect(h.files.get("/one")).toBe("")
    expect(h.state.autoEnabled).toBe(false)
    expect(h.saved.get("hourly")).toBeEmpty()
  }
})

test("two windows cannot buy the same tick, and stopping hourly updates cancels the next page", async () => {
  const h = await host("")
  h.editors.name.SetText("Research")
  h.editors.queries.SetText("first\nsecond")
  h.env.toggleCadence()
  await h.env.createList()
  const sibling = await host("", false, true, h.saved)
  sibling.lists = h.lists
  await sibling.env.reload()
  expect(sibling.state.autoEnabled).toBe(true)
  h.results = async () => {
    await sibling.env.tick()
    await sibling.env.reload()
    await sibling.env.signOut()
    return { output: { data: [] } }
  }
  await h.env.tick()
  expect(sibling.searches).toBeEmpty()
  expect(h.searches).toHaveLength(1)
  expect(h.saved.get("hourly")).toBeEmpty()
  expect(h.state.autoEnabled).toBe(false)
  expect(h.files.get("/one")).toBe("")
})

test("a switch to manual review between searches stops the remaining paid requests", async () => {
  const h = await host("")
  h.editors.name.SetText("Research")
  h.editors.queries.SetText("first\nsecond")
  await h.env.createList()
  const manual = await manualSample()
  h.results = () => {
    h.files.set("/one", manual)
    return { output: { data: [] } }
  }
  await h.env.tick()
  expect(h.searches).toHaveLength(1)
  expect(h.files.get("/one")).toBe(manual)
})

test("UTF-16 selection, punctuation, and WAV encoding", () => {
  expect(speechEdit("🖐️ Sam!", { start: 4, stop: 7 }, "Lee").value).toBe("🖐️ Lee!")
  for (const n of [0, 1, 2, 3, 22, 8193]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => i & 255)
    expect(encodeWav(bytes)).toBe(Buffer.from(bytes).toString("base64"))
  }
})

test("speech previews only in the selected field, then saves and reopens; no submission hook", async () => {
  for (const field of ["reply", "dm", "notes"] as const) {
    const h = await host(sample(), true)
    h.env.field(field)
    h.editors[field].SelectAll()
    await h.env.dictate()
    await settle()
    expect(h.editors[field].Text()).toBe("Testing one")
    expect(h.state.dirty).toBe(false)
    expect(h.calls[0].input).not.toHaveProperty("sessionID")
    await h.env.dictate()
    await h.tick()
    await h.env.reload()
    expect(h.editors[field].Text()).toBe("Testing one, two.")
    expect(h.disk().items[0].originalReply).toBe("Reply one")
    expect(h.requests).toHaveLength(0)
  }
})

test("discard and panel close restore originals, including a late startup response", async () => {
  const h = await host(sample(), true)
  await h.env.dictate()
  await settle()
  h.panel.onClose()
  expect(h.editors.reply.Text()).toBe("Reply one")
  expect(h.calls.at(-1).method).toBe("nemotronCancel")
  let release: Function
  h.rpc = async method => method === "nemotronCaptureStart" ? new Promise(resolve => release = resolve) : {}
  const starting = h.env.dictate()
  await settle()
  h.env.voice.cancel()
  release!({ id: "late" })
  await starting
  expect(h.calls.at(-1)).toMatchObject({ method: "nemotronCancel", input: { id: "late" } })
  expect(h.state.dirty).toBe(false)
})

test("failed stream allows an explicit Desktop capture retry", async () => {
  const h = await host(sample(), true)
  const rpc = h.rpc
  h.rpc = async method => method === "nemotronCapturePoll" ? { error: "No device" } : rpc(method)
  await h.env.dictate()
  await settle()
  expect(h.env.voice.state).toMatchObject({ phase: "idle", message: "No device" })
  expect(h.editors.reply.Text()).toBe("Reply one")
  h.choice = "native"
  h.env.chooseMic()
  await settle()
  await h.env.dictate()
  await h.env.voice.stop()
  expect(h.calls.at(-1)).toMatchObject({ method: "nemotronTranscribe", input: { audio: recording().toString("base64") } })
  expect(h.editors.reply.Text()).toBe("Reply one Desktop audio.")
})

test("switching workspaces cancels recording, retains typed edits, and isolates other folders", async () => {
  const h = await host(sample(), true)
  h.editors.reply.Insert(" edited")
  await h.env.dictate()
  await settle()
  h.route("/two")
  await settle()
  expect(h.calls.at(-1).method).toBe("nemotronCancel")
  expect(h.editors.reply.Text()).toBe("Reply one")
  h.route("/one")
  await settle()
  expect(h.disk().items[0].replyText).toBe("Reply one edited")
  expect(h.files.get("/two")).toBe(sample())
  h.route("/one", "remote")
  expect(h.state.queue).toBeNull()
})

test("delivery updates on other recipients merge; edits to the same recipient never overwrite disk", async () => {
  const h = await host()
  h.editors.reply.Insert(" edited")
  h.change(q => q.items[1].status = "sent")
  await h.tick()
  expect(h.disk().items[1].status).toBe("sent")
  expect(h.disk().items[0].replyText).toBe("Reply one edited")
  h.editors.reply.Insert(" again")
  h.change(q => q.items[0].replyText = "New copy")
  await h.tick()
  expect(h.state.error).toContain("changed on disk")
  expect(h.disk().items[0].replyText).toBe("New copy")
  expect(h.editors.reply.Text()).toBe("Reply one edited again")
})

test("a delayed final transcript cannot land in a new workspace", async () => {
  const h = await host(sample(), true)
  const rpc = h.rpc
  let release: Function
  h.rpc = async method => method === "nemotronStop" ? new Promise(resolve => release = resolve) : rpc(method)
  await h.env.dictate()
  await settle()
  const stopping = h.env.voice.stop()
  h.route("/two")
  release!({ text: "Old transcript" })
  await stopping
  await h.tick()
  expect(h.editors.reply.Text()).toBe("Reply one")
  expect([...h.files.values()]).toEqual([sample(), sample()])
})

test("editing notes or discarding a confirmation does not share examples", async () => {
  const h = await host()
  h.env.field("notes")
  h.editors.notes.Insert("Ask about the model they tried")
  await h.tick()
  h.env.field("reply")
  h.confirm = async () => false
  await h.env.decide("approve")
  expect(h.requests).toHaveLength(0)
  expect(h.drafts).toHaveLength(0)
  expect(h.disk().items[0].status).toBe("pending")
  expect(h.disk().items[0].send).toBeUndefined()
  expect(h.state.sender?.sentRepliesCount).toBe(0)
})

test("native capture uses the selected input and only writes the final words to the intended field", async () => {
  for (const field of ["reply", "dm", "notes"] as const) {
    const h = await host()
    h.env.field(field)
    h.editors[field].SelectAll()
    h.choice = "input-1"
    h.env.chooseMic()
    await settle()
    await h.env.dictate()
    expect(h.options[0]).toMatchObject({ deviceId: "iphone", format: "wav", sampleRate: 16000, channels: 1 })
    h.level.Fire(0.03)
    expect(h.env.voice.state.level).toBeGreaterThan(0.4)
    expect(h.env.voice.state.name).toBe("iPhone Microphone")
    expect(h.state.dirty).toBe(false)
    expect(h.calls.length).toBe(0)
    await h.env.dictate()
    await h.tick()
    await h.env.reload()
    expect(h.editors[field].Text()).toBe("Desktop audio.")
    expect(h.requests).toHaveLength(0)
    expect(h.calls[0].input).not.toHaveProperty("sessionID")
    expect(h.disk().items[0].status).toBe("pending")
    h.level.Fire(1)
    expect(h.env.voice.state.level).toBe(0)
  }
})

test("silent and very short input preserve text, skip recognition and leave the mic available", async () => {
  const h = await host()
  h.record = recording(0)
  await h.env.dictate()
  expect(h.options[0].deviceId).toBe("mac")
  await h.env.dictate()
  expect(h.env.voice.state.message).toContain("silence")
  h.record = recording().subarray(0, 2800)
  await h.env.dictate()
  await h.env.dictate()
  expect(h.env.voice.state.message).toContain("too short")
  expect(h.calls).toHaveLength(0)
  expect(h.editors.reply.Text()).toBe("Reply one")
  h.record = recording()
  await h.env.dictate()
  await h.env.dictate()
  expect(h.editors.reply.Text()).toBe("Reply one Desktop audio.")
  expect(h.env.voice.state.message).toBe("")
})

test("a quiet phrase is amplified without clipping; normal levels remain untouched", () => {
  const quiet = recording(30)
  const s = quiet.readInt16LE(70)
  expect(prepareSpeech(quiet).length).toBe(quiet.length)
  expect(quiet.readInt16LE(70)).toBe(16 * s)
  expect(prepareSpeech(recording())).toEqual(recording())
  expect(() => prepareSpeech(recording(1))).toThrow("too quiet")
})

test("native recorder cannot carry over to another workspace or another device", async () => {
  const h = await host()
  h.settings.deviceId = "disconnected"
  await h.env.dictate()
  expect(h.env.voice.state.message).toContain("unavailable")
  expect(h.options).toHaveLength(0)
  h.settings.deviceId = ""
  await h.env.dictate()
  h.route("/two")
  await settle()
  expect(h.cancelled).toBe(1)
  expect(h.calls).toHaveLength(0)
  expect(h.editors.reply.Text()).toBe("Reply one")
})

test("an empty final live pass keeps the preview instead of wiping it", async () => {
  const h = await host(sample(), true)
  const rpc = h.rpc
  h.rpc = async method => method === "nemotronStop" ? { text: "" } : rpc(method)
  await h.env.dictate()
  await settle()
  await h.env.dictate()
  expect(h.editors.reply.Text()).toBe("Reply one Testing one")
  expect(h.env.voice.state.message).toContain("live preview")
  expect(h.requests).toHaveLength(0)
})

const manualSample = () => Bun.file(new URL("../examples/outreach-queue.json", import.meta.url)).text()

test("the example needs no sender and copies only the current edited reply", async () => {
  const h = await host(await manualSample())
  expect(h.state.queue?.sender).toBeUndefined()
  h.editors.reply.SelectAll()
  h.editors.reply.Insert("Edited on my Mac")
  h.env.copyDraft()
  expect(h.copied).toEqual(["Edited on my Mac"])
  await h.tick()
  expect(h.disk().items[0].replyText).toBe("Edited on my Mac")
  expect(h.disk().items[0].status).toBe("pending")
  expect(h.disk().items[0].handoffId).toBeUndefined()
  expect(h.requests).toHaveLength(0)
})

test("manual drafts remain local after signing in", async () => {
  const h = await host(await manualSample())
  expect(h.env.canSend()).toBe(false)
  await h.env.decide("approve")
  h.env.field("notes")
  h.editors.notes.Insert("Personal note")
  h.env.copyDraft()
  await h.env.draft()
  expect(h.copied).toHaveLength(0)
  expect(h.drafts).toHaveLength(0)
  expect(h.requests).toHaveLength(0)
  expect(h.dialogs).toHaveLength(0)
})

test("manual review blocks previously scheduled and explicit metered searches, even on a file change", async () => {
  for (const change of ["before", "after", "during"]) {
    const h = await host("")
    const local = await manualSample()
    h.editors.name.SetText("Research")
    h.editors.queries.SetText("test")
    h.env.toggleCadence()
    await h.env.createList()
    expect(h.state.autoEnabled).toBe(true)
    const lists = h.lists
    if (change === "during") h.results = () => {
      h.files.set("/one", local)
      return { output: { data: [] } }
    }
    else h.files.set("/one", local)
    if (change === "before") await h.env.reload()
    await h.tick()
    await h.env.reload()
    await h.env.tick()
    await h.env.toggleAuto()
    await h.env.createList()
    expect(h.state.autoEnabled).toBe(false)
    expect(h.searches).toHaveLength(change === "during" ? 1 : 0)
    expect(h.files.get("/one")).toBe(local)
    expect(h.lists).toBe(lists)
    expect(h.requests).toBeEmpty()
  }
})

test("manual copying respects opt-in, validation, and skipped drafts", async () => {
  const h = await host(await manualSample())
  h.env.field("dm")
  h.editors.dm.Insert("Not requested")
  h.env.copyDraft()
  h.env.field("reply")
  h.editors.reply.Insert("x".repeat(281))
  h.env.copyDraft()
  h.env.reset()
  h.env.decide("skip")
  h.env.select("offline")
  h.env.copyDraft()
  expect(h.copied).toEqual([])
  expect(h.requests).toHaveLength(0)
})

test("incomplete and ambiguous delivery settings cannot enable sending", async () => {
  const q = JSON.parse(await manualSample())
  expect(() => parseQueue(JSON.stringify({ ...q, delivery: undefined }))).toThrow()
  expect(() => parseQueue(JSON.stringify({ ...q, sender: JSON.parse(sample()).sender }))).toThrow()
  expect(() => parseQueue(JSON.stringify({ ...JSON.parse(sample()), delivery: "manuall" }))).toThrow()
  const h = await host()
  h.env.copyDraft()
  expect(h.copied).toHaveLength(0)
})
