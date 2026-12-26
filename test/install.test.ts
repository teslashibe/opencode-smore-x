import { expect, test } from "bun:test"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("S’more X keeps the original OpenCode command and storage namespace", async () => {
  const manifest = Bun.TOML.parse(await Bun.file(join(import.meta.dir, "../gui/plugin.toml")).text())
  const pkg = await Bun.file(join(import.meta.dir, "../package.json")).json()
  expect(pkg.name).toBe("opencode-smore-x")
  expect(manifest).toMatchObject({ id: "smore-outreach", name: "S’more X", version: pkg.version })
})

test("install and uninstall affect only the link owned by this checkout", () => {
  const home = mkdtempSync(join(tmpdir(), "outbox test "))
  const config = join(home, "custom config")
  const target = join(config, "plugins", "smore-outreach")
  const run = (...args: string[]) => Bun.spawnSync(["sh", join(import.meta.dir, "../install.sh"), ...args], {
    cwd: home, env: { HOME: home, PATH: process.env.PATH, OPENCODE_CONFIG_DIR: config },
  }).exitCode
  try {
    expect(run()).toBe(0)
    expect(run()).toBe(0)
    expect(existsSync(join(target, "plugin.toml"))).toBe(true)
    expect(run("--uninstall")).toBe(0)
    expect(existsSync(target)).toBe(false)
    symlinkSync("other-checkout", target)
    expect(run()).not.toBe(0)
    expect(run("--uninstall")).not.toBe(0)
    expect(readlinkSync(target)).toBe("other-checkout")
    rmSync(target)
    mkdirSync(target)
    expect(run()).not.toBe(0)
    expect(run("--uninstall")).not.toBe(0)
    expect(lstatSync(target).isDirectory()).toBe(true)
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})
