import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_CSP, DEMO_SANDBOX_URL } from "../../core/demo-sandbox.ts";
import { assertPdfSize, standardFontsDir } from "./pdf-ops";
import { FIGURE_MAX_CHARS } from "../../core/question-core.ts";
import { MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS } from "../../core/images.ts";
import { svgImageSource } from "../../core/svg-source.ts";
import { sanitizeSvg } from "./svg-sanitize.ts";

/**
 * Verification engines for sub-agents: demos AND generated SVGs use the
 * app's own Electron browser-service via puppeteer-core (sandboxed page),
 * with sandboxed system Chrome as fallback. PDFs use pdfjs + Skia (no
 * browser). No extra Chromium is shipped or downloaded.
 *
 * GENERATED CONTENT IS SANDBOXED (security hardening, ported from the
 * jacobderechin fork, 2026-11-08): pages load at the opaque
 * DEMO_SANDBOX_URL (never file://) through request interception, served
 * with the no-network DEMO_CSP; every other request is aborted and reported
 * as a failed request. The helper process itself runs on a throwaway
 * profile with permissions, popups and navigation denied (electron/main.cjs),
 * and shuts down after HELPER_IDLE_MS so its local debugging port is open
 * only while jobs run. The Chrome fallback keeps Chrome's OS sandbox ON —
 * no --no-sandbox, ever.
 *
 * Chrome fallback resolution: CHROME_PATH first, then common macOS,
 * Windows and Linux install paths. `available()` is a cheap executable
 * check; the helper must still prove it can launch/connect at job time.
 *
 * Test seam: `headlessOverride.current` replaces the whole API (tests inject
 * a fake; nothing here touches a real browser). Builders call `getHeadless()`.
 */

export interface DemoRunResult {
	/** console.error / console messages of type "error". */
	consoleErrors: string[];
	/** Uncaught exceptions (window.onerror / unhandled rejections). */
	pageErrors: string[];
	/** Network requests that failed (CDN scripts that didn't load, …). */
	failedRequests: string[];
	/** Value of the optional probe expression, when requested and successful. */
	probeResult?: unknown;
	/** True when nothing above recorded anything. */
	ok: boolean;
}

export interface RunDemoOptions {
	/** How long to let the page settle (animations, async CDN loads) — default 2s. */
	settleMs?: number;
	/** Optional JS expression evaluated in the page after settling; its value
	 * is returned to the builder so it can assert on internal state. */
	probe?: string;
}

export interface RenderSvgOptions {
	/** Viewport size — defaults to the SVG's width/height attrs, else 900×700. */
	width?: number;
	height?: number;
}

export interface RenderPdfOptions {
	/** Render DPI — 72 is 100% zoom; the skill's guidance is 100/150/200. */
	dpi?: number;
	/** Normalized 0..1 crop rectangle, top-left origin, applied AFTER the
	 *  page's rotation. Only the crop is rasterized (no full-page canvas). */
	crop?: PdfCrop;
	/** Reject out-of-range pages and out-of-range dpi instead of skipping /
	 *  clamping (pdf_view). Legacy callers keep the lenient semantics. */
	strict?: boolean;
	signal?: AbortSignal;
}

export interface PdfCrop {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** PDF render bounds (render-time, before any canvas is allocated). */
export const MAX_PDF_BYTES = 100 * 1024 * 1024;
export const MAX_PDF_RENDER_PAGES = 6;
export const MAX_PDF_DOC_PAGES = 5000;
export const MIN_PDF_DPI = 72;
export const MAX_PDF_DPI = 300;

/** Read a file with a hard byte ceiling without trusting a prior stat. */
export async function readBoundedFile(
	file: string,
	maxBytes: number,
	tooLarge: () => Error,
	signal?: AbortSignal,
): Promise<Buffer> {
	const { open } = await import("node:fs/promises");
	const handle = await open(file, "r");
	try {
		const chunks: Buffer[] = [];
		let total = 0;
		const CHUNK = 1024 * 1024;
		for (;;) {
			if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
			const want = Math.min(CHUNK, maxBytes + 1 - total);
			const buf = Buffer.allocUnsafe(want);
			const { bytesRead } = await handle.read(buf, 0, want, total);
			if (bytesRead === 0) break;
			total += bytesRead;
			if (total > maxBytes) throw tooLarge();
			chunks.push(bytesRead === want ? buf : buf.subarray(0, bytesRead));
		}
		return Buffer.concat(chunks, total);
	} finally {
		await handle.close();
	}
}

export interface RenderedPdfPage {
	page: number;
	png: Buffer;
}

export interface HeadlessApi {
	/** True when a browser helper or Chrome is resolvable (cheap, no launch). */
	available(): boolean;
	/** Why not — for error messages. */
	unavailableReason(): string | null;
	/** Execute HTML in a browser, capture errors, optionally probe. */
	runDemo(html: string, opts?: RunDemoOptions): Promise<DemoRunResult>;
	/** Rasterize an SVG to a PNG buffer (for verify-by-looking). */
	renderSvg(svg: string, opts?: RenderSvgOptions): Promise<Buffer>;
	/** Render PDF pages to PNGs natively (pdfjs + Skia) for the pdf-reader. */
	renderPdfPages(pdfPath: string, pages: number[], opts?: RenderPdfOptions): Promise<RenderedPdfPage[]>;
}

/** Test seam — undefined in production. */
export const headlessOverride: { current?: HeadlessApi } = {};

export function getHeadless(): HeadlessApi {
	return headlessOverride.current ?? realHeadless;
}

// ─── Chrome resolution ───────────────────────────────────────────────────────

const CHROME_CANDIDATES = [
	...(process.platform === "win32" ? [
		path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
		path.join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
		...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")] : []),
	] : []),
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
	"/usr/bin/google-chrome",
	"/usr/bin/google-chrome-stable",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
];

export function resolveChromeExecutablePath(): string | null {
	const candidates = [process.env.CHROME_PATH, ...CHROME_CANDIDATES].filter(
		(p): p is string => typeof p === "string" && p.length > 0,
	);
	for (const candidate of candidates) {
		try {
			if (fs.existsSync(candidate)) return candidate;
		} catch {
			/* not readable — try the next */
		}
	}
	return null;
}

const NO_CHROME_MESSAGE =
	"No render engine available: the app's own browser helper failed to start and no system Chrome/Chromium was found. " +
	"Install Google Chrome or set CHROME_PATH to a Chrome executable. " +
	"(Verification is mandatory — demos are never delivered untested.)";

// ─── The app's own Chromium as a browser service (Wave E stage 3) ────────────
// Demos execute JS and need a browser. PRIMARY: this very app's binary
// spawned with --browser-service (main.cjs boots a hidden window with a CDP
// port and prints "BROWSER_SERVICE_CDP <port>"). FALLBACK: system Chrome.
// A Node IPC channel owns its lifetime: parent death/disconnect quits the
// helper on every OS (Windows Electron stdin is synthetic EOF). No orphans.
// PDFs and SVGs never come here (native now).

/** Handshake line parser (pure; exported for tests). */
export function parseBrowserServiceLine(line: string): number | null {
	const m = line.match(/^BROWSER_SERVICE_CDP (\d+)$/);
	if (!m) return null;
	const port = Number(m[1]);
	return port >= 1 && port <= 65535 ? port : null;
}

/** Spawn env sanitizer (pure; exported for tests): the helper must run as a
 *  FULL Electron app — ELECTRON_RUN_AS_NODE must not leak — and must not
 *  inherit the dev-shell userData redirect. */
export function browserServiceSpawnEnv(
	env: Record<string, string | undefined>,
): Record<string, string | undefined> {
	const out: Record<string, string | undefined> = { ...env };
	delete out.ELECTRON_RUN_AS_NODE;
	delete out.LH_DEV_URL;
	// The artifact renderer is not an authorized app API client.
	delete out.LH_DESKTOP_API_SECRET;
	delete out.LH_DESKTOP_SERVER;
	return out;
}

/** The helper binary: inside the packaged app the server runs under
 *  ELECTRON_RUN_AS_NODE so process.execPath IS the app binary; in dev
 *  (plain node) the electron package resolves to the dev binary path. */
export function browserServiceBinary(): string | null {
	if (process.versions.electron) return process.execPath;
	try {
		const req = createRequire(import.meta.url);
		const p = req("electron") as unknown as string;
		return typeof p === "string" && p.length > 0 ? p : null;
	} catch {
		return null;
	}
}

const BROWSER_SERVICE_TIMEOUT_MS = 15_000;
/** The CDP WebSocket upgrade has no internal timeout; bound it explicitly. */
const BROWSER_SERVICE_CONNECT_TIMEOUT_MS = 10_000;
/** Bound probe evaluation and SVG screenshots so a hung page cannot wedge helperPageChain. */
const DEMO_PROBE_TIMEOUT_MS = 10_000;
const SVG_SCREENSHOT_TIMEOUT_MS = 15_000;
const MAX_SVG_VIEWPORT_SIDE = 2400;
/** Grace between SIGTERM and SIGKILL for a helper that ignores shutdown. */
const HELPER_KILL_GRACE_MS = 2_000;
/** Helper idle shutdown: no job for this long → kill it (the next job
 *  respawns it), so the CDP port is not left listening between jobs. */
export const HELPER_IDLE_MS = 2 * 60_000;
let browserServiceProc: import("node:child_process").ChildProcess | null = null;
let helperIdleTimer: ReturnType<typeof setTimeout> | null = null;
let helperActiveJobs = 0;

function helperJobStarted(): void {
	helperActiveJobs++;
	if (helperIdleTimer) clearTimeout(helperIdleTimer);
	helperIdleTimer = null;
}

/** Stop a helper: clear ownership, SIGTERM, then SIGKILL if it ignores it. */
function killHelper(proc: import("node:child_process").ChildProcess): void {
	if (browserServiceProc === proc) browserServiceProc = null;
	delete (proc as { __cdpPort?: number }).__cdpPort;
	if (proc.exitCode !== null || proc.signalCode != null) return;
	proc.kill("SIGTERM");
	const timer = setTimeout(() => {
		if (proc.exitCode === null && proc.signalCode == null) proc.kill("SIGKILL");
	}, HELPER_KILL_GRACE_MS);
	timer.unref?.();
}

function helperJobFinished(): void {
	helperActiveJobs = Math.max(0, helperActiveJobs - 1);
	if (helperActiveJobs > 0) return;
	helperIdleTimer = setTimeout(() => {
		helperIdleTimer = null;
		if (helperActiveJobs > 0) return;
		if (browserServiceProc) killHelper(browserServiceProc);
	}, HELPER_IDLE_MS);
	helperIdleTimer.unref?.();
}

type ConnectedBrowserService = {
	browser: import("puppeteer-core").Browser;
	proc: import("node:child_process").ChildProcess;
};

async function connectBrowserService(): Promise<ConnectedBrowserService | null> {
	const puppeteer = (await import("puppeteer-core")).default;
	const { spawn } = await import("node:child_process");
	let port: number | null = null;
	let proc = browserServiceProc;

	if (proc && proc.exitCode === null) {
		// Helper alive from a previous run — reuse its endpoint.
		port = (proc as { __cdpPort?: number }).__cdpPort ?? null;
	}
	if (port === null) {
		const binary = browserServiceBinary();
		if (!binary) return null;
		// Packaged: execPath runs the bundled app (flag reaches main.cjs).
		// Dev: the bare electron binary needs the repo root as the app arg —
		// flagless it would open Electron's default app instead of our shell.
		const appArgs = process.versions.electron ? ["--browser-service"] : [
			// src/agent/subagents → repo root
			path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", ".."),
			"--browser-service",
		];
		proc = spawn(binary, appArgs, {
			// Cast: the sanitizer is pure over a loose record; NODE_ENV is
			// always present in a real process.env.
			env: browserServiceSpawnEnv(process.env) as NodeJS.ProcessEnv,
			stdio: ["ignore", "pipe", "pipe", "ipc"] as const,
		});
		browserServiceProc = proc;
		const startingProc = proc;
		port = await new Promise<number | null>((resolve) => {
			let buf = "";
			const cleanupListeners = () => {
				clearTimeout(timer);
				startingProc.stdout?.off("data", onData);
				startingProc.off("exit", onExit);
			};
			const onExit = () => {
				cleanupListeners();
				resolve(null);
			};
			const timer = setTimeout(() => {
				cleanupListeners();
				startingProc.kill();
				resolve(null);
			}, BROWSER_SERVICE_TIMEOUT_MS);
			const onData = (chunk: Buffer) => {
				buf += chunk.toString("utf8");
				const line = buf.split("\n").find((l) => parseBrowserServiceLine(l) !== null);
				if (line !== undefined) {
					cleanupListeners();
					resolve(parseBrowserServiceLine(line));
				}
			};
			startingProc.stdout!.on("data", onData);
			startingProc.once("exit", onExit);
		});
		if (port === null) {
			if (browserServiceProc === proc) browserServiceProc = null;
			return null;
		}
		(proc as { __cdpPort?: number }).__cdpPort = port;
	}

	if (!proc) return null;
	let info: { webSocketDebuggerUrl?: string };
	try {
		const version = await fetch(`http://127.0.0.1:${port}/json/version`);
		info = (await version.json()) as { webSocketDebuggerUrl?: string };
	} catch {
		killHelper(proc);
		return null;
	}
	if (!info.webSocketDebuggerUrl) {
		killHelper(proc);
		return null;
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	let timedOut = false;
	try {
		// connect ≠ launch: browser.close() below merely disconnects — the
		// helper stays resident for the next job (IPC-owned lifetime).
		const browser = await Promise.race([
			puppeteer.connect({
				browserWSEndpoint: info.webSocketDebuggerUrl,
				defaultViewport: null,
			}),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					timedOut = true;
					reject(new Error("Browser helper WebSocket connect timed out"));
				}, BROWSER_SERVICE_CONNECT_TIMEOUT_MS);
				timer.unref?.();
			}),
		]);
		return { browser, proc };
	} catch {
		if (timedOut) killHelper(proc);
		return null;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/** Acquire with a hard bound: /json/version or the CDP connect can accept a
 *  socket and never answer. A wedged acquisition must not hold
 *  helperPageChain (and every later job) forever, so discard the unresponsive
 *  helper and let the next queued job start clean. */
async function acquireBrowserService(): Promise<ConnectedBrowserService | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let timedOut = false;
	const connecting = connectBrowserService();
	const timeout = new Promise<null>((resolve) => {
		timer = setTimeout(() => {
			timedOut = true;
			resolve(null);
		}, BROWSER_SERVICE_TIMEOUT_MS);
	});
	try {
		const helper = await Promise.race([connecting, timeout]);
		if (!helper && timedOut) {
			if (browserServiceProc) killHelper(browserServiceProc);
			void connecting.then((late) => late?.browser.disconnect().catch(() => {})).catch(() => {});
		}
		return helper;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/** Serialize acquisition, page use and invalidation together: the helper owns
 *  ONE page target. Queued jobs must acquire after the previous job retires or
 *  discards its helper, never capture a Browser while a handshake is pending. */
let helperPageChain: Promise<unknown> = Promise.resolve();

async function withBrowserPage<T>(fn: (page: import("puppeteer-core").Page) => Promise<T>): Promise<T> {
	// Helper first (owner ruling 2026-10-10: the app's own Chromium primary,
	// system Chrome fallback) — deterministic across users, zero install.
	helperJobStarted();
	try {
		const run = async (): Promise<{ value: T } | null> => {
			const helper = await acquireBrowserService();
			if (!helper) return null;
			const pages = await helper.browser.pages();
			const page = pages.find((p) => p.target().type() === "page");
			if (!page) throw new Error("browser service: no page target");
			let helperKilled = false;
			try {
				return { value: await fn(page) };
			} catch (error) {
				if (error instanceof IsolatedPageCleanupError) {
					// A failed retirement or timed-out page call must never leave a
					// live/wedged untrusted document on the shared target.
					killHelper(helper.proc);
					helperKilled = true;
				}
				throw error;
			} finally {
				// Drop page state between jobs. Interception is already off after a
				// successful retirement; if the helper was killed above, skip the
				// redundant navigation.
				if (!helperKilled) await page.goto("about:blank", { timeout: 5_000 }).catch(() => {});
				await helper.browser.disconnect().catch(() => {});
			}
		};
		// Acquire inside the queue: a second cold-start job must not spawn or
		// capture a helper while the active job is still handshaking/retiring.
		const next = helperPageChain.then(run, run);
		helperPageChain = next.catch(() => {});
		const result = await next;
		if (result) return result.value;

		// Chrome fallback: per-job launch on puppeteer's throwaway profile, close
		// on the way out. Chrome's OS sandbox stays ON (security hardening,
		// 2026-11-08): where it cannot start sandboxed, the job fails honestly
		// rather than running generated code unsandboxed.
		const puppeteer = (await import("puppeteer-core")).default;
		const executablePath = resolveChromeExecutablePath();
		const browser = await puppeteer.launch({
			headless: true,
			// Explicit path when we found one; otherwise let puppeteer resolve the
			// system Chrome install itself via the "chrome" channel.
			...(executablePath ? { executablePath } : { channel: "chrome" as const }),
			args: ["--disable-gpu", "--disable-dev-shm-usage"],
		}).catch((err: unknown) => {
			throw new Error(
				`System Chrome could not start with its sandbox enabled (${err instanceof Error ? err.message : String(err)}). ` +
					"Generated code is never run unsandboxed.",
			);
		});
		try {
			const page = await browser.newPage();
			return await fn(page);
		} finally {
			await browser.close().catch(() => {});
		}
	} finally {
		helperJobFinished();
	}
}

// ─── Demo execution ──────────────────────────────────────────────────────────

/** Classify a request made by a generated document: the sandbox document
 *  itself, an inline resource (data:/blob:), or a network/file request that
 *  must be blocked. Pure — exported for tests. */
export function sandboxRequestKind(url: string): "document" | "inline" | "block" {
	if (url === DEMO_SANDBOX_URL) return "document";
	if (url.startsWith("data:") || url.startsWith("blob:")) return "inline";
	return "block";
}

/** A failed retirement must discard the helper: the page may still hold the
 *  untrusted document with request interception enabled. */
class IsolatedPageCleanupError extends Error {}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new IsolatedPageCleanupError(`${label} timed out after ${ms} ms`)), ms);
				timer.unref?.();
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/**
 * Load a generated document in the sandbox: intercept every request, serve
 * `html` at DEMO_SANDBOX_URL with the no-network CSP, let data:/blob: pass,
 * abort everything else (the page's requestfailed listeners record it).
 * Popups are closed on sight (the helper also denies them natively).
 *
 * Returns a cleanup that retires the document WHILE interception is still
 * enabled; interception comes off only after about:blank loads. A failed
 * retirement throws IsolatedPageCleanupError and keeps the request guard
 * installed until the caller discards the owning helper.
 */
export async function loadSandboxed(
	page: import("puppeteer-core").Page,
	html: string,
	opts: { timeout?: number; contentType?: string } = {},
): Promise<() => Promise<void>> {
	await page.setRequestInterception(true);
	const onRequest = (req: import("puppeteer-core").HTTPRequest) => {
		if (req.isInterceptResolutionHandled()) return;
		const url = req.url();
		const kind = sandboxRequestKind(url);
		if (kind === "document" && req.isNavigationRequest() && req.frame() === page.mainFrame()) {
			void req.respond({
				status: 200,
				contentType: opts.contentType ?? "text/html; charset=utf-8",
				headers: { "content-security-policy": DEMO_CSP },
				body: html,
			});
		} else if (kind === "inline") {
			void req.continue();
		} else {
			void req.abort("blockedbyclient");
		}
	};
	const onPopup = (popup: import("puppeteer-core").Page | null) => void popup?.close().catch(() => {});
	let retirement: Promise<void> | undefined;
	const cleanup = () => retirement ??= (async () => {
		try {
			await page.goto("about:blank", { timeout: 5_000 });
			await page.setRequestInterception(false);
			page.off("request", onRequest);
			page.off("popup", onPopup);
		} catch (error) {
			throw new IsolatedPageCleanupError("Could not retire the untrusted browser document", { cause: error });
		}
	})();
	page.on("request", onRequest);
	page.on("popup", onPopup);
	try {
		await page.goto(DEMO_SANDBOX_URL, { waitUntil: "load", timeout: opts.timeout ?? 30_000 });
	} catch (error) {
		await cleanup();
		throw error;
	}
	return cleanup;
}

async function runDemo(html: string, opts: RunDemoOptions = {}): Promise<DemoRunResult> {
	const settleMs = opts.settleMs ?? 2000;

	const consoleErrors: string[] = [];
	const pageErrors: string[] = [];
	const failedRequests: string[] = [];
	let probeResult: unknown;
	let probed = false;

	await withBrowserPage(async (page) => {
		page.on("console", (msg) => {
			if (msg.type() === "error") consoleErrors.push(msg.text());
		});
		page.on("pageerror", (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));
		page.on("requestfailed", (req) => failedRequests.push(`${req.url()} (${req.failure()?.errorText ?? "failed"})`));

		try {
			const cleanup = await loadSandboxed(page, html);
			try {
				await new Promise((resolve) => setTimeout(resolve, settleMs));
				if (opts.probe) {
					try {
						probeResult = await withTimeout(page.evaluate(opts.probe), DEMO_PROBE_TIMEOUT_MS, "demo probe");
					} catch (err) {
						if (err instanceof IsolatedPageCleanupError) throw err;
						pageErrors.push(`probe failed: ${err instanceof Error ? err.message : String(err)}`);
					}
					probed = true;
				}
			} finally {
				await cleanup();
			}
		} catch (err) {
			if (err instanceof IsolatedPageCleanupError) throw err;
			pageErrors.push(err instanceof Error ? err.message : String(err));
		}
	});

	return {
		consoleErrors,
		pageErrors,
		failedRequests,
		...(probed ? { probeResult } : {}),
		ok: consoleErrors.length === 0 && pageErrors.length === 0 && failedRequests.length === 0,
	};
}

// ─── SVG rasterization ───────────────────────────────────────────────────────

function svgViewport(svg: string, opts: RenderSvgOptions): { width: number; height: number } {
	const clampSide = (value: number, fallback: number): number =>
		Math.min(MAX_SVG_VIEWPORT_SIDE, Math.max(1, Math.ceil(Number.isFinite(value) && value > 0 ? value : fallback)));
	if (opts.width && opts.height) {
		return { width: clampSide(opts.width, 900), height: clampSide(opts.height, 700) };
	}
	const rootOpen = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
	const readAttr = (name: string): number => {
		const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(rootOpen);
		const raw = (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
		const px = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(raw);
		return px ? Number.parseFloat(px[1]!) : Number.NaN;
	};
	let width = readAttr("width");
	let height = readAttr("height");
	if (!(Number.isFinite(width) && width > 0) || !(Number.isFinite(height) && height > 0)) {
		const vb = /\sviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(rootOpen);
		const parts = (vb?.[1] ?? vb?.[2] ?? "").trim().split(/[\s,]+/).map(Number);
		if (parts.length === 4 && parts.every(Number.isFinite) && parts[2]! > 0 && parts[3]! > 0) {
			if (!(Number.isFinite(width) && width > 0)) width = parts[2]!;
			if (!(Number.isFinite(height) && height > 0)) height = parts[3]!;
		}
	}
	return {
		width: clampSide(width, 900),
		height: clampSide(height, 700),
	};
}

/** Canonicalize a raw Chrome screenshot for the model's eyes (2026-09-19 fix).
 *
 *  WHY: Chrome writes PNGs with a SPLIT IDAT stream (4KB chunks) — and
 *  Alibaba's vision decoder (behind OpenRouter's qwen3.8-flash, the
 *  visual-maker's look-model) rejected those outright during the
 *  2026-09-18/19 window: "The image format is illegal and cannot be opened",
 *  deterministically, at every size (50–800px) — while every single-IDAT
 *  form passed (a handcrafted 1×1, and sharp re-encodes). On a later re-test
 *  raw Chrome PNGs passed too (the upstream decoder was fixed or is flaky
 *  per backend), but the canonical form stays: PNG spec says the IDAT chunks
 *  are an arbitrary SPLIT of one zlib stream, so merging them is the more
 *  standard shape, byte-identical stream, zero re-encoding.
 *
 *  Pure Node on purpose (no sharp): historically the process already carried
 *  a native image lib via @huggingface/transformers' nested sharp + libvips,
 *  and importing the root sharp (Next's optional dependency) put a SECOND
 *  libvips into the process — macOS's ObjC runtime warns (duplicate
 *  GNotificationCenterDelegate, "mysterious crashes"). The transformers
 *  embedder died with wave 6 (2026-09-23) but the rule lives on: one native
 *  image lib per process; app code carries none. */
export function providerSafePng(png: Buffer): Buffer {
	const SIG_LEN = 8;
	if (png.length < SIG_LEN + 12 || png.subarray(0, SIG_LEN).toString("hex") !== "89504e470d0a1a0a") return png;
	// Walk the chunks once, merging the IDAT split into its canonical
	// single-chunk form (first IDAT's position, concatenated payload).
	const parts: Array<{ type: string; data: Buffer }> = [];
	let off = SIG_LEN;
	while (off + 12 <= png.length) {
		const len = png.readUInt32BE(off);
		if (off + 12 + len > png.length) break; // truncated tail — leave as-is
		parts.push({ type: png.subarray(off + 4, off + 8).toString("ascii"), data: png.subarray(off + 8, off + 8 + len) });
		off += 12 + len;
	}
	const idats = parts.filter((p) => p.type === "IDAT");
	if (idats.length < 2) return png; // already canonical
	const merged = Buffer.concat(idats.map((p) => p.data));
	let emittedIdat = false;
	const out: Buffer[] = [png.subarray(0, SIG_LEN)];
	for (const p of parts) {
		if (p.type !== "IDAT") out.push(chunk(p.type, p.data));
		else if (!emittedIdat) {
			out.push(chunk("IDAT", merged));
			emittedIdat = true;
		}
	}
	return Buffer.concat(out);
}

/** One PNG chunk (length + type + data + CRC32) — the spec's exact layout. */
function chunk(type: string, data: Buffer): Buffer {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, "ascii");
	data.copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}

/** CRC-32 (PNG's polynomial, table-less) for chunk checksums. */
function crc32(buf: Buffer): number {
	let c = ~0;
	for (const byte of buf) {
		c ^= byte;
		for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
	}
	return ~c >>> 0;
}

/** The question-figure boundary check: an absent figure passes, an
 *  oversized or unparseable one becomes problems the model retries on.
 *  Parse only — no fonts, no raster. */
export async function figureProblems(figure?: string): Promise<string[]> {
	if (figure === undefined) return [];
	if (figure.length > FIGURE_MAX_CHARS) {
		return [`figure is ${figure.length} characters; the cap is ${FIGURE_MAX_CHARS} — simplify it.`];
	}
	try {
		const { Resvg } = await import("@resvg/resvg-js");
		// Sanitize BEFORE the native parser sees it: resvg resolves local
		// image paths itself, so a generated file/URL reference must never
		// reach it (security review, 2026-11-08).
		const sealed = sanitizeSvg(figure);
		// The bytes the learner's browser gets (SvgImage's display repairs).
		new Resvg(svgImageSource(sealed), { font: { loadSystemFonts: false } });
		return [];
	} catch (err) {
		return [`figure is not valid SVG: ${err instanceof Error ? err.message : String(err)}`];
	}
}

async function renderSvg(svg: string, opts: RenderSvgOptions = {}): Promise<Buffer> {
	// SANDBOXED BROWSER ONLY (security review, ported from the fork,
	// 2026-11-08): the native rasterizer (resvg) resolved local image paths
	// itself — a generated <image href="/abs/path"> (under ANY namespace
	// prefix) pulled files outside the learner's grants into the PNG the
	// vision model sees, with no hook to stop it. Generated SVGs now render
	// only in the same sandboxed page as demos (DEMO_SANDBOX_URL: no
	// file://, no network), after the namespace-aware sanitizer
	// (svg-sanitize.ts) as a second layer. No browser = an honest error,
	// never an unsandboxed fallback. Served AS an SVG document (not embedded
	// in HTML): the browser parses exactly the XML the sanitizer checked.
	const sealed = sanitizeSvg(svg);

	return withBrowserPage(async (browserPage) => {
		const { width, height } = svgViewport(svg, opts);
		await browserPage.setViewport({ width, height });
		const cleanup = await loadSandboxed(browserPage, sealed, { contentType: "image/svg+xml; charset=utf-8" });
		try {
			// Viewport shot (sized to the figure above): fullPage measurement
			// never settles on a bare SVG document.
			const shot = (await withTimeout(browserPage.screenshot({ type: "png" }), SVG_SCREENSHOT_TIMEOUT_MS, "SVG screenshot")) as Buffer;
			// Chrome's raw split-IDAT PNG is canonicalized before it reaches a
			// provider (see providerSafePng) — the visual-maker feeds this exact
			// buffer back to the vision model as its only way to "look".
			return providerSafePng(Buffer.from(shot));
		} finally {
			await cleanup();
		}
	});
}

// ─── PDF page rasterization (pdfjs paints, Skia hosts) ─────────────────

/** Decimal megapixels: at four bytes per pixel this is about 61 MiB per
 *  page canvas, before pdfjs/Skia's other working memory. */
export const MAX_PDF_CANVAS_PIXELS = 16_000_000;
export const MAX_PDF_CANVAS_SIDE = 8192;

/** Plan the allocation from the scale-1 viewport (including PDF rotation).
 *  Keep ordinary DPI/ceil arithmetic unchanged; oversized pages lose scale,
 *  never gain it. Exported as a pure seam so extreme geometry needs no canvas. */
export function pdfCanvasGeometry(baseWidth: number, baseHeight: number, dpi: number): {
	scale: number;
	width: number;
	height: number;
} {
	if (![baseWidth, baseHeight].every((n) => Number.isFinite(n) && n > 0)) {
		throw new Error("PDF page dimensions must be finite and positive");
	}
	if (!Number.isFinite(dpi) || dpi <= 0 || dpi / 72 === 0) {
		throw new Error("PDF render DPI must be finite and positive");
	}
	// Limit sides first, so the area calculation cannot overflow even when
	// the unscaled page dimensions or requested DPI are enormous.
	let scale = Math.min(dpi / 72, MAX_PDF_CANVAS_SIDE / baseWidth, MAX_PDF_CANVAS_SIDE / baseHeight);
	const area = (baseWidth * scale) * (baseHeight * scale);
	if (area > MAX_PDF_CANVAS_PIXELS) scale *= Math.sqrt(MAX_PDF_CANVAS_PIXELS / area);
	const dimensions = (s: number) => ({
		width: Math.max(1, Math.ceil(baseWidth * s)),
		height: Math.max(1, Math.ceil(baseHeight * s)),
	});
	const fits = ({ width, height }: { width: number; height: number }) =>
		width <= MAX_PDF_CANVAS_SIDE && height <= MAX_PDF_CANVAS_SIDE && width * height <= MAX_PDF_CANVAS_PIXELS;
	// Ceil can put an otherwise bounded floating-point viewport over budget.
	// Find a safe scale rather than clipping the viewport or allocating first.
	if (!fits(dimensions(scale))) {
		let low = 0;
		let high = scale;
		for (let i = 0; i < 64; i++) {
			const mid = low + (high - low) / 2;
			if (fits(dimensions(mid))) low = mid;
			else high = mid;
		}
		scale = low;
	}
	if (scale <= 0 || baseWidth * scale === 0 || baseHeight * scale === 0) {
		throw new Error("PDF page dimensions cannot be rendered at a positive scale");
	}
	return { scale, ...dimensions(scale) };
}

/** Render PDF pages to PNGs — the sources-v0 pdf-reader's eyes.
 *
 *  History: pdfjs ALWAYS painted the pages (scale = dpi/72, the skill's
 *  zoom arithmetic) — first inside a headless Chrome tab (canvas shim,
 *  toDataURL, 2026-09-19), now into @napi-rs/canvas in this process (Wave
 *  E, 2026-10-10). The paint engine never changed; only the canvas host:
 *  Skia in-process via pdfjs-dist v6's own Node integration. No browser,
 *  no temp files, no base64 hop. */
async function renderPdfPages(
	pdfPath: string,
	pages: number[],
	opts: RenderPdfOptions = {},
): Promise<RenderedPdfPage[]> {
	const signal = opts.signal;
	const aborted = () => {
		if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
	};
	aborted();
	const strict = opts.strict === true;
	let dpi = opts.dpi ?? 150;
	if (!Number.isFinite(dpi) || dpi <= 0 || dpi / 72 === 0) {
		throw new Error("PDF render DPI must be finite and positive");
	}
	if (strict && (dpi < MIN_PDF_DPI || dpi > MAX_PDF_DPI)) {
		throw new Error(`dpi must be between ${MIN_PDF_DPI} and ${MAX_PDF_DPI}`);
	}
	const crop = opts.crop;
	if (crop) {
		const { x, y, width, height } = crop;
		const eps = 1e-9;
		if (![x, y, width, height].every((v) => typeof v === "number" && Number.isFinite(v))) throw new Error("crop values must be finite numbers");
		if (width <= 0 || height <= 0) throw new Error("crop width and height must be greater than 0");
		if (x < 0 || y < 0 || x + width > 1 + eps || y + height > 1 + eps) throw new Error("crop must lie inside the page (normalized 0..1)");
	}
	const wanted = [...new Set(pages)];
	if (wanted.length > MAX_PDF_RENDER_PAGES) throw new Error(`at most ${MAX_PDF_RENDER_PAGES} pages can be rendered per call`);
	const absolute = path.resolve(pdfPath);
	const stat = fs.statSync(absolute);
	if (stat.size > MAX_PDF_BYTES) throw new Error(`PDF is too large (${MAX_PDF_BYTES / (1024 * 1024)} MiB max)`);
	// NATIVE CANVAS (Wave E, owner 2026-10-10): pdfjs paints into
	// @napi-rs/canvas in this process — no browser involved. pdfjs-dist v6's
	// own Node integration IS @napi-rs/canvas (its optionalDependency: the
	// NodeCanvasFactory requires it), so the paint engine is the exact code
	// that used to run in the Chrome shim tab; only the canvas host changed
	// (Skia in-process instead of a DOM canvas). Text-side pdf tools never
	// needed a browser; now renders don't either.
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const { createCanvas } = await import("@napi-rs/canvas");
	await assertPdfSize(path.resolve(pdfPath));
	const data = new Uint8Array(
		await readBoundedFile(absolute, MAX_PDF_BYTES, () => new Error(`PDF is too large (${MAX_PDF_BYTES / (1024 * 1024)} MiB max)`), signal),
	);
	aborted();
	// Standard-font data as a directory path (live-smoke finding 2026-09-19:
	// without it pdfjs renders non-embedded standard fonts via fallback);
	// verbosity 0 = errors only (JBIG2 noise on scanned PDFs).
	const loadingTask = pdfjs.getDocument({ data, standardFontDataUrl: standardFontsDir(), verbosity: 0 });
	const onAbort = () => void loadingTask.destroy().catch(() => {});
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		const doc = await loadingTask.promise;
		aborted();
		if (doc.numPages > MAX_PDF_DOC_PAGES) throw new Error(`PDF has too many pages (${MAX_PDF_DOC_PAGES} max)`);
		const out: RenderedPdfPage[] = [];
		for (const pageNo of wanted) {
			aborted();
			if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > doc.numPages) {
				if (strict) throw new Error(`page ${pageNo} is out of range (document has ${doc.numPages} pages)`);
				continue;
			}
			const pg = await doc.getPage(pageNo);
			const base = pg.getViewport({ scale: 1 });
			let scale: number;
			let width: number;
			let height: number;
			const c = crop ?? { x: 0, y: 0, width: 1, height: 1 };
			if (crop || strict) {
				// pdf_view bounds: the crop's on-page size, then the output cap.
				const cropW = base.width * c.width;
				const cropH = base.height * c.height;
				scale = Math.min(
					dpi / 72,
					MAX_IMAGE_DIMENSION / Math.max(cropW, cropH),
					Math.sqrt(MAX_IMAGE_PIXELS / (cropW * cropH)),
				);
				const vp = pg.getViewport({ scale });
				width = Math.max(1, Math.min(MAX_IMAGE_DIMENSION, Math.ceil(vp.width * c.width - 1e-6)));
				height = Math.max(1, Math.min(MAX_IMAGE_DIMENSION, Math.ceil(vp.height * c.height - 1e-6)));
			} else {
				const geometry = pdfCanvasGeometry(base.width, base.height, dpi);
				scale = geometry.scale;
				width = geometry.width;
				height = geometry.height;
			}
			const vp = pg.getViewport({ scale });
			const canvas = createCanvas(width, height);
			const ctx = canvas.getContext("2d");
			// pdfjs's render types speak the DOM context; @napi-rs/canvas's
			// context is the same 2D API implemented over Skia. The transform
			// shifts a crop's top-left to the canvas origin.
			await pg.render({
				canvasContext: ctx as unknown as CanvasRenderingContext2D,
				canvas: canvas as unknown as HTMLCanvasElement,
				viewport: vp,
				...(crop ? { transform: [1, 0, 0, 1, -vp.width * c.x, -vp.height * c.y] as [number, number, number, number, number, number] } : {}),
			}).promise;
			aborted();
			out.push({
				page: pageNo,
				// Skia-encoded PNG → providerSafePng for the same single-IDAT
				// canonical form every other vision-model image gets.
				png: providerSafePng(canvas.toBuffer("image/png")),
			});
		}
		return out;
	} finally {
		signal?.removeEventListener("abort", onAbort);
		await loadingTask.destroy().catch(() => {});
	}
}

// ─── the real API ────────────────────────────────────────────────────────────

export const realHeadless: HeadlessApi = {
	available() {
		// The helper binary exists by construction in the packaged app; in dev
		// it resolves via the electron package. System Chrome widens coverage.
		return browserServiceBinary() !== null || resolveChromeExecutablePath() !== null;
	},
	unavailableReason() {
		return browserServiceBinary() === null && resolveChromeExecutablePath() === null ? NO_CHROME_MESSAGE : null;
	},
	runDemo,
	renderSvg,
	renderPdfPages,
};
