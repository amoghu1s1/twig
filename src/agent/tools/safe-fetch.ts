import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";

/**
 * Fetch for model-chosen URLs (research web_fetch / web_fetch_pdf): only
 * public internet addresses. A fetched page can steer the researcher, so
 * without this it could read loopback services, the LAN, or cloud metadata
 * (169.254.169.254) and hand the response back to the model.
 *
 * The check runs on the address each connection actually reaches, after DNS
 * and before any request bytes are sent, so redirects, IP-literal URLs and
 * DNS rebinding all go through it.
 */

const NON_PUBLIC_V4 = new BlockList();
const NON_PUBLIC_V6 = new BlockList();
for (const [network, prefix] of [
	["0.0.0.0", 8], // "this network"
	["10.0.0.0", 8], // private
	["100.64.0.0", 10], // carrier-grade NAT
	["127.0.0.0", 8], // loopback
	["169.254.0.0", 16], // link-local, cloud metadata
	["172.16.0.0", 12], // private
	["192.0.0.0", 24], // IETF protocol assignments
	["192.0.2.0", 24], // documentation
	["192.88.99.0", 24], // 6to4 relay anycast
	["192.168.0.0", 16], // private
	["198.18.0.0", 15], // benchmarking
	["198.51.100.0", 24], // documentation
	["203.0.113.0", 24], // documentation
	["224.0.0.0", 4], // multicast
	["240.0.0.0", 4], // reserved, broadcast
] as const) NON_PUBLIC_V4.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
	["::", 128], // unspecified
	["::1", 128], // loopback
	["::ffff:0:0", 96], // IPv4-mapped (covers hex, expanded, and dotted-quad forms)
	["64:ff9b::", 96], // NAT64
	["64:ff9b:1::", 48], // local-use NAT64
	["100::", 64], // discard-only
	["2001:db8::", 32], // documentation
	["2002::", 16], // 6to4
	["fc00::", 7], // unique local
	["fe80::", 10], // link-local
	["ff00::", 8], // multicast
] as const) NON_PUBLIC_V6.addSubnet(network, prefix, "ipv6");

/** Extract embedded IPv4 address from any valid IPv4-mapped IPv6 spelling
 *  (::ffff:a.b.c.d, ::ffff:7f00:1, 0:0:0:0:0:ffff:a9fe:a9fe, etc.). */
function extractMappedIpv4(address: string): string | null {
	const dotted = address.match(/^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i)?.[1];
	if (dotted && isIP(dotted) === 4) return dotted;
	const parts = address.split("::");
	if (parts.length > 2) return null;
	const left = parts[0] ? parts[0].split(":") : [];
	const right = parts[1] ? parts[1].split(":") : [];
	const missing = parts.length === 2 ? 8 - (left.length + right.length) : 0;
	if (missing < 0) return null;
	const groups = parts.length === 2 ? [...left, ...Array<string>(missing).fill("0"), ...right] : left;
	if (groups.length !== 8) return null;
	const values = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
	if (values.some(Number.isNaN)) return null;
	if (values[0] === 0 && values[1] === 0 && values[2] === 0 && values[3] === 0 && values[4] === 0 && values[5] === 0xffff) {
		return `${values[6]! >> 8}.${values[6]! & 0xff}.${values[7]! >> 8}.${values[7]! & 0xff}`;
	}
	return null;
}

/** True when an IP address is on the public internet. All IPv4-mapped IPv6
 *  representations (dotted-quad, hex, and expanded) are judged as the IPv4
 *  address they carry. */
export function isPublicAddress(address: string): boolean {
	const unbracketed = address.replace(/^\[|\]$/g, "");
	const family = isIP(unbracketed);
	if (family === 4) return !NON_PUBLIC_V4.check(unbracketed, "ipv4");
	if (family === 6) {
		const mapped = extractMappedIpv4(unbracketed);
		if (mapped) return !NON_PUBLIC_V4.check(mapped, "ipv4");
		return !NON_PUBLIC_V6.check(unbracketed, "ipv6");
	}
	return false;
}

export class BlockedAddressError extends Error {}

type SafeLookup = (
	hostname: string,
	options: { all?: boolean; family?: number } | undefined,
	callback: (err: Error | null, address?: string | LookupAddress[], family?: number) => void,
) => void;

/** An undici Agent whose connections may only reach addresses `allowed`
 *  accepts, checked pre-connect inside the lookup hook (exported with the
 *  check injectable, for tests). */
export function createAddressCheckedAgent(
	allowed: (address: string) => boolean = isPublicAddress,
	connectorOptions: Parameters<typeof buildConnector>[0] = {},
): Agent {
	const baseLookup = ((connectorOptions as { lookup?: SafeLookup }).lookup ?? dnsLookup) as SafeLookup;
	const guardedLookup: SafeLookup = (hostname, options, callback) => {
		baseLookup(hostname, { family: options?.family ?? 0, all: true }, (err, addresses) => {
			if (err) return callback(err);
			const list: LookupAddress[] = Array.isArray(addresses)
				? addresses
				: typeof addresses === "string"
					? [{ address: addresses, family: isIP(addresses) || 4 }]
					: [];
			if (list.length === 0 || list.some((entry) => !allowed(entry.address))) {
				callback(new BlockedAddressError(`refusing to connect to a private or local address (${hostname})`));
				return;
			}
			if (options?.all) callback(null, list);
			else callback(null, list[0]!.address, list[0]!.family);
		});
	};
	const connect = buildConnector({
		autoSelectFamily: false,
		...connectorOptions,
		lookup: guardedLookup as never,
	});
	return new Agent({
		connect: (options, callback) => {
			const host = options.hostname.replace(/^\[|\]$/g, "");
			if (isIP(host) && !allowed(host)) {
				callback(new BlockedAddressError(`refusing to connect to a private or local address (${options.hostname})`), null);
				return;
			}
			connect(options, (error, socket) => {
				if (error || !socket) {
					callback(error ?? new Error("connection failed"), null);
					return;
				}
				const peer = socket.remoteAddress ?? "";
				if (!peer || !allowed(peer)) {
					socket.destroy();
					callback(new BlockedAddressError(`refusing to connect to a private or local address (${options.hostname})`), null);
					return;
				}
				callback(null, socket);
			});
		},
	});
}

const publicOnly = createAddressCheckedAgent();

/** Test seam — undefined in production. Tests that drive the research tools
 *  offline set a canned responder here (stubbing globalThis.fetch no longer
 *  reaches these tools, which use undici's own fetch). */
export const safeFetchOverride: { current?: (url: string, init: RequestInit) => Promise<Response> } = {};

/** fetch() limited to public addresses. A refusal surfaces as its own
 *  message instead of undici's generic "fetch failed". */
export async function safeFetch(url: string, init: RequestInit = {}, dispatcher: Agent = publicOnly): Promise<Response> {
	if (safeFetchOverride.current) return safeFetchOverride.current(url, init);
	try {
		return (await undiciFetch(url, { ...(init as object), dispatcher })) as unknown as Response;
	} catch (err) {
		const cause = (err as { cause?: unknown }).cause;
		if (cause instanceof BlockedAddressError) throw new Error(cause.message);
		throw err;
	}
}
