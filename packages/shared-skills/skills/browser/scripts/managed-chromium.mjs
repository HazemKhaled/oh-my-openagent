import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Only this launcher owns the whole profile lifetime. Never accept an existing directory or extra switches.
export async function withManagedChromium(connectPipe, platform, browserPath, run) {
  if (typeof browserPath !== "string" || !browserPath) throw new Error("A managed Chromium executable is required")
  const profile = await mkdtemp(join(tmpdir(), "omowright-"))
  try {
    if (platform !== "win32") await chmod(profile, 0o700)
    const dir = join(profile, "Default")
    await mkdir(dir, { mode: 0o700 })
    const preferences = {
      credentials_enable_service: false,
      profile: { password_manager_enabled: false },
      autofill: { profile_enabled: false, credit_card_enabled: false },
    }
    await writeFile(join(dir, "Preferences"), JSON.stringify(preferences), { mode: 0o600, flag: "wx" })
    const browserArgs = ["--headless", "--no-first-run", `--user-data-dir=${profile}`]
    if (platform === "darwin") browserArgs.push("--use-mock-keychain")
    const browser = await connectPipe({ browserPath, browserArgs, storageRoot: profile })
    try {
      return await run(browser)
    } finally {
      await browser.close()
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}
