import { Readable } from "node:stream";
import { isPluginHostError } from "./plugin-host.ts";
import { apiRequestRefusal } from "./desktop-access.ts";
import { isPluginCapability, type PluginCapability, type PluginFrontendContext, type PluginInfo, type PluginStreamChunk } from "../core/plugins.ts";

/** Thin HTTP adapter, separately injectable so its tests never boot plugins. */
export interface PluginTransportHost {
	list(): PluginInfo[];
	conflicts(): { id: string; error: string }[];
	refresh(): Promise<void>;
	setEnabled(id: string, enabled: boolean): Promise<void>;
	call(id: string, operation: string, input: unknown): Promise<unknown>;
	stream?(id: string, operation: string, input: unknown, signal?: AbortSignal): AsyncIterable<PluginStreamChunk>;
	updateCapabilities?(id: string, update: { grant?: PluginCapability[]; revoke?: PluginCapability[] }): Promise<void>;
	convertDocument(id: string, request: Request): ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>;
	asset(id: string, segments: string[]): { bytes: Uint8Array; contentType: string };
	/** Optional streaming form (the real host provides it): bytes are read
	 *  from disk per request instead of being buffered whole. */
	assetStream?(id: string, segments: string[]): { stream: Readable; contentType: string; size: number };
}
class InputError extends Error {}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
async function objectBody(request: Request): Promise<Record<string, unknown>> {
	let body: unknown;
	try { body = await request.json(); } catch { throw new InputError("Expected a JSON object"); }
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("Expected a JSON object");
	return body as Record<string, unknown>;
}
export function createPluginTransport(deps: { getHost(): Promise<PluginTransportHost>; directory: string }) {
	const guarded = async (handle: () => Promise<Response>) => {
		try { return await handle(); }
		catch (error) {
			const status = error instanceof InputError ? 400 : isPluginHostError(error) ? error.status : 500;
			return json({ error: error instanceof Error || isPluginHostError(error) ? error.message : "Plugin request failed" }, status);
		}
	};
	const catalog = (host: PluginTransportHost) => ({ plugins: host.list(), directory: deps.directory, conflicts: host.conflicts() });
	return {
		list: () => guarded(async () => json(catalog(await deps.getHost()))),
		refresh: (request: Request) => guarded(async () => {
			const body = await objectBody(request);
			if (body.action !== "refresh") throw new InputError("Expected action: refresh");
			const host = await deps.getHost();
			await host.refresh();
			return json(catalog(host));
		}),
		setEnabled: (id: string, request: Request) => guarded(async () => {
			const body = await objectBody(request);
			if (typeof body.enabled !== "boolean") throw new InputError("enabled must be a boolean");
			const host = await deps.getHost();
			await host.setEnabled(id, body.enabled);
			return json(catalog(host));
		}),
		call: (id: string, request: Request) => guarded(async () => {
			const body = await objectBody(request);
			if (typeof body.operation !== "string" || !body.operation.trim()) throw new InputError("operation must be a nonempty string");
			const host = await deps.getHost();
			return json({ result: (await host.call(id, body.operation, body.input)) ?? null });
		}),
		stream: (id: string, request: Request) => guarded(async () => {
			const body = await objectBody(request);
			if (typeof body.operation !== "string" || !body.operation.trim()) throw new InputError("operation must be a nonempty string");
			const host = await deps.getHost();
			if (!host.stream) return json({ error: "Plugin streaming is unavailable" }, 503);
			const iterable = host.stream(id, body.operation, body.input, request.signal);
			const iterator = iterable[Symbol.asyncIterator]();
			// Prime first step before returning 200 so validation/404/409 errors map to HTTP status codes.
			const first = await iterator.next();
			const encoder = new TextEncoder();
			const formatChunk = (chunk: PluginStreamChunk): Uint8Array => {
				const lines: string[] = [];
				if (chunk.id !== undefined) lines.push(`id: ${String(chunk.id).replace(/[\r\n]/g, "")}`);
				const eventName = (chunk.event ?? "chunk").replace(/[\r\n]/g, "");
				lines.push(`event: ${eventName}`);
				lines.push(`data: ${JSON.stringify(chunk.data ?? null)}`);
				return encoder.encode(`${lines.join("\n")}\n\n`);
			};
			const readable = new ReadableStream<Uint8Array>({
				async start(controller) {
					try {
						if (!first.done) controller.enqueue(formatChunk(first.value));
						while (!request.signal.aborted) {
							const step = await iterator.next();
							if (step.done) break;
							controller.enqueue(formatChunk(step.value));
						}
						if (!request.signal.aborted) {
							controller.enqueue(encoder.encode("event: done\ndata: null\n\n"));
						}
						controller.close();
					} catch (err) {
						if (!request.signal.aborted) {
							const msg = err instanceof Error ? err.message : "Stream error";
							controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: msg })}\n\n`));
						}
						controller.close();
					}
				},
				async cancel() {
					try { await iterator.return?.(); } catch { /* Ignore teardown error. */ }
				},
			});
			return new Response(readable, {
				status: 200,
				headers: {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-store, no-transform",
					Connection: "keep-alive",
				},
			});
		}),
		capabilities: (id: string, request: Request) => guarded(async () => {
			const body = await objectBody(request);
			const parseCaps = (field: unknown, name: string): PluginCapability[] | undefined => {
				if (field === undefined) return undefined;
				if (!Array.isArray(field) || !field.every(isPluginCapability)) throw new InputError(`${name} must be an array of valid capabilities`);
				return field;
			};
			const grant = parseCaps(body.grant, "grant");
			const revoke = parseCaps(body.revoke, "revoke");
			if (!grant?.length && !revoke?.length) throw new InputError("Expected grant or revoke capability list");
			const host = await deps.getHost();
			if (!host.updateCapabilities) return json({ error: "Plugin capability management is unavailable" }, 503);
			await host.updateCapabilities(id, { grant, revoke });
			return json(catalog(host));
		}),
		convertDocument: (id: string, request: Request) => guarded(async () => json(await (await deps.getHost()).convertDocument(id, request))),
		asset: (id: string, segments: string[]) => guarded(async () => {
			const host = await deps.getHost();
			const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
			// Stream from disk when the host can (large plugin assets are never
			// materialized whole); test doubles fall back to buffered bytes.
			if (host.assetStream) {
				const { stream, contentType, size } = host.assetStream(id, segments);
				return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { headers: { ...headers, "Content-Type": contentType, "Content-Length": String(size) } });
			}
			const { bytes, contentType } = host.asset(id, segments);
			return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": contentType } });
		}),
	};
}

/** This one streamed route must avoid Proxy's silently truncated body clone.
 * Preserve the identical mode-aware API policy before ANY params/body/host
 * work, including unsupported methods and framework-style OPTIONS responses. */
export function createPluginDocumentRoute(transport: Pick<ReturnType<typeof createPluginTransport>, "convertDocument">) {
	const refusal = (request: Request) => {
		const error = apiRequestRefusal(request);
		return error ? json({ error }, 403) : undefined;
	};
	const unsupported = (request: Request) => refusal(request) ?? new Response(null, { status: 405 });
	return {
		async POST(request: Request, context: { params: Promise<{ id: string }> }) {
			const denied = refusal(request);
			if (denied) return denied;
			return transport.convertDocument((await context.params).id, request);
		},
		OPTIONS: (request: Request) => refusal(request) ?? new Response(null, { status: 204, headers: { Allow: "OPTIONS, POST" } }),
		GET: unsupported, HEAD: unsupported, PUT: unsupported, PATCH: unsupported, DELETE: unsupported,
	};
}
