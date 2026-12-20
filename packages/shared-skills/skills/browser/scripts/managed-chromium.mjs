// The staged pipe transport owns the profile even if startup fails before a browser is returned.
export async function withManagedChromium(connectPipe, browserPath, run) {
  if (typeof browserPath !== "string" || !browserPath) throw new Error("A managed Chromium executable is required")
  if (!connectPipe.supportsManagedProfile) throw new Error("Update the staged omowright runtime for managed Chromium")
  const browser = await connectPipe({
    browserPath,
    browserArgs: ["--headless"],
    managedProfile: true,
    dialogPolicy: { accept: true },
  })
  try {
    return await run(browser)
  } finally {
    await browser.close()
  }
}
