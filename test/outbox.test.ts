import { expect, mock, test } from "bun:test"
import { approve, approved, displayStatus, feedback, issue, parseQueue, postLink, queuePath, update, visibleItems } from "../gui/queue"
import { destinationPath } from "../gui/destination"
import { encodeWav, prepareSpeech, speechEdit } from "../gui/voice"

mock.module("@opencode/plugin", () => ({ default: { defineWindow: (fn: Function) => fn } }))
mock.module("@opencode/ui", () => ({ default: {} }))
const { setup } = await import("../gui/init")

function sample() {
  const items = ["one", "two"].map((id, i) => ({
    id, handle: `@${id}`, postUrl: `https://x.com/${id}/status/${i + 1}`,
    replyText: `Reply ${id}`, dmText: `Private ${id}`, mode: i ? "reply" : "both", status: "pending",
  }))
  return JSON.stringify({ channel: "x", sender: { handle: "@from", connectionId: "c", accountId: "a" }, items })
}

function signal() {
  const listeners = new Set<Function>()
  return {
    Connect(fn: Function) { listeners.add(fn); return { Disconnect() { listeners.delete(fn) } } },
    Fire(...args: any[]) { listeners.forEach(fn => fn(...args)) },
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
    Changed: signal(), KeyPressed: signal(), Focus() {},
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

// No real server, microphone, file or composer is reachable from this host.
async function host(raw = sample(), live = false) {
  const timers = new Set<Function>()
  let activeTimer: Function | undefined
  globalThis.task = {
    delay(_sec: number, fn: Function) {
      timers.add(fn)
      return { cancel() {
        // Desktop also cancels pending host requests owned by the task.
        if (activeTimer === fn) h.selfCancellations++
        timers.delete(fn)
      } }
    },
    defer: queueMicrotask,
  }
  const h = {
    commands: [] as CommandSpec[], toggled: [] as string[],
    settings: { deviceId: "", live }, choice: "", options: [] as any[], level: signal(),
    record: recording(), cancelled: 0, connected: true,
    session: { id: "ses_1", title: "Review", serverId: "local", directory: "/one" },
    pin: JSON.stringify({ id: "ses_1", directory: "/one", createdAt: 101, serverId: "local" }),
    pinChanged: signal(), picked: [] as string[], opened: [] as any[], lookup: undefined as any, afterWrite: undefined as any,
    destinations: [
      { id: "ses_1", title: "Review", location: { directory: "/one" }, time: { created: 101 } },
      { id: "ses_2", title: "Review", location: { directory: "/one" }, time: { created: 102 } },
    ] as any[],
    files: new Map([["/one", raw], ["/two", sample()]]),
    copied: [] as string[], dialogs: [] as any[], requests: [] as any[], calls: [] as any[], selfCancellations: 0,
    confirm: async () => true, response: undefined as any, fileChanged: signal(),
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
    rpc: async (method: string): Promise<any> => ({
      nemotronCaptureStart: { id: "take" }, nemotronCapturePoll: { committed: "Testing", tentative: "one" },
      nemotronStop: { text: "Testing one, two." }, nemotronCancel: { ok: true },
      nemotronTranscribe: { text: "Desktop audio." },
    }[method]),
  }
  const views = new Map()
  const services = {
    Layout: { PanelState: () => "visible", TogglePanel: (id: string) => h.toggled.push(id) },
    System: { RandomId: () => crypto.randomUUID(), CopyText: (value: string) => h.copied.push(value) },
    Sessions: { Routed: () => h.session, RoutedChanged: signal() },
    Tabs: { Open: (opts: any) => h.opened.push(opts) },
    Server: {
      IsLocal: () => h.session.serverId === "local", EncodeUri: encodeURIComponent,
      async RpcAsync(id: string, method: string, input: object, opts: object) {
        h.calls.push({ id, method, input, opts })
        return { ok: true, json: { output: await h.rpc(method) } }
      },
      async RequestAsync(method: string, url: string, body: any, opts: object) {
        if (method === "GET" && /^\/api\/session(?:\/ses_\w+$|\?)/.test(url)) {
          if (h.lookup) return h.lookup(url)
          const data = url.startsWith("/api/session?") ? h.destinations : h.destinations.find(s => url.endsWith("/" + s.id))
          return { ok: !!data, json: { data } }
        }
        h.requests.push({ method, url, body, opts, reserved: h.disk() })
        if (typeof h.response === "function") return h.response(method, url, body)
        if (h.response) return h.response
        if (method !== "POST") throw Error("Unexpected request")
        const { id, delivery, resume, ...payload } = body
        return { ok: true, status: 200, json: {
          data: { id, sessionID: url.split("/")[3], type: "synthetic", delivery, payload, time: { created: Date.now() } },
        } }
      },
    },
    Workspace: {
      async ReadFileAsync(path: string) { return { text: path === destinationPath ? h.pin : path === queuePath ? h.files.get(h.session.directory) : "{}" } },
      async WriteFileAsync(path: string, data: string) {
        if (path === destinationPath) { h.pin = data; h.pinChanged.Fire(); return { ok: true } }
        if (path !== queuePath) throw Error("Unexpected write")
        h.files.set(h.session.directory, data)
        h.afterWrite?.()
        return { ok: true }
      },
      WatchPath: (path: string) => ({ Changed: path === destinationPath ? h.pinChanged : h.fileChanged, Close() {} }),
    },
    Dialog: { ConfirmAsync(d: any) { h.dialogs.push(d); return h.confirm() },
      async SelectAsync(d: any) { h.dialogs.push(d); return h.picked.shift() } },
    Store: {
      SessionValue: () => ({ Get: (id: string) => views.get(id), Set: (id: string, val: any) => views.set(id, val) }),
      Value: () => ({ Get: () => h.settings, Set: (val: any) => { h.settings = val } }),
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
  const env = setup({
    GetService: (k: keyof typeof services) => services[k], CreateEditor: editor, CreateSignal: signal,
    AddSlot() {}, AddCommand(spec: CommandSpec) { h.commands.push(spec) }, AddPanel(spec: any) { h.panel = spec }, Disposing: signal(),
  } as any)
  await settle()
  return Object.assign(h, { env, editors: env.editors, state: env.state })
}

test("/smore-x toggles the outbox and keeps the keyboard shortcut", async () => {
  const h = await host()
  const commands = h.commands.filter(c => c.slash)
  expect(commands).toHaveLength(1)
  expect(commands[0]).toMatchObject({
    id: "open", slash: { name: "smore-x" }, bind: "alt+shift+o", requiresSession: true,
  })
  commands[0].run("")
  expect(h.toggled).toEqual(["main"])
})

test("a different active tab cannot receive approvals or edits, even with the same title", async () => {
  const h = await host()
  h.env.select("two")
  h.editors.reply.Insert(" edited")
  h.route("/one")
  await settle()
  expect(h.state.selectedId).toBe("two")
  expect(h.editors.reply.Text()).toBe("Reply two edited")
  await h.env.openPin()
  expect(h.opened).toEqual([{ server: "local", sessionId: "ses_1", focus: true }])
  await h.env.decide("approve")
  await h.env.toChat("feedback")
  expect(h.requests.map(r => r.url)).toEqual(["/api/session/ses_1/synthetic", "/api/session/ses_1/synthetic"])
  expect(h.dialogs.every(d => d.body.includes("ses_1"))).toBe(true)
  expect(h.disk().items[1].status).toBe("queued")
})

test("missing, invalid, moved, stale, archived, remote and child destinations disable every handoff", async () => {
  for (const change of ["missing", "bad", "path", "moved", "archived", "time", "remote", "child", "gone", "offline"]) {
    const h = await host()
    const dest = h.destinations[0]
    if (change === "missing") h.pin = ""
    if (change === "bad") h.pin = "{"
    if (change === "path") h.pin = h.pin.replace("ses_1", "ses_1/inbox")
    if (change === "moved") dest.location.directory = "/two"
    if (change === "archived") dest.time.archived = 999
    if (change === "time") dest.time.created++
    if (change === "remote") h.pin = h.pin.replace("local", "remote")
    if (change === "child") dest.parentID = "ses_other"
    if (change === "gone") h.destinations.shift()
    if (change === "offline") h.lookup = () => { throw Error("Offline") }
    h.editors.reply.Insert(" still editable")
    await h.env.decide("approve")
    await h.env.toChat("feedback")
    expect(h.state.destination).toBeUndefined()
    expect(h.disk().items[0].replyText).toBe("Reply one still editable")
    expect(h.dialogs).toHaveLength(0)
    expect(h.requests).toHaveLength(0)
  }
})

test("explicit session picker paginates, validates and saves the selected identity", async () => {
  const h = await host()
  h.pin = ""
  h.pinChanged.Fire()
  await settle()
  expect(h.state.destination).toBeUndefined()
  h.lookup = (url: string) => {
    if (url.endsWith("/ses_2")) return { ok: true, json: { data: h.destinations[1] } }
    expect(url).toContain("directory=%2Fone&parentID=null&archived=false")
    return { ok: true, json: url.endsWith("cursor=a%2Bb") ? { data: [h.destinations[1]] }
      : { data: [h.destinations[0]], cursor: { next: "a+b" } } }
  }
  h.picked.push("more", "ses_2")
  await h.env.changePin()
  expect(JSON.parse(h.pin)).toEqual({ id: "ses_2", createdAt: 102, directory: "/one", serverId: "local" })
  await h.env.decide("approve")
  expect(h.requests[0].url).toBe("/api/session/ses_2/synthetic")
})

test("pin changes during confirmation or after reservation never redirect a handoff", async () => {
  for (const change of ["pin", "archived", "reserved", "feedback"]) {
    const h = await host()
    const replace = () => { h.pin = h.pin.replace("ses_1", "ses_2").replace("101", "102") }
    if (change === "reserved") h.afterWrite = replace
    if (change === "feedback") h.editors.reply.Insert(" edited")
    h.confirm = async () => {
      if (change === "archived") h.destinations[0].time.archived = 777
      else if (change !== "reserved") replace()
      return true
    }
    await h.env.toChat(change === "feedback" ? "feedback" : "send")
    expect(h.requests).toHaveLength(0)
    expect(h.disk().items[0].status).toBe("pending")
    expect(h.disk().items[0].handoffId).toBeUndefined()
    expect(h.state.receipt?.kind).toBe("warning")
  }
})

test("a blocked handoff stays distinct from an untouched draft until revised or explicitly reapproved", async () => {
  const h = await host()
  h.change(q => q.items[0].handoffId = "msg_outreachblocked")
  await h.env.reload()
  const items = h.state.queue!.items
  expect(visibleItems(items, "blocked").map(i => i.id)).toEqual(["one"])
  expect(visibleItems(items, "pending").map(i => i.id)).toEqual(["two"])
  h.env.select("one")
  h.env.field("notes")
  h.editors.notes.Insert("No retry")
  await h.tick()
  expect(displayStatus(h.disk().items[0])).toBe("blocked")
  h.env.field("reply")
  h.response = { ok: false, status: 403 }
  await h.env.decide("approve")
  expect(h.disk().items[0].handoffId).toBe("msg_outreachblocked")
  h.editors.reply.Insert(" updated")
  await h.tick()
  expect(displayStatus(h.disk().items[0])).toBe("pending")
  expect(h.disk().items[0].previousHandoffs).toEqual([{ id: "msg_outreachblocked", mode: "reply", text: "Reply one", status: "pending" }])
})

test("editing in the Blocked filter keeps the editor and the revised recipient visible", async () => {
  const h = await host()
  h.change(q => q.items.forEach((item: any) => { item.handoffId = `msg_${item.id}` }))
  await h.env.reload()
  h.env.filter("blocked")
  h.env.select("two")
  h.editors.reply.Insert(" changed")
  expect(h.state.selectedId).toBe("two")
  expect(h.state.filter).toBe("all")
  expect(h.editors.reply.Text()).toBe("Reply two changed")
  await h.tick()
  expect(visibleItems(h.disk().items, "blocked").map(i => i.id)).toEqual(["one"])
  expect(h.requests).toHaveLength(0)
})

test("legacy dual approval is dropped; editing invalidates an approval and preserves feedback", () => {
  const q = parseQueue(sample()), item = q.items[0]
  expect(item.mode).toBe("reply")
  expect(approve(q, item, "reply")).toBe(true)
  expect(approved(q)).toHaveLength(1)
  update(item, "reply", "New wording")
  expect(item.status).toBe("pending")
  expect(approved(q)).toHaveLength(0)
  expect(feedback([item]).diffs[0]).toMatchObject({ before: "Reply one", after: "New wording" })
  item.replyText = "👋".repeat(141)
  expect(issue(item, "reply")).toContain("Shorten")
  item.replyText = "See https://example.org"
  expect(issue(item, "reply")).toContain("links")
  item.postUrl = "https://x.com/other/status/1?next=/one/status/1"
  expect(issue(item, "reply")).toContain("recipient")
  q.items[1].postUrl = "https://twitter.com/one/status/1?s=2"
  expect(() => parseQueue(JSON.stringify(q))).toThrow()
})

test("one exact message per confirmation, reserved before POST, never a DM or another recipient", async () => {
  const h = await host()
  h.editors.reply.Insert(" ✨")
  await Promise.all([h.env.decide("approve"), h.env.decide("approve")])
  await settle()
  expect(h.requests).toHaveLength(1)
  const { method, url, body, opts, reserved } = h.requests[0]
  expect([method, url, opts]).toEqual(["POST", "/api/session/ses_1/synthetic", { server: "local", directory: "/one", timeout: 10 }])
  expect(body).toMatchObject({ delivery: "steer", resume: true, description: "Approved X reply to @one",
    metadata: { source: "smore-outreach", kind: "reply" } })
  expect(body.description).not.toContain("Reply one")
  expect(body.text).toContain(body.id)
  expect(body.text).toContain("can_send")
  expect(reserved.items[0]).toMatchObject({ handoffId: body.id, status: "checking" })
  expect(h.dialogs[0].body).toContain("Reply one ✨")
  expect(h.dialogs[0].body).toContain("Review")
  const payload = JSON.parse(body.text.split("\n\n").at(-1))
  expect(payload.items).toHaveLength(1)
  expect(payload.items[0]).toMatchObject({ handle: "@one", replyText: "Reply one ✨", mode: "reply" })
  expect(body.text).not.toContain("Private")
  expect(h.disk().items[0].status).toBe("queued")
  expect(h.state.selectedId).toBe("two")
  expect(h.state.receipt).toMatchObject({ kind: "success", text: "@one · Approval posted to “Review”" })
  h.env.dismissReceipt()
  expect(h.state.receipt).toBeUndefined()
  h.env.select("one")
  await h.env.decide("approve")
  expect(h.requests).toHaveLength(1)
  h.env.select("two")
  await h.env.decide("approve")
  expect(h.requests).toHaveLength(2)
  expect(h.requests[1].body.text).not.toContain("Reply one")
  expect(h.requests[1].body.id).not.toBe(body.id)
})

test("a completed autosave after typing or dictation leaves approval usable", async () => {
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
    await h.env.decide("approve")
    expect(h.dialogs[0]).toMatchObject({ confirmLabel: "Approve & send" })
    expect(h.dialogs[0].body).toStartWith(expected + "\n\n")
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0].body.text).toContain(expected)
    expect(h.state.busy).toBe(false)
    expect(h.state.receipt?.kind).toBe("success")
  }
})

test("cancel, changed draft, or changed session never posts", async () => {
  for (const change of ["cancel", "disk", "recipient", "sender", "route", "editor"]) {
    const h = await host()
    h.confirm = async () => {
      if (change === "disk") h.change(q => q.items[0].replyText = "Revised elsewhere")
      if (change === "recipient") h.change(q => q.items[0].handle = "@other")
      if (change === "sender") h.change(q => q.sender.accountId = "different")
      if (change === "editor") h.editors.reply.Insert(" later edit")
      if (change === "route") h.route("/one")
      return change !== "cancel"
    }
    await h.env.decide("approve")
    expect(h.requests).toHaveLength(0)
    expect(h.disk().items[0].status).toBe("pending")
    expect(h.state.receipt).toBeUndefined()
    if (change !== "cancel" && change !== "route") expect(h.state.error).toContain("changed")
  }
})

test("immediate review during an autosave notification never loses the click or changes the selected recipient", async () => {
  const h = await host()
  h.editors.reply.Insert(" after edit")
  await h.tick()
  h.fileChanged.Fire()
  expect(h.state.loading).toBe(false)
  await h.env.decide("approve")
  await settle()
  expect(h.dialogs).toHaveLength(1)
  expect(h.requests).toHaveLength(1)
  expect(h.requests[0].body.text).toContain("Reply one after edit")
  expect(h.state.selectedId).toBe("two")
})

test("a previous delivery update while confirming another recipient leaves both messages intact", async () => {
  const h = await host()
  await h.env.decide("approve")
  await settle()
  h.confirm = async () => {
    h.change(q => q.items[0].status = "sent")
    return true
  }
  await h.env.decide("approve")
  expect(h.state.error).toBe("")
  expect(h.requests).toHaveLength(2)
  expect(h.requests[1].body.text).toContain("Reply two")
  expect(h.disk().items.map((i: any) => i.status)).toEqual(["sent", "queued"])
})

test("an early agent delivery report takes precedence over the chat receipt", async () => {
  const h = await host()
  h.response = (_method: string, _path: string, body: any) => {
    h.change(q => q.items[0].status = "sent")
    return { ok: true, json: { data: { id: body.id, sessionID: h.session.id, type: "synthetic", payload: body } } }
  }
  await h.env.decide("approve")
  await settle()
  expect(h.disk().items[0].status).toBe("sent")
  expect(h.state.queue?.items[0].status).toBe("sent")
  expect(h.state.selectedId).toBe("two")
  expect(h.state.receipt?.kind).toBe("success")
})

test("ambiguous handoff stays locked, a rejected request returns to draft", async () => {
  for (const response of [{ ok: false, status: 0 }, { ok: true, json: {} }, { ok: false, status: 409 }, { ok: false, status: 403 }]) {
    const h = await host()
    h.response = response
    await h.env.decide("approve")
    await settle()
    expect(h.state.receipt?.kind).toBe("warning")
    expect(h.state.receipt?.text).toContain(response.status === 403 ? "declined" : "Couldn’t verify")
    expect(h.disk().items[0].status).toBe(response.status === 403 ? "pending" : "checking")
    if (response.status !== 403) {
      await h.env.decide("approve")
      expect(h.requests.map(r => r.method)).toEqual(["POST", "GET", "GET"])
    } else expect(h.requests).toHaveLength(1)
  }
})

test("lost acknowledgments are reconciled against the exact session, message and text without a second POST", async () => {
  for (const source of ["inbox", "history", "wrong text", "wrong session", "wrong ID", "wrong type", "inbox failure"]) {
    const h = await host()
    h.response = (method: string, path: string) => {
      const { id, text, description } = h.requests[0].body
      if (method === "POST") throw Error("Connection lost")
      if (path.endsWith("/inbox")) {
        if (source === "inbox failure") throw Error("Inbox temporarily unavailable")
        const data = [{ id, type: "synthetic", sessionID: source === "inbox" ? "ses_1" : "ses_2", payload: { text, description } }]
        return { ok: true, json: { data } }
      }
      if (path !== `/api/session/ses_1/message/${id}`) throw Error("Unexpected path")
      return { ok: true, json: { data: { id: source === "wrong ID" ? "msg_other" : id,
        type: source === "wrong type" ? "user" : "synthetic", description, text: source === "wrong text" ? "other" : text,
        ...(source === "wrong session" ? { sessionID: "ses_2" } : {}) } } }
    }
    await h.env.decide("approve")
    const verified = ["inbox", "history", "inbox failure"].includes(source)
    expect(h.state.receipt?.kind).toBe(verified ? "success" : "warning")
    expect(h.disk().items[0].status).toBe(verified ? "queued" : "checking")
    expect(h.requests.map(r => r.method)).toEqual(source === "inbox" ? ["POST", "GET"] : ["POST", "GET", "GET"])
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

test("DM needs a delivered reply, recorded opt-in, and a separate confirmation", async () => {
  const h = await host()
  h.env.field("dm")
  await h.env.consent()
  await h.env.decide("approve")
  expect(h.dialogs).toHaveLength(0)
  h.change(q => q.items[0].status = "sent")
  await h.env.reload()
  await h.env.decide("approve")
  expect(h.requests).toHaveLength(0)
  await h.env.consent()
  expect(h.requests).toHaveLength(0)
  await h.env.decide("approve")
  expect(h.dialogs).toHaveLength(2)
  expect(h.requests[0].body.text).toContain("Private one")
  expect(h.requests[0].body.description).toBe("Approved X DM to @one")
  expect(h.requests[0].body.text).not.toContain("Reply one")
  expect(h.disk().items[0]).toMatchObject({ status: "sent", dmStatus: "queued" })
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

test("sharing feedback is a separate, confirmed drafting request", async () => {
  const h = await host()
  h.env.field("notes")
  h.editors.notes.Insert("Ask about the model they tried")
  await h.tick()
  expect(h.requests).toHaveLength(0)
  await h.env.toChat("feedback")
  expect(h.dialogs[0].confirmLabel).toBe("Share edits with chat")
  expect(h.requests[0].body.text).toContain("Drafting only. Do not send")
  expect(h.requests[0].body.description).toBe("Outbox edits shared with prose-1")
  expect(h.requests[0].body.delivery).toBe("queue")
  expect(h.requests[0].body.text).toContain("Ask about the model they tried")
  expect(h.disk().items[0].status).toBe("pending")
  expect(h.disk().items[0].handoffId).toBeUndefined()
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

test("manual drafts never post to a pinned session or share notes", async () => {
  const h = await host(await manualSample())
  const q = h.state.queue!
  expect(approve(q, q.items[0], "reply")).toBe(false)
  expect(approved(q)).toEqual([])
  await h.env.decide("approve")
  h.env.field("notes")
  h.editors.notes.Insert("Personal note")
  h.env.copyDraft()
  await h.env.toChat("feedback")
  expect(h.copied).toHaveLength(0)
  expect(h.requests).toHaveLength(0)
  expect(h.dialogs).toHaveLength(0)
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
