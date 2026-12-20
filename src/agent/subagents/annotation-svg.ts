import { DOMParser } from "@xmldom/xmldom";
import { embedLearnerImage, LEARNER_IMAGE_HREF } from "../../core/learner-image-svg.ts";

type XmlNode = {
	nodeType: number;
	nodeName: string;
	localName?: string | null;
	prefix?: string | null;
	tagName?: string;
	parentNode: XmlNode | null;
	childNodes: ArrayLike<XmlNode>;
	attributes?: ArrayLike<{ name: string; value: string }>;
	getAttribute?(name: string): string | null;
	hasAttribute?(name: string): boolean;
};

const FRAGMENT_URL_RE = /^\s*['"]?#[A-Za-z_][\w:.-]*['"]?\s*$/;

function walkNodes(root: { childNodes?: ArrayLike<XmlNode> | null }, visit: (node: XmlNode) => string | null): string | null {
	if (!root.childNodes) return null;
	for (const node of Array.from(root.childNodes)) {
		const err = visit(node);
		if (err) return err;
		const nested = walkNodes(node, visit);
		if (nested) return nested;
	}
	return null;
}

/** Structural annotation protocol, not a claim to prove visibility or mark accuracy.
 * Rendering goes through the sandboxed, sanitized browser page (headless.ts).
 */
export function annotationPlacementProblem(svg: string, width: number, height: number): string | null {
	if (/<!DOCTYPE|<!ENTITY/i.test(svg)) return "annotation SVGs cannot declare entities or a document type";
	let doc: { documentElement: XmlNode | null; childNodes: ArrayLike<XmlNode> };
	try {
		doc = new DOMParser({
			errorHandler: (_level: string, message: string) => {
				throw new Error(message);
			},
		}).parseFromString(svg.trim().replace(/&nbsp;/g, "&#160;"), "image/svg+xml") as unknown as typeof doc;
	} catch (err) {
		return `expected a valid SVG document (${err instanceof Error ? err.message : String(err)})`;
	}
	const elements: XmlNode[] = [];
	const nodeProblem = walkNodes(doc, (node) => {
		if (node.nodeType === 7) return "annotation SVGs cannot contain processing instructions";
		if (node.nodeType === 10) return "annotation SVGs cannot declare entities or a document type";
		if (node.nodeType === 1) elements.push(node);
		return null;
	});
	if (nodeProblem) return nodeProblem;
	const root = doc.documentElement;
	if (!root || (root.localName ?? root.nodeName) !== "svg") return "expected a complete SVG document";
	const images = elements.filter((element) => (element.localName ?? element.nodeName) === "image");
	if (images.length !== 1) return `the SVG must place the learner's image exactly once with <image href="${LEARNER_IMAGE_HREF}" …/> (found ${images.length})`;
	const image = images[0]!;
	const hrefs = Array.from(image.attributes ?? []).filter((attr) => attr.name === "href" || attr.name === "xlink:href");
	if (hrefs.length !== 1 || hrefs[0]!.value !== LEARNER_IMAGE_HREF) return `the image must use exactly one href="${LEARNER_IMAGE_HREF}"`;
	if (embedLearnerImage(svg, { mimeType: "image/png", data: "", width, height }) === svg) return "use the literal learner-image placeholder in the image href";
	if (Number(image.getAttribute?.("width")) !== width || Number(image.getAttribute?.("height")) !== height) return `place the image at its natural ${width}×${height} pixel size`;
	for (const element of elements) {
		const rawName = element.tagName ?? element.nodeName;
		if (rawName.includes(":")) return "annotation SVG elements cannot use namespace prefixes";
		const local = (element.localName ?? rawName).toLowerCase();
		if (["script", "foreignobject", "style", "animate", "animatemotion", "animatetransform", "set", "discard"].includes(local)) return "annotation SVGs must use static SVG marks and inline styling";
		for (const attr of Array.from(element.attributes ?? [])) {
			if (attr.name === "xmlns" && attr.value !== "http://www.w3.org/2000/svg") return "annotation SVGs must use the SVG namespace";
			if (attr.name.startsWith("xmlns:") && (attr.name !== "xmlns:xlink" || attr.value !== "http://www.w3.org/1999/xlink")) return "annotation SVGs cannot declare namespace aliases";
			if (attr.name.includes(":") && !["xmlns:xlink", "xlink:href", "xml:lang", "xml:space"].includes(attr.name)) return "annotation SVGs cannot use qualified attribute aliases";
			if (attr.name === "xlink:href") {
				let owner: XmlNode | null = element;
				while (owner && owner.nodeType === 1 && !owner.hasAttribute?.("xmlns:xlink")) owner = owner.parentNode;
				if (!owner || owner.nodeType !== 1 || owner.getAttribute?.("xmlns:xlink") !== "http://www.w3.org/1999/xlink") return "xlink:href requires the standard XLink namespace declaration";
			}
			if (/^on/i.test(attr.name)) return "annotation SVGs cannot contain event handlers";
			if (attr.name === "xml:base" || /\\|@import/i.test(attr.value)) return "annotation SVGs cannot change resource bases or use escaped resource syntax";
			if ((attr.name === "href" || attr.name === "xlink:href") && element !== image && !/^#[A-Za-z_][\w:.-]*$/.test(attr.value)) return "annotation SVGs cannot reference other files or URLs";
			if (/url\s*\(/i.test(attr.value)) {
				const urls = Array.from(attr.value.matchAll(/url\s*\(([^)]*)\)/gi));
				if (urls.length === 0 || urls.some((m) => !FRAGMENT_URL_RE.test(m[1] ?? ""))) {
					return "annotation SVG resources must be local fragment references";
				}
			}
		}
	}
	return null;
}
