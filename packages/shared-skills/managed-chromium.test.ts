import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { withManagedChromium } from "./skills/browser/scripts/managed-chromium.mjs"

// Run the installed transport, not a connectPipe stub. Only the final OS spawn is intercepted.
// Use a separate Node process so neither platform nor builtin changes reach another test.
const probe = `
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
delete process.env.CLOAK_PROFILE_DIR
const platform = process.argv[1]
Object.defineProperty(process, 'platform', { value: platform })
const stopped = new Error('stopped at spawn')
const launches = []
childProcess.spawn = (binary, args) => {
  assert.equal(binary, 'chromium')
  const dirs = args.filter(arg => arg.startsWith('--user-data-dir='))
  const profile = dirs[0]?.slice('--user-data-dir='.length)
  launches.push({ args, dirs, profile, mode: profile && (statSync(profile).mode & 0o777),
    prefs: profile && JSON.parse(readFileSync(join(profile, 'Default', 'Preferences'), 'utf8')) })
  throw stopped
}
syncBuiltinESMExports()
const lib = await import('omowright')
const options = { browserPath: 'chromium', browserArgs: ['--headless'] }
await assert.rejects(lib.connectPipe(options), error => error === stopped)
if (platform === 'darwin') {
  await assert.rejects(new lib.PipeCdpClient(options).ensureConnected(), error => error === stopped)
  await assert.rejects(lib.launchAppBrowser(options), error => error === stopped)
  await assert.rejects(lib.hostAppBrowser(options), error => error === stopped)
  await assert.rejects(lib.connectCloakProfile(options), error => error === stopped)
  for (const override of [{browserArgs:['--user-data-dir=/existing']}, {browserArgs:['--user-data-dir','/existing']},
    {browserArgs:['--profile-directory=Default']}, {profileDir:'/existing'}, {userDataDir:'/existing'}, {profileName:'default'}]) {
    const input = {...options, ...override}
    for (const call of [lib.connectPipe, lib.launchAppBrowser, lib.hostAppBrowser, lib.connectCloakProfile, opts => lib.connectNamed('demo', opts)]) {
      await assert.rejects(call(input), /owns its disposable profile/)
    }
  }
}
await assert.rejects(lib.connectPipe({...options, managedProfile:true}), error => error === stopped)
console.log(JSON.stringify(launches))
`

for (const platform of ["darwin", "linux", "win32"]) {
  test(`connectPipe and managed launches on ${platform} enforce the keychain and profile policy`, () => {
    const output = execFileSync("node", ["--input-type=module", "-e", probe, platform], {
      encoding: "utf8",
      cwd: import.meta.dir,
    })
    const launches = JSON.parse(output)
    expect(launches).toHaveLength(platform === "darwin" ? 6 : 2)
    for (const [index, launch] of launches.entries()) {
      expect(launch.args.filter((arg: string) => arg === "--use-mock-keychain")).toHaveLength(
        platform === "darwin" ? 1 : 0,
      )
      if (index === 0 && platform !== "darwin") {
        expect(launch.dirs).toHaveLength(0)
        continue
      }
      expect(launch.dirs).toHaveLength(1)
      if (process.platform !== "win32") expect(launch.mode).toBe(0o700)
      expect(launch.prefs).toMatchObject({
        credentials_enable_service: false,
        profile: { password_manager_enabled: false },
        autofill: { profile_enabled: false, credit_card_enabled: false },
      })
      expect(existsSync(launch.profile)).toBe(false)
    }
  })
}

test("unattended dialogs are accepted and callback failure closes the managed pipe", async () => {
  let closed = false
  const connect = Object.assign(
    async (options: unknown) => {
      expect(options).toMatchObject({ managedProfile: true, dialogPolicy: { accept: true } })
      return {
        close: async () => {
          closed = true
        },
      }
    },
    { supportsManagedProfile: true },
  )
  await expect(
    withManagedChromium(connect, "chromium", async () => {
      throw new Error("navigation failed")
    }),
  ).rejects.toThrow("navigation failed")
  expect(closed).toBe(true)
})
