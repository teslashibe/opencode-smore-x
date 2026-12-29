import { expect, test } from "bun:test"
import { createAPI, SubmitRejected } from "../gui/api"
import { collect, due, listsPath, makeList, mergePosts, parseLists } from "../gui/lists"
import { issue, parseQueue, postID, visibleItems } from "../gui/queue"
import type { OutreachQueue } from "../gui/types"

const trailList = makeList("list-1", "Trail notes", "from:demo_trails", "hourly")

function tweet(id: number) {
  return { id: String(id), text: `Map ${id}`, author: { userName: "demo_trails", name: "Morgan" }, createdAt: 1704067200 + id }
}

test("lists round-trip trimmed searches with operators and stable order", () => {
  expect(listsPath).toBe(".opencode/outreach-lists.json")
  expect(parseLists("")).toEqual([])
  const list = makeList("two", "  Maps ", "  one OR two \r\n\r\n from:demo_trails\none OR two \n", "off")
  expect(list).toEqual({ id: "two", name: "Maps", queries: ["one OR two", "from:demo_trails"], cadence: "off" })
  const lists = [list, { ...trailList, lastTickedAt: "2026-12-29T04:30:42.123Z" }]
  expect(parseLists(JSON.stringify({ schemaVersion: 1, lists }))).toEqual(lists)
  for (const [name, queries] of [["", "one"], ["two\nlines", "one"], ["a".repeat(81), "one"], ["Name", " \n "],
    ["Name", "a".repeat(513)], ["Name", "a\nb\nc\nd\ne\nf"], ["Name", "term\u202e"]])
    expect(() => makeList("two", name, queries, "hourly")).toThrow()
})

test("corrupt files cannot silently replace lists or change tick settings", () => {
  const file = (...lists: unknown[]) => JSON.stringify({ schemaVersion: 1, lists })
  for (const raw of [" ", "{", "null", "[]", "{}", '{"schemaVersion":2,"lists":[]}', '{"schemaVersion":1,"lists":{}}',
    '{"schemaVersion":1,"lists":[],"hourly":true}', file(null), file(trailList, trailList)])
    expect(() => parseLists(raw)).toThrow()
  for (const change of [{ id: "" }, { name: 7 }, { cadence: "always" }, { approved: true }, { queries: "one" },
    { queries: ["one", "one"] }, { queries: ["one\ntwo"] }, { queries: ["   "] }, { queries: [1] },
    { lastTickedAt: null }, { lastTickedAt: "2026-02-30T12:00:00Z" }, { lastTickedAt: "2026" }, { lastTickedAt: 0 }])
    expect(() => parseLists(file({ ...trailList, ...change }))).toThrow()
  expect(() => parseLists('{"private text"')).toThrow("Check the JSON in the saved X lists file")
})

test("an hourly list becomes due one hour after its last successful tick", () => {
  const lastTickedAt = "2026-12-28T12:00:00Z"
  const now = Date.parse(lastTickedAt)
  const saved = { ...trailList, lastTickedAt }
  expect(due(trailList, now)).toBe(true)
  expect(due({ ...trailList, cadence: "off" }, now)).toBe(false)
  expect(due(saved, now - 1)).toBe(false)
  expect(due(saved, now + 3_599_999)).toBe(false)
  expect(due(saved, now + 3_600_000)).toBe(true)
  expect(due({ ...saved, lastTickedAt: "broken" }, now)).toBe(false)
})

test("a tick keeps the source, match and thread, leaving the reply and DM empty", async () => {
  const id = "1998765432109876543"
  const parent = { kind: "parent", name: "Sam", handle: "@sam", postUrl: "https://x.com/sam/status/8",
    postDate: "2026-12-28T07:00:00.000Z", text: "Which trail?" }
  const row = {
    id, text: "North path\nby the lake", url: `https://twitter.com/demo_trails/status/${id}?s=20`,
    author: { username: "@demo_trails", name: "Morgan Reed" }, createdAt: "Mon Dec 28 09:00:00 +0100 2026",
    thread: [parent, parent, { ...parent, postUrl: "https://example.org/sam/status/9" }],
    quotedTweet: { id: "7", user: { screen_name: "maps" }, full_text: "Trail map" },
    replyText: "Suggestion", dmText: "Suggestion", notes: "Suggestion", status: "sent", optedInAt: "now",
  }
  const [item] = await collect(trailList, 25, async () => ({ items: 1, output: { found: true, data: row } }))
  expect(item).toMatchObject({
    id, listId: trailList.id, handle: "@demo_trails", name: "Morgan Reed", postUrl: `https://x.com/demo_trails/status/${id}`,
    postDate: "2026-12-28T08:00:00.000Z", originalPost: row.text, matchReason: "Trail notes · from:demo_trails",
    mode: "reply", status: "pending", originalReply: "", replyText: "", originalDm: "", dmText: "", notes: "",
  })
  expect(item.optedInAt).toBeUndefined()
  expect(item.thread).toHaveLength(2)
  expect(item.thread?.[0]).toEqual(parent)
  expect(item.thread?.[1]).toMatchObject({ kind: "quote", handle: "@maps", text: "Trail map" })
  expect(issue(item, "reply")).toContain("Write")
  expect(trailList.lastTickedAt).toBeUndefined()
})

test("posts need an exact ID and a safe matching author", async () => {
  const exact = "1998765432109876543"
  const posts = await collect(trailList, 25, async () => [
    { ...tweet(1), id: Number(exact) }, { ...tweet(1), id: "1e9" }, { ...tweet(1), id: "01" }, { ...tweet(1), id: 1.5 },
    { ...tweet(1), author: { username: "@@me" } }, { ...tweet(1), author: { username: "foo/bar" } },
    { ...tweet(1), url: "https://x.com/else/status/1" }, { ...tweet(1), url: "https://x.com/demo_trails/status/2" },
    { ...tweet(1), url: "https://x.com.example.org/demo_trails/status/1" },
    { id_str: exact, user: { screen_name: "map_reader" }, full_text: "Here", created_at: "2026-01-02T03:04:05Z" },
    { tweetId: 2, authorHandle: "@two", text: "Two", timestamp: 1704067200000 },
    { url: "https://twitter.com/three/status/3", text: "Three" },
  ])
  expect(posts.map(p => [postID(p.postUrl), p.handle])).toEqual([[exact, "@map_reader"], ["2", "@two"], ["3", "@three"]])
  expect(posts[1].postDate).toBe("2024-01-01T00:00:00.000Z")
})

test("searches share the tick budget, deduplicate results and page only with a new cursor", async () => {
  const list = makeList("both", "Trails", "maps\nroutes", "off")
  const calls: unknown[] = []
  const posts = await collect(list, 4, async (query, limit, cursor) => {
    calls.push([query, limit, cursor])
    if (query === "routes") return { output: { data: [tweet(1), tweet(3)] } }
    if (!cursor) return { output: { data: { tweets: [tweet(1)], nextCursor: "one+two=" } } }
    return { tweets: [tweet(2)], nextCursor: "one+two=" }
  })
  expect(calls).toEqual([["maps", 2, undefined], ["routes", 3, undefined], ["maps", 2, "one+two="]])
  expect(posts.map(p => p.id)).toEqual(["3", "2", "1"])
  expect(posts[2].matchReason).toBe("Trails · maps")
  expect(posts[0].matchReason).toBe("Trails · routes")
})

test("a full or oversized first page still leaves room for the second query without buying extra pages", async () => {
  const list = makeList("both", "Trails", "maps\nroutes", "off")
  for (const size of [13, 30]) {
    const limits: number[] = []
    const posts = await collect(list, 25, async (query, limit) => {
      limits.push(limit)
      const data = Array.from({ length: query === "maps" ? size : limit }, (_, i) => tweet((query === "maps" ? 1 : 31) + i))
      return { output: { data, nextCursor: "more" } }
    })
    expect(limits).toEqual([13, 12])
    expect(posts).toHaveLength(25)
    expect(posts[0].id).toBe("42")
  }
})

test("native pages can overrun a request; keep the newest 100 across queries", async () => {
  const list = makeList("both", "Trails", "maps\nroutes", "off")
  const limits: number[] = []
  const posts = await collect(list, 100, async (query, limit) => {
    limits.push(limit)
    const start = query === "maps" ? 1 : 51
    const data = Array.from({ length: query === "maps" ? 50 : 55 }, (_, i) => tweet(start + i))
    return { output: { data, nextCursor: "next" } }
  })
  expect(limits).toEqual([50, 50])
  expect(posts).toHaveLength(100)
  expect(posts[0].id).toBe("105")
  expect(posts.at(-1)?.id).toBe("6")
})

test("empty, repeated and endless pages cannot spend beyond the tick limit", async () => {
  expect(await collect(trailList, 25, async () => ({ items: 0, output: {} }))).toEqual([])
  for (const [mode, expected] of [["empty", 1], ["duplicate", 2], ["endless", 5]] as const) {
    const limits: number[] = []
    const posts = await collect(trailList, 100, async (_, limit) => {
      limits.push(limit)
      const data = mode === "empty" ? null : [tweet(mode === "duplicate" ? 1 : limits.length)]
      return { output: { found: !!data, data, nextCursor: `page-${limits.length}` } }
    })
    expect(limits).toEqual(Array(expected).fill(50))
    expect(posts).toHaveLength(mode === "empty" ? 0 : mode === "duplicate" ? 1 : 5)
  }
})

test("invalid settings stop before search; malformed results and uncertain charges stop the entire tick", async () => {
  const list = makeList("both", "Trails", "maps\nroutes", "hourly")
  let calls = 0
  const search = async () => { calls++; return [] }
  for (const limit of [0, 1.5, 101, NaN]) await expect(collect(list, limit, search)).rejects.toThrow()
  await expect(collect({ ...list, queries: ["one\ntwo"] }, 25, search)).rejects.toThrow()
  expect(calls).toBe(0)
  for (const result of [null, {}, { output: {} }, { output: { data: null, found: true } }, { output: { data: [null] } },
    { output: { data: { tweets: "broken" } } }, { output: { data: [{}] } }, { success: false, output: { data: [tweet(1)] } },
    { isError: true, output: { data: [tweet(1)] } }, { output: { data: [tweet(1)], nextCursor: 3 } }]) {
    calls = 0
    await expect(collect(list, 25, async () => { calls++; return result })).rejects.toThrow("Check credit usage")
    expect(calls).toBe(1)
  }
  const queries: string[] = []
  await expect(collect(list, 25, async query => {
    queries.push(query)
    if (query === "maps") return { output: { data: [tweet(1)], nextCursor: "more" } }
    throw new Error("Charge uncertain")
  })).rejects.toThrow("Charge uncertain")
  expect(queries).toEqual(["maps", "routes"])
  expect(list.lastTickedAt).toBeUndefined()
})

test("merging by post ID appends once and preserves every existing draft, decision and receipt in place", async () => {
  const posts = await collect(trailList, 25, async () => [1, 2, 3, 4, 5, 6].map(tweet))
  const [fresh, checking, sent, approved, skipped, edited] = posts
  const queue: OutreachQueue = {
    schemaVersion: 1, campaign: "Trails", channel: "x", model: "", delivery: "direct", updatedAt: "",
    items: [
      { ...edited, id: "old", postUrl: "https://twitter.com/demo_trails/status/1?s=20", notes: "Keep", replyText: "My edit", dmText: "Also mine" },
      { ...skipped, status: "skipped" },
      { ...approved, status: "approved", approvedText: "Approval snapshot", replyText: "Confirmed" },
      { ...sent, status: "sent", replyText: "Delivered", replyUrl: "https://x.com/i/web/status/33" },
      { ...checking, status: "checking", handoffId: "original" },
    ],
  }
  const before = JSON.stringify(queue.items)
  const first = queue.items[0]
  expect(mergePosts(queue, [...posts, { ...fresh, id: "duplicate" }])).toBe(1)
  expect(mergePosts(queue, posts)).toBe(0)
  expect(queue.items).toHaveLength(6)
  expect(queue.items[0]).toBe(first)
  expect(JSON.stringify(queue.items.slice(0, 5))).toBe(before)
  expect(queue.items[5]).toEqual(fresh)
})

test("a bad link or conflicting draft ID leaves the entire merge unapplied", async () => {
  const [one, two] = await collect(trailList, 25, async () => [tweet(1), tweet(2)])
  const queue = parseQueue('{"channel":"x","delivery":"manual","items":[]}')
  for (const bad of [{ ...two, id: one.id }, { ...two, postUrl: "https://example.org/status/1" }]) {
    expect(() => mergePosts(queue, [one, bad])).toThrow()
    expect(queue.items).toEqual([])
  }
})

test("sorting changes only the view, keeps ties stable and leaves undated posts last", async () => {
  const [newer, older] = await collect(trailList, 25, async () => [tweet(1), tweet(2)])
  const items = [{ ...older, postDate: "", id: "unknown" }, older, newer, { ...newer, id: "tie" }]
  expect(visibleItems(items, "all").map(p => p.id)).toEqual(["2", "tie", "1", "unknown"])
  expect(visibleItems(items, "all", true).map(p => p.id)).toEqual(["1", "2", "tie", "unknown"])
  expect(items.map(p => p.id)).toEqual(["unknown", "1", "2", "tie"])
})

const apiOrigin = "https://app.makesmores.com"
const apiBinding = "b".repeat(64)
const apiID = "11111111-2222-4333-8444-555555555555"
const apiScopes = ["x:signals:read", "outreach:read outreach:send x:inbox:read reddit:posts:read reddit:posts:write"]
const apiNonce = (label: string) => label.padEnd(43, "_")
const apiOK = (json: unknown) => ({ status: 200, ok: true, json })

function apiFields(text: string): Record<string, string> {
  return Object.fromEntries(text.split("&").map(field => {
    const [key, value] = field.split("=")
    return [key, decodeURIComponent(value)]
  }))
}

function apiFixture() {
  const h = {
    available: true, writable: true, stored: null as string | null, killed: false, memory: new Map<string, number>(),
    children: [] as ProcessSpec[], opened: [] as string[], calls: [] as HttpRequest[], forms: [] as Record<string, string>[],
    proof: (_step: number): object => ({}), token: (_step: number): object => ({}),
    answer: (_request: HttpRequest): unknown => apiOK({ items: [] }),
    camp: null as null | { hint(): string; openSignIn(): void },
  }
  const start = (i: number) => ({ port: 49152, state: apiNonce("state" + i), challenge: apiNonce("challenge" + i) })
  const line = (value: object) => JSON.stringify(value) + "\r\n"
  let output: (stream: string, chunk: string) => void
  let exit: () => void
  const listeners = new Map<string, Set<(v: number) => void>>()
  const services = {
    App: { Platform: "macos" },
    Contracts: { Use: (name: string) => {
      expect(name).toBe("smore-openwork.x")
      return { Get: () => h.camp, Changed: { Connect() {} } }
    } },
    Store: { Memory(name: string, initial: number) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      return {
        Changed: { Connect(fn: (v: number) => void) { listeners.get(name)!.add(fn) } },
        Get: () => h.memory.get(name) ?? initial,
        Set(value: number) {
          h.memory.set(name, value)
          for (const fn of listeners.get(name)!) fn(value)
        },
      }
    } },
    Secrets: {
      Available: () => h.available,
      GetAsync: async () => h.stored,
      SetAsync: async (_key: string, value: string) => { if (h.writable) h.stored = value; return h.writable },
      DeleteAsync: async () => { const had = !!h.stored; h.stored = null; return had },
    },
    Process: { Spawn(spec: ProcessSpec) {
      h.children.push(spec)
      return {
        Output: { Connect(fn: typeof output) {
          output = fn
          const first = line(start(1))
          output("stdout", first.slice(0, 7))
          output("stderr", "ignored")
          output("stdout", first.slice(7))
        } },
        Exited: { Connect(fn: typeof exit) { exit = fn } },
        Running: () => !h.killed, Kill() { h.killed = true; exit() },
      }
    } },
    System: {
      RandomId: () => apiID,
      OpenExternal(url: string) {
        const i = h.opened.push(url)
        if (url.startsWith(apiOrigin + "/api/connect/x-replies/")) return
        const proof = { iss: apiOrigin, state: start(i).state, code: apiNonce("code" + i), verifier: apiNonce("verifier" + i) }
        output("stdout", line({ ...proof, ...h.proof(i) }) + (i === 1 ? line(start(2)) : ""))
      },
    },
    Http: { async FetchAsync(req: HttpRequest) {
      h.calls.push(req)
      if (req.url === apiOrigin + "/oauth/register") return apiOK({ ...req.json, client_id: apiNonce("client") })
      if (req.url !== apiOrigin + "/oauth/token") return h.answer(req)
      const fields = apiFields(req.body!)
      const i = h.forms.push(fields)
      const scope = apiScopes[fields.resource.endsWith("/mcp") ? 0 : 1].split(" ").sort().join(" ")
      return apiOK({ token_type: "Bearer", access_token: apiNonce("access" + i), refresh_token: apiNonce("refresh" + i),
        scope, resource: fields.resource, smore_account_binding: apiBinding, expires_in: 900, ...h.token(i) })
    } },
  }
  const ctx = { GetService: (name: keyof typeof services) => services[name] } as unknown as WindowContext
  return { h, api: createAPI(ctx), reopen: (camp = false) => createAPI(ctx, camp) }
}

test("one public client pairs independent PKCE approvals and restores only the opaque account binding", async () => {
  const { h, api, reopen } = apiFixture()
  expect(await api.session()).toBe("")
  expect(h.calls).toHaveLength(0)
  expect(h.children).toHaveLength(0)
  expect(await Promise.all([api.signIn(), api.signIn()])).toEqual([apiBinding, apiBinding])
  expect(h.children).toHaveLength(1)
  expect(h.children[0]).toMatchObject({ program: "/usr/bin/python3", cwd: "/" })
  expect(h.children[0].args).toContain("-I")
  expect(h.calls.map(req => req.url)).toEqual(["/oauth/register", "/oauth/token", "/oauth/token"].map(path => apiOrigin + path))
  const redirect = "http://127.0.0.1:49152/callback"
  expect(h.calls[0].json).toMatchObject({ redirect_uris: [redirect], token_endpoint_auth_method: "none" })
  expect(h.opened).toHaveLength(2)
  h.opened.forEach((url, index) => {
    const i = index + 1
    const resource = apiOrigin + (i === 1 ? "/api/v1/mcp" : "/api/v1/x")
    const client = { client_id: apiNonce("client"), redirect_uri: redirect, resource }
    expect(url.split("?")[0]).toBe(apiOrigin + "/oauth/authorize")
    expect(apiFields(url.split("?")[1])).toEqual({ ...client, response_type: "code", scope: apiScopes[index],
      state: apiNonce("state" + i), code_challenge: apiNonce("challenge" + i), code_challenge_method: "S256" })
    expect(h.forms[index]).toEqual({ ...client, grant_type: "authorization_code", code: apiNonce("code" + i),
      code_verifier: apiNonce("verifier" + i), smore_account_binding: "1" })
    expect(h.calls[i].headers?.["content-type"]).toBe("application/x-www-form-urlencoded")
    for (const kind of ["access", "refresh", "verifier", "code"])
      expect(JSON.stringify([h.children, h.opened])).not.toContain(apiNonce(kind + i))
  })
  expect(await reopen().session()).toBe(apiBinding)
  expect([...h.memory.values()].every(Number.isInteger)).toBe(true)
  await api.signOut()
  expect(await reopen().session()).toBe("")
  expect(h.stored).toBeNull()
})

test("reply approval opens only the browser review URL and waits for the matching decision", async () => {
  const { h, api } = apiFixture()
  const binding = await api.signIn()
  const body = { voice_confirmation: { notes: "Private details" } }
  const path = apiOrigin + "/api/connect/x-replies"
  const status = path + "/" + apiID + "/status"
  let polls = 0
  h.answer = req => {
    if (req.method === "POST") return apiOK({ review_id: apiID })
    return apiOK({ review_id: apiID, approved: ++polls === 2 })
  }
  const prior = globalThis.task
  try {
    globalThis.task = { wait: async () => {} } as any
    expect(await api.reviewReply(binding, body, () => true)).toBe(apiID)
    expect(h.opened.slice(2)).toEqual([apiOrigin + "/api/connect/x-replies/" + apiID])
    expect(h.calls.slice(3).map(r => [r.method, r.url, r.json])).toEqual([
      ["POST", path, body], ["GET", status, undefined], ["GET", status, undefined],
    ])
    for (const req of h.calls.slice(3)) expect(req.headers?.authorization).toBe("Bearer " + apiNonce("access2"))
    expect(h.stored).not.toContain("Private details")
  } finally { globalThis.task = prior }
})

test("malformed, mismatched, expired and cancelled reviews cannot grant approval or submit", async () => {
  const prior = globalThis.task
  try {
    for (const outcome of ["malformed", "mismatch", "cancel", "denied", "timeout", "wrong type", "account"]) {
      const { h, api } = apiFixture()
      const binding = await api.signIn()
      let active = true
      globalThis.task = { wait: async () => {
        if (outcome === "cancel") active = false
        if (outcome === "account") api.cancel()
      } } as any
      h.answer = req => {
        if (req.method === "POST") return apiOK({ review_id: outcome === "malformed" ? "../another" : apiID })
        if (outcome === "denied") return { status: 404, ok: false }
        return apiOK({ review_id: outcome === "mismatch" ? apiID.replace("1111", "2222") : apiID,
          approved: outcome === "wrong type" ? "true" : outcome !== "timeout" })
      }
      await expect(api.reviewReply(binding, {}, () => active)).rejects.toThrow()
      expect(h.opened.length).toBe(outcome === "malformed" ? 2 : 3)
      expect(h.calls.slice(3).filter(req => req.method === "POST")).toHaveLength(1)
      expect(h.calls.slice(3).every(req => req.url.startsWith(apiOrigin + "/api/connect/x-replies"))).toBe(true)
      if (outcome === "timeout") expect(h.calls.slice(4)).toHaveLength(150)
    }
  } finally { globalThis.task = prior }
})

test("mismatched grants, invalid callbacks and unavailable keychains leave no usable session", async () => {
  for (const bad of [{ scope: apiScopes[0] }, { scope: apiScopes[1] + " agents:read" }, { smore_account_binding: "" },
    { smore_account_binding: "a".repeat(64) }, { resource: apiOrigin + "/api/v1/mcp" }, { client_id: apiNonce("other") },
    { access_token: apiNonce("smd_fixture") }, { refresh_token: apiNonce("refresh1") }, { token_type: "Basic" }]) {
    const { h, api } = apiFixture()
    h.token = i => i === 2 ? bad : {}
    await expect(api.signIn()).rejects.toThrow()
    expect(h.stored).toBeNull()
    expect(h.killed).toBe(true)
  }
  for (const bad of [{ state: apiNonce("wrong") }, { iss: "https://example.org" }, { code: apiNonce("code1") }, { code: "" }]) {
    const { h, api } = apiFixture()
    h.proof = i => i === 2 ? bad : {}
    await expect(api.signIn()).rejects.toThrow()
    expect(h.forms).toHaveLength(1)
    expect(h.stored).toBeNull()
  }
  for (const key of ["available", "writable"] as const) {
    const { h, api } = apiFixture()
    h[key] = false
    await expect(api.signIn()).rejects.toThrow()
    expect(await api.session()).toBe("")
    if (!h.available) expect(h.opened).toHaveLength(0)
  }
})

test("cancelling an approval or signing out during refresh cannot restore a session or send", async () => {
  const first = apiFixture()
  first.h.proof = () => { first.api.cancel(); return {} }
  await expect(first.api.signIn()).rejects.toThrow("cancelled")
  expect(first.h.killed).toBe(true)
  expect(first.h.forms).toHaveLength(0)
  const { h, api } = apiFixture()
  let leave: Promise<void> | undefined
  h.token = i => {
    if (i === 3) leave = api.signOut()
    return { expires_in: i === 2 ? 1 : 900 }
  }
  const binding = await api.signIn()
  await expect(api.submit(binding, {}, () => true)).rejects.toBeInstanceOf(SubmitRejected)
  await leave
  expect(h.calls).toHaveLength(4)
  expect(await api.session()).toBe("")
})

test("simultaneous calls rotate each grant once, with its own audience, refresh token and binding request", async () => {
  const { h, api, reopen } = apiFixture()
  h.token = i => ({ expires_in: i <= 2 ? 1 : 900 })
  const binding = await api.signIn()
  await Promise.all([api.connections(binding), reopen().connections(binding)])
  h.answer = () => apiOK({ jsonrpc: "2.0", id: 1, result: { structuredContent: { output: [] } } })
  await api.search(binding, "one", 10)
  expect(h.forms.slice(2)).toEqual([2, 1].map(i => ({
    client_id: apiNonce("client"), grant_type: "refresh_token", resource: h.forms[i - 1].resource,
    refresh_token: apiNonce("refresh" + i), smore_account_binding: "1",
  })))
  expect(h.calls.filter(req => req.headers?.authorization).map(req => req.headers?.authorization))
    .toEqual([3, 3, 4].map(i => "Bearer " + apiNonce("access" + i)))
  expect(await reopen().session()).toBe(binding)
})

test("a failed or mismatched refresh cannot replay a consumed token, even from a new window", async () => {
  for (const failure of [() => ({ smore_account_binding: "a".repeat(64) }), () => ({ refresh_token: apiNonce("refresh2") }),
    () => { throw new Error("private response") }]) {
    const { h, api, reopen } = apiFixture()
    h.token = i => i === 3 ? failure() : { expires_in: 1 }
    const binding = await api.signIn()
    await expect(api.connections(binding)).rejects.toThrow("Sign in")
    await expect(reopen().connections(binding)).rejects.toThrow("Sign in")
    expect(h.forms).toHaveLength(3)
    expect(h.calls).toHaveLength(4)
  }
})

test("a change of account invalidates pending responses and keeps the old panel from sending", async () => {
  const { h, api, reopen } = apiFixture()
  const binding = await api.signIn()
  const replacement = apiFixture()
  replacement.h.token = () => ({ smore_account_binding: "a".repeat(64) })
  const next = await replacement.api.signIn()
  h.answer = () => { h.stored = replacement.h.stored; return apiOK({ items: [] }) }
  await expect(api.connections(binding)).rejects.toThrow()
  expect(await reopen().session()).toBe(next)
  await expect(api.submit(binding, {}, () => true)).rejects.toBeInstanceOf(SubmitRejected)
  expect(h.calls).toHaveLength(4)
})

test("Camp sign-in and both browser approvals must agree on the active account and workspace", async () => {
  const hint = apiID + "." + "a".repeat(64)
  for (const step of [1, 2, 3]) {
    const { h, api, reopen } = apiFixture()
    let opened = 0
    h.camp = { hint: () => "", openSignIn: () => { opened++ } }
    expect(await api.signIn()).toBe("")
    expect(opened).toBe(1)
    expect(h.calls).toBeEmpty()
    h.camp.hint = () => hint
    h.token = i => ({ smore_account_matched: i !== step, expires_in: 1 })
    if (step === 3) {
      await api.signIn()
      await expect(api.connections(apiBinding)).rejects.toThrow()
    } else await expect(api.signIn()).rejects.toThrow()
    expect(h.forms.map(f => f.smore_account_hint)).toEqual(Array(step).fill(hint))
    expect(await reopen().session()).toBe("")
  }
})

test("Camp sign-out or switching the workspace during review prevents submission and credit use", async () => {
  const { h, api, reopen } = apiFixture()
  h.camp = { hint: () => apiID + "." + "a".repeat(64), openSignIn() {} }
  h.token = () => ({ smore_account_matched: true })
  const binding = await api.signIn()
  expect(await reopen().session()).toBe(binding)
  await expect(api.submit(binding, {}, async () => {
    h.camp!.hint = () => apiID + "." + "c".repeat(64)
    return true
  })).rejects.toBeInstanceOf(SubmitRejected)
  expect(await api.session()).toBe("")
  await expect(api.search(binding, "query", 10)).rejects.toThrow()
  h.camp.hint = () => { throw Error("Contract changed") }
  expect(await api.session()).toBe("")
  await expect(api.submit(binding, {}, () => true)).rejects.toBeInstanceOf(SubmitRejected)
  h.camp = null
  expect(await api.session()).toBe("")
  expect(await reopen().session()).toBe("")
  expect(h.calls).toHaveLength(3)
})

test("the Camp bundle waits for its account provider even with a valid standalone session in Keychain", async () => {
  const { h, api, reopen } = apiFixture()
  const binding = await api.signIn()
  const bundled = reopen(true)
  expect(await bundled.session()).toBe("")
  await expect(bundled.signIn()).rejects.toThrow()
  await expect(bundled.connections(binding)).rejects.toThrow()
  await expect(bundled.submit(binding, {}, () => true)).rejects.toBeInstanceOf(SubmitRejected)
  expect(h.opened).toHaveLength(2)
  expect(h.calls).toHaveLength(3)
})

test("other windows receive sign-in and sign-out changes without exposing credentials or interrupting the signer", async () => {
  const { api, reopen } = apiFixture()
  const peer = reopen()
  const events: string[] = []
  api.accountChanged.Connect(() => events.push("first"))
  peer.accountChanged.Connect(() => events.push("peer"))
  expect(await api.signIn()).toBe(apiBinding)
  expect(events).toEqual(["peer"])
  expect(await peer.session()).toBe(apiBinding)
  await peer.signOut()
  expect(events).toEqual(["peer", "first"])
  expect(await api.session()).toBe("")
})

test("a stale search or draft stops after token rotation and before the paid request", async () => {
  const { h, api } = apiFixture()
  h.token = step => ({ expires_in: step <= 2 ? 1 : 900 })
  const binding = await api.signIn()
  await expect(api.search(binding, "query", 10, undefined, () => h.forms.length < 3)).rejects.toThrow()
  await expect(api.draft(binding, {}, () => h.forms.length < 4)).rejects.toThrow()
  expect(h.forms).toHaveLength(4)
  expect(h.calls.filter(call => call.headers?.authorization)).toBeEmpty()
})

test("only verified connected accounts are selectable, with counts from the server", async () => {
  const { h, api } = apiFixture()
  const binding = await api.signIn()
  const item = { connection_id: apiID, x_user_id: "123", handle: "sender", status: "connected", sent_replies_count: 7 }
  const bad = [{ status: "expired" }, { state: "verifying" }, { handle: "x/y" }, { x_user_id: 123 },
    { x_user_id: "0" }, { connection_id: "" }, { challenge: {} }, { account_id: "../" }]
  h.answer = () => apiOK({ items: [item, ...bad.map(change => ({ ...item, ...change }))] })
  expect(await api.connections(binding)).toEqual([
    { handle: "@sender", userId: "123", connectionId: apiID, accountId: "123", sentRepliesCount: 7 },
  ])
  expect(h.calls.at(-1)).toMatchObject({ method: "GET", url: apiOrigin + "/api/v1/x/accounts?view=connections",
    headers: { authorization: "Bearer " + apiNonce("access2") } })
})

test("search buys one Latest page per request and decodes structured or text content without exposing tool errors", async () => {
  const { h, api } = apiFixture()
  const binding = await api.signIn()
  const page = { output: { data: [] } }
  for (const result of [{ structuredContent: page }, { content: [{ type: "text", text: JSON.stringify(page) }] }]) {
    h.answer = () => apiOK({ jsonrpc: "2.0", id: 1, result })
    expect(await api.search(binding, "from:example", 25, "next+1")).toEqual(page)
    expect(h.calls.at(-1)).toMatchObject({ method: "POST", url: apiOrigin + "/api/v1/mcp",
      headers: { authorization: "Bearer " + apiNonce("access1"), accept: "application/json, text/event-stream" },
      json: { method: "tools/call", params: { name: "smore_lookup_x_search",
        arguments: { query: "from:example", queryType: "Latest", limit: 25, cursor: "next+1" } } } })
  }
  h.answer = () => apiOK({ jsonrpc: "2.0", id: 1, result: { isError: true, structuredContent: page, message: "private" } })
  await expect(api.search(binding, "query", 1)).rejects.toThrow("Check your credits")
  expect(h.calls).toHaveLength(6)
})

test("only fixed receipt and draft routes accept the signed-in user’s REST token", async () => {
  const { h, api } = apiFixture()
  const binding = await api.signIn()
  h.answer = () => apiOK({ draft_id: apiID })
  const key = "key:123:smore-x:12345678"
  await api.receipt(binding, key)
  await api.receipt(binding, apiID)
  expect(await api.draft(binding, { model: "prose-1" })).toBe(apiID)
  await api.getDraft(binding, apiID)
  await expect(api.getDraft(binding, "../mcp")).rejects.toThrow()
  await expect(api.receipt(binding, key + "&action=cancel")).rejects.toThrow()
  await expect(api.search("wrong", "query", 10)).rejects.toThrow()
  await expect(api.draft("", {})).rejects.toThrow()
  await expect(api.submit("wrong", {}, () => true)).rejects.toBeInstanceOf(SubmitRejected)
  const requests = h.calls.slice(3)
  expect(requests.map(r => [r.method, r.url.slice(apiOrigin.length)])).toEqual([
    ["GET", "/api/v1/x/outreach?id=" + encodeURIComponent(key)], ["GET", "/api/v1/x/outreach?id=" + apiID],
    ["POST", "/api/v1/drafts"], ["GET", "/api/v1/drafts/" + apiID],
  ])
  expect(requests.every(r => r.headers?.authorization === "Bearer " + apiNonce("access2"))).toBe(true)
})

test("submit rechecks after refresh, sends once and distinguishes explicit refusals from uncertain delivery", async () => {
  const { h, api } = apiFixture()
  h.token = i => ({ expires_in: i === 2 ? 1 : 900 })
  const binding = await api.signIn()
  const body = { idempotency_key: "smore-x:fixture" }
  await expect(api.submit(binding, body, () => h.forms.length < 3)).rejects.toBeInstanceOf(SubmitRejected)
  expect(h.calls).toHaveLength(4)
  for (const [status, code, rejected] of [[400, "invalid_request", true], [403, "insufficient_scope", true],
    [409, "idempotency_conflict", false], [400, "unknown", false], [503, "request_timeout", false], [0, "", false],
    [401, "invalid_token", true]] as const) {
    const before = h.calls.length
    h.answer = () => {
      if (!status) throw new Error("private transport details")
      return { status, ok: false, json: { code, message: "private response" } }
    }
    const error = await api.submit(binding, body, () => true).catch(e => e)
    expect(error).toBeInstanceOf(Error)
    expect(error instanceof SubmitRejected).toBe(rejected)
    expect(error.message).not.toContain("private")
    expect(h.calls).toHaveLength(before + 1)
    expect(h.calls.at(-1)).toMatchObject({ method: "POST", url: apiOrigin + "/api/v1/x/outreach?action=submit", json: body })
  }
  expect(await api.session()).toBe("")
})
