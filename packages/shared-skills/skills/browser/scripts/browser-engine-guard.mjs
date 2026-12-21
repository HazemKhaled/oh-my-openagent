import { readFile } from "node:fs/promises"

export const BROWSER_ENGINE_ENV = "OMO_BROWSER_ENGINE"

const TOOLKIT_TOOL = "omo_desktop_toolkit"
const BUILTIN_UNAVAILABLE = {
  unavailable: "this app does not offer its built-in browser to this session",
  timeout: "the app did not answer the request for its built-in browser",
  invalid_grant: "the app answered the request for its built-in browser with something unusable",
}

const CHROMIUM_FAMILY = /(?:chrom(?:e|ium)|edge|brave|vivaldi|arc|opera)/i

function isInstalledChromium(browser) {
  return (
    browser?.installed === true &&
    CHROMIUM_FAMILY.test(`${browser.id ?? ""} ${browser.name ?? ""} ${browser.label ?? ""} ${browser.binary ?? ""}`)
  )
}

/**
 * Resolve the engine an unprompted browser turn should use.
 *
 * OmO Desktop sets OMO_BROWSER_ENGINE for every session, but a Chrome-free Mac
 * cannot use the app's WebKit tab for normal interactive web compatibility.
 * Prefer the OmO-managed Chromium launch in that one configuration.
 */
export function resolveDefaultBrowserEngine({ env = process.env, platform = process.platform, browsers = [] } = {}) {
  if (
    platform === "darwin" &&
    env[BROWSER_ENGINE_ENV] !== undefined &&
    env[BROWSER_ENGINE_ENV] !== "" &&
    (!Array.isArray(browsers) || !browsers.some(isInstalledChromium))
  )
    return "managed"
  return "builtin"
}

export class BuiltinBrowserUnavailableError extends Error {
  constructor(reason) {
    const unavailable = Object.hasOwn(BUILTIN_UNAVAILABLE, reason)
    super(
      unavailable
        ? `OmO's built-in browser is not available here: ${BUILTIN_UNAVAILABLE[reason]}. Every other browser works as usual: connectBrowserSkill() for the user's own browser, connectPipe() for a browser of your own.`
        : `OmO's built-in browser was refused: ${reason === "user_stopped" ? "the user stopped browser work" : `the app refused it (${reason})`}. Stop browser work and report the refusal; do not open another browser.`,
    )
    this.name = "BuiltinBrowserUnavailableError"
    this.code = "browser_builtin_unavailable"
    this.reason = reason
  }
}

function resolveManagedBrowserPath(raw, browsers, options = {}) {
  return (
    options.browserPath ??
    globalThis.managedChromiumPath ??
    raw.managedChromiumPath ??
    (typeof raw.findBrowserBinary === "function" ? raw.findBrowserBinary() : undefined) ??
    browsers.find(isInstalledChromium)?.binary
  )
}

function managedBrowserOptions(browserPath, options = {}) {
  const { forceBuiltin: _forceBuiltin, ...connectionOptions } = options
  return {
    ...connectionOptions,
    browserPath,
    browserArgs: ["--headless"],
    managedProfile: true,
    dialogPolicy: { accept: true },
  }
}

/**
 * Inside OmO Desktop (`OMO_BROWSER_ENGINE` set) the library is the terminal's own, unchanged, plus
 * `connectBuiltinBrowser()`: the app's built-in browser for this thread, the tab the user sees beside the chat.
 */
export function guardOmowright(raw, { env = process.env, host, platform = process.platform, managedLauncher } = {}) {
  const engine = env[BROWSER_ENGINE_ENV]
  if (engine === undefined || engine === "") return raw

  const acquireBuiltinBrowser = async () => {
    let details
    try {
      details = (await host?.callTool(TOOLKIT_TOOL, { op: "acquire", toolkit: "browser" }))?.details
    } catch {
      details = undefined
    }
    if (details?.ok !== true)
      throw new BuiltinBrowserUnavailableError(typeof details?.reason === "string" ? details.reason : "unavailable")
    // Without an endpoint CdpClient falls back to 127.0.0.1:9222 and would send the token to whatever listens there.
    const endpoint = details.grant?.endpoint
    if (typeof endpoint !== "string" || endpoint === "") throw new BuiltinBrowserUnavailableError("invalid_grant")
    let token
    try {
      token = (await readFile(details.grant.tokenFile, "utf8")).trim()
    } catch {
      throw new BuiltinBrowserUnavailableError("invalid_grant")
    }
    return { endpoint, authorization: `Bearer ${token}` }
  }

  // A CDP endpoint that shows only this thread's tabs. The token is read from the file the grant names, so it never
  // passes through a tool result.
  const connectBuiltinBrowser = async (options = {}) => {
    const { forceBuiltin: _forceBuiltin, ...connectionOptions } = options
    const detected = (typeof raw.detectBrowsers === "function" ? raw.detectBrowsers() : []) ?? []
    const browsers = Array.isArray(detected) ? detected : []
    if (_forceBuiltin !== true && resolveDefaultBrowserEngine({ env, platform, browsers }) === "managed") {
      const browserPath = resolveManagedBrowserPath(raw, browsers, options)
      if (typeof browserPath !== "string" || browserPath.length === 0) throw new Error("No managed Chromium executable was found")
      return await raw.connectPipe(managedBrowserOptions(browserPath, options))
    }
    let current = await acquireBuiltinBrowser()
    // Concurrent refreshes share one acquire, so a token is never paired with another grant's endpoint.
    let refreshing
    const authorizer = {
      async resolveAuthorization({ forceRefresh } = {}) {
        if (forceRefresh) {
          refreshing ??= acquireBuiltinBrowser()
            .then((next) => {
              current = next
              client.cdpUrl = next.endpoint
              return next
            })
            .finally(() => {
              refreshing = undefined
            })
          return (await refreshing).authorization
        }
        return current.authorization
      },
    }
    const client = new raw.CdpClient({ ...connectionOptions.client, cdpUrl: current.endpoint, authorizer })
    return await new raw.BrowserConnection(client, connectionOptions).initialize()
  }

  const runDefaultBrowserTask = async (run, options = {}) => {
    if (typeof run !== "function") throw new Error("A browser task callback is required")
    const detected = (typeof raw.detectBrowsers === "function" ? raw.detectBrowsers() : []) ?? []
    const browsers = Array.isArray(detected) ? detected : []
    const selected = resolveDefaultBrowserEngine({ env, platform, browsers })
    if (selected === "builtin") {
      const browser = await connectBuiltinBrowser(options)
      try {
        return await run(browser)
      } finally {
        await browser.close?.()
      }
    }

    const browserPath = resolveManagedBrowserPath(raw, browsers, options)
    if (typeof browserPath !== "string" || browserPath.length === 0) throw new Error("No managed Chromium executable was found")
    if (managedLauncher !== undefined) return await managedLauncher(browserPath, run)
    const browser = await raw.connectPipe(managedBrowserOptions(browserPath, options))
    try {
      return await run(browser)
    } finally {
      await browser.close?.()
    }
  }

  return { ...raw, connectBuiltinBrowser, runDefaultBrowserTask }
}
