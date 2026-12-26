// Opt-in macOS integration test. Exercise Desktop's task cancellation, real
// workspace writes and session admission. The only model is a local recorder.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = realpathSync(mkdtempSync(join(tmpdir(), "outreach-smoke-")))
const dir = (name: string) => {
  const path = join(root, name)
  mkdirSync(path, { recursive: true })
  return path
}
const work = dir("Test's workspace")
const config = dir("config/opencode")
const password = crypto.randomUUID()
const env = {
  PATH: process.env.PATH, HOME: dir("home"), TMPDIR: dir("tmp") + "/",
  XDG_CONFIG_HOME: dir("config"), XDG_CACHE_HOME: dir("cache"), XDG_STATE_HOME: dir("state"), XDG_DATA_HOME: dir("data"),
  OPENCODE_CONFIG_DIR: config, OPENCODE_DB: join(root, "test.db"), OPENCODE_SERVER_PASSWORD: password,
  OPENCODE_TEST_HOME: dir("home"), OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  RUNE_DIRS_ROOT: root, OPENCODE_RUNE_HOME: root, OPENCODE_RUNE_OTEL: "0", OPENCODE_BROWSER_MOCK_KEYCHAIN: "1",
}
const inputs: string[] = []
const model = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request) {
    const { messages } = await request.json()
    for (const message of messages) if (message.role === "user")
      inputs.push(typeof message.content === "string" ? message.content : message.content.map((p: any) => p.text).join(""))
    const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
      id: "chatcmpl-test", object: "chat.completion.chunk", model: "chat", created: 12345,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`
    return new Response(chunk({ role: "assistant", content: "Test acknowledgment only" }, null) +
      chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } })
  },
})

async function run() {
  await Bun.write(join(config, "opencode.json"), JSON.stringify({
    model: "fixture/chat", providers: { fixture: {
      name: "Local fixture", package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: "fixture" }, models: { chat: {} },
    } },
  }))
  const queue = join(dir("Test's workspace/.opencode"), "outreach-queue.json")
  const sender = { handle: "@fixture", connectionId: "invalid", accountId: "invalid" }
  const items = ["test_one", "test_two"].map((id, i) => ({
    id, handle: `@${id}`, name: id, postUrl: `https://x.com/${id}/status/${i + 1}`, postDate: "Test",
    originalPost: "Fixture", topic: "Test", mode: "reply", status: "pending", replyText: `Original ${id}`, dmText: `Private ${id}`,
  }))
  const server = Bun.spawn(["opencode", "serve", "--hostname", "127.0.0.1", "--port", "0"],
    { env, cwd: work, stdout: "pipe", stderr: "ignore", timeout: 90_000 })
  try {
    const first = await server.stdout.getReader().read()
    const url = new TextDecoder().decode(first.value).match(/server listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
    assert(url, "Isolated OpenCode server failed to start")
    const api = async (path: string, data?: object) => {
      const response = await fetch(`${url}/api/${path}`, {
        method: data ? "POST" : "GET", body: data && JSON.stringify(data), signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Basic ${btoa("opencode:" + password)}`, "Content-Type": "application/json" },
      })
      assert(response.ok, `${path}: HTTP ${response.status}`)
      const result = await response.json()
      return result.data ?? result
    }
    const info = await api("info")
    assert(info.pid === server.pid && JSON.stringify(info.paths).includes(root), "Refusing to use a shared server")
    const session = await api("session", {
      title: "Outbox smoke test", location: { directory: work }, model: { id: "chat", providerID: "fixture" },
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
    })
    assert(session.location.directory === work && session.model.providerID === "fixture")
    const other = await api("session", {
      title: "Unrelated tab", location: { directory: work }, model: { id: "chat", providerID: "fixture" },
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
    })
    await Bun.write(join(work, ".opencode/outreach-session.json"), JSON.stringify({
      directory: work, id: session.id, serverId: "local", createdAt: session.time.created,
    }))
    // Use a clean install and the actual plugin, including OpenCode's trust flow.
    const installed = Bun.spawnSync(["sh", join(import.meta.dir, "../install.sh")], { env, cwd: work })
    assert.equal(installed.exitCode, 0)
    const script = join(root, "events.json")
    const tree = join(root, "tree.json")
    const open = [
      { t: 1.6, type: "paste", text: "/outreach" },
      { t: 2.3, type: "tap", key: "command-builtin.smore-outreach.open" },
    ]
    const launch = async (events: object[], seconds: number) => {
      await Bun.write(script, JSON.stringify(events))
      const desktop = Bun.spawn(["/Applications/OpenCode.app/Contents/MacOS/OpenCode", "--live", "--realtime",
        "--harness-writes", "--server", url, "--session", other.id, "--script", script,
        "--tree", tree, "--snap", join(root, "scene.png"), "--at", String(seconds), "--size", "1460x860", "--scale", "1"],
      { env, cwd: work, timeout: 45_000, stdout: "ignore", stderr: "pipe" })
      const [code, log] = await Promise.all([desktop.exited, new Response(desktop.stderr).text()])
      assert.equal(code, 0, log.slice(-750))
      return (await Bun.file(tree).json()).elements
    }
    await launch([{ t: 1, type: "tap", key: "plugin-trust-enable" }], 3)
    await Bun.write(queue, await Bun.file(join(import.meta.dir, "../examples/outreach-queue.json")).text())
    const manual = await launch(open, 5)
    assert(manual.some((e: any) => e.key === "copy-draft"))
    assert(!manual.some((e: any) => e.key === "approve" || e.key === "change-pin"))
    assert.deepEqual(inputs, [])
    console.log("Manual outbox loaded with no chat requests")

    await Bun.write(queue, JSON.stringify({ channel: "x", model: "prose-1", campaign: "Test", sender, items }))
    const edited = "Edited fixture ✨"
    await launch([
      // Desktop restores the open Outbox for the same workspace on relaunch.
      { t: 3.4, type: "tap", key: "reply-test_one" },
      { t: 3.6, type: "key", name: "a", cmd: true },
      { t: 3.8, type: "paste", text: edited },
      { t: 5.1, type: "tap", key: "approve" },
      { t: 5.9, type: "tap", key: "plugin-prompt-confirm" },
    ], 9)
    const [firstItem, second] = (await Bun.file(queue).json()).items
    assert.equal(firstItem.replyText, edited)
    assert.equal(firstItem.status, "queued")
    assert.equal(second.status, "pending")
    const history = await api(`session/${session.id}/message`)
    assert.deepEqual(await api(`session/${other.id}/message`), [])
    assert.deepEqual(await api(`session/${other.id}/inbox`), [])
    const incoming = history.filter((x: any) => x.type === "user" || x.type === "synthetic")
    assert.equal(incoming.length, 1)
    const [notice] = incoming
    assert.equal(notice.type, "synthetic")
    assert.equal(notice.id, firstItem.handoffId)
    assert.equal(notice.description, "Approved X reply to @test_one")
    assert.deepEqual(JSON.parse(notice.text.split("\n\n").at(-1)), { sender, items: [{
      id: "test_one", handle: "@test_one", postUrl: items[0].postUrl, mode: "reply", replyText: edited,
    }] })
    assert(inputs.some(text => text.includes(notice.text)), "Agent did not receive the instructions")
    const ui = (await Bun.file(tree).json()).elements.map((e: any) => e.text).join("\n")
    assert(ui.includes("Pinned: Outbox smoke test") && ui.includes("Approval posted to") && !ui.includes("Test acknowledgment only"))
    assert(!ui.includes("can_send") && !ui.includes(edited) && !ui.includes(firstItem.handoffId))
    console.log("Desktop passed: saved edit, single approval to pinned session, unrelated tab untouched, receipt and next draft")
  } finally {
    server.kill()
    await server.exited
  }
}

try {
  await run()
} finally {
  model.stop(true)
  rmSync(root, { recursive: true, force: true })
}
