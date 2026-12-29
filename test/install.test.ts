import { expect, test } from "bun:test"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

test("the package, source repository and Desktop plugin share the smore-x ID", async () => {
  const manifest = Bun.TOML.parse(await Bun.file(join(import.meta.dir, "../gui/plugin.toml")).text())
  const pkg = await Bun.file(join(import.meta.dir, "../package.json")).json()
  expect(pkg.name).toBe("smore-x")
  expect(pkg.repository.url).toBe("git+https://github.com/teslashibe/smore-x.git")
  expect(pkg.version).toBe("0.7.0")
  expect(manifest).toMatchObject({ id: "smore-x", name: "S’more X", version: pkg.version })
  expect(manifest.capabilities.sort()).toEqual(["microphone", "network", "process", "secrets", "server-rpc", "workspace-write"])
  expect(manifest.stores).toContainEqual({ name: "settings", scope: "global" })
})

test("install and uninstall affect only the link owned by this checkout", () => {
  const home = mkdtempSync(join(tmpdir(), "outbox test "))
  const config = join(home, "custom config")
  const plugins = join(config, "plugins")
  const target = join(plugins, "smore-x")
  const legacy = join(plugins, "smore-outreach")
  const gui = join(import.meta.dir, "../gui")
  const run = (...args: string[]) => Bun.spawnSync(["sh", join(import.meta.dir, "../install.sh"), ...args], {
    cwd: home, env: { HOME: home, PATH: process.env.PATH, OPENCODE_CONFIG_DIR: config },
  }).exitCode
  try {
    mkdirSync(plugins, { recursive: true })
    symlinkSync(relative(plugins, gui), legacy)
    expect(run()).toBe(0)
    expect(() => lstatSync(legacy)).toThrow()
    symlinkSync(gui, legacy)
    expect(run()).toBe(0)
    expect(() => lstatSync(legacy)).toThrow()
    expect(existsSync(join(target, "plugin.toml"))).toBe(true)
    symlinkSync("other-checkout", legacy)
    expect(run()).toBe(0)
    expect(readlinkSync(legacy)).toBe("other-checkout")
    expect(run("--uninstall")).toBe(0)
    expect(readlinkSync(legacy)).toBe("other-checkout")
    expect(existsSync(target)).toBe(false)
    symlinkSync("other-checkout", target)
    expect(run()).not.toBe(0)
    expect(run("--uninstall")).not.toBe(0)
    expect(readlinkSync(target)).toBe("other-checkout")
    rmSync(target)
    mkdirSync(target)
    rmSync(legacy)
    symlinkSync(gui, legacy)
    expect(run()).not.toBe(0)
    expect(readlinkSync(legacy)).toBe(gui)
    expect(run("--uninstall")).toBe(0)
    expect(() => lstatSync(legacy)).toThrow()
    expect(run("--uninstall")).not.toBe(0)
    expect(lstatSync(target).isDirectory()).toBe(true)
    rmSync(target, { recursive: true })
    symlinkSync(gui, legacy)
    symlinkSync("smore-outreach", target)
    expect(run()).not.toBe(0)
    expect(run("--uninstall")).not.toBe(0)
    expect(readlinkSync(legacy)).toBe(gui)
    expect(existsSync(join(target, "plugin.toml"))).toBe(true)
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})
