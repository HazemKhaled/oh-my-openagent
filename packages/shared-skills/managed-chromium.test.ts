import { expect, test } from "bun:test"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { withManagedChromium } from "./skills/browser/scripts/managed-chromium.mjs"

for (const platform of ["darwin", "linux", "win32"]) {
  test(`managed Chromium on ${platform} uses a private throwaway profile`, async () => {
    let profile = ""
    let closed = false
    const connect = async ({ storageRoot, browserArgs }: { storageRoot: string; browserArgs: string[] }) => {
      profile = storageRoot
      expect(browserArgs.filter(arg => arg.startsWith("--user-data-dir"))).toEqual([`--user-data-dir=${profile}`])
      expect(browserArgs.includes("--use-mock-keychain")).toBe(platform === "darwin")
      if (process.platform !== "win32") expect(statSync(profile).mode & 0o777).toBe(0o700)
      expect(JSON.parse(readFileSync(join(profile, "Default", "Preferences"), "utf8"))).toMatchObject({
        credentials_enable_service: false,
        profile: { password_manager_enabled: false },
        autofill: { profile_enabled: false, credit_card_enabled: false },
      })
      return { close: async () => { closed = existsSync(profile) } }
    }
    await expect(withManagedChromium(connect, platform, "chromium", async () => {
      throw new Error("navigation failed")
    })).rejects.toThrow("navigation failed")
    expect(closed).toBe(true)
    expect(existsSync(profile)).toBe(false)
  })
}

test("a failed pipe startup leaves no managed profile", async () => {
  let profile = ""
  const connect = async ({ storageRoot }: { storageRoot: string }) => {
    profile = storageRoot
    throw new Error("startup failed")
  }
  await expect(withManagedChromium(connect, "darwin", "chromium", async () => {})).rejects.toThrow("startup failed")
  expect(profile).not.toBe("")
  expect(existsSync(profile)).toBe(false)
})
