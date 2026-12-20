import type { TSchema } from "typebox";
import { validatePluginSchema } from "../../core/plugin-validation.ts";
import type {
	PluginRpcCallContext,
	PluginRpcDefinition,
	PluginStreamChunk,
	PluginStreamRpcDefinition,
} from "../../core/plugin-v2.ts";

const OPERATION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const MAX_SCHEMA_DEPTH = 32;

export interface RegisteredRpcEntry {
	name: string;
	inputSchema?: TSchema;
	validator?: ReturnType<typeof validatePluginSchema>;
	handler(input: unknown, ctx: PluginRpcCallContext): unknown | Promise<unknown>;
}

export interface RegisteredStreamRpcEntry {
	name: string;
	inputSchema?: TSchema;
	validator?: ReturnType<typeof validatePluginSchema>;
	stream(input: unknown, ctx: PluginRpcCallContext): AsyncIterable<PluginStreamChunk>;
}

function deepEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((item, i) => deepEqual(item, b[i]));
	}
	if (typeof a === "object") {
		const aObj = a as Record<string, unknown>;
		const bObj = b as Record<string, unknown>;
		const aKeys = Object.keys(aObj);
		const bKeys = Object.keys(bObj);
		if (aKeys.length !== bKeys.length) return false;
		return aKeys.every((key) => Object.hasOwn(bObj, key) && deepEqual(aObj[key], bObj[key]));
	}
	return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function matchesPrimitiveType(value: unknown, expected: string): boolean {
	switch (expected) {
		case "null":
			return value === null;
		case "boolean":
			return typeof value === "boolean";
		case "string":
			return typeof value === "string";
		case "number":
			return typeof value === "number" && Number.isFinite(value);
		case "integer":
			return typeof value === "number" && Number.isInteger(value);
		case "array":
			return Array.isArray(value);
		case "object":
			return isPlainObject(value);
		default:
			return true;
	}
}

function validateNode(
	operation: string,
	schema: Record<string, unknown>,
	value: unknown,
	path: string,
	depth: number,
): string | null {
	if (depth > MAX_SCHEMA_DEPTH) {
		return `Invalid input for operation "${operation}" at ${path}: schema nesting depth exceeded`;
	}

	// Combinators: allOf / anyOf / oneOf
	if (Array.isArray(schema.allOf)) {
		for (const sub of schema.allOf) {
			if (!isPlainObject(sub)) continue;
			const err = validateNode(operation, sub, value, path, depth + 1);
			if (err) return err;
		}
	}
	if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
		const subErrors: string[] = [];
		let matched = false;
		for (const sub of schema.anyOf) {
			if (!isPlainObject(sub)) continue;
			const err = validateNode(operation, sub, value, path, depth + 1);
			if (!err) {
				matched = true;
				break;
			}
			subErrors.push(err);
		}
		if (!matched) {
			return `Invalid input for operation "${operation}" at ${path}: value did not match any allowed schema variant`;
		}
	}
	if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
		let matches = 0;
		for (const sub of schema.oneOf) {
			if (!isPlainObject(sub)) continue;
			if (!validateNode(operation, sub, value, path, depth + 1)) matches++;
		}
		if (matches !== 1) {
			return `Invalid input for operation "${operation}" at ${path}: value must match exactly one schema variant (matched ${matches})`;
		}
	}

	// Exact literal / enum checks
	if (Object.hasOwn(schema, "const") && !deepEqual(value, schema.const)) {
		return `Invalid input for operation "${operation}" at ${path}: expected constant value ${JSON.stringify(schema.const)}`;
	}
	if (Array.isArray(schema.enum) && !schema.enum.some((allowed) => deepEqual(value, allowed))) {
		return `Invalid input for operation "${operation}" at ${path}: value must be one of ${JSON.stringify(schema.enum)}`;
	}

	// Type checks (single string or union array of type strings)
	if (typeof schema.type === "string") {
		if (!matchesPrimitiveType(value, schema.type)) {
			return `Invalid input for operation "${operation}" at ${path}: expected ${schema.type}`;
		}
	} else if (Array.isArray(schema.type)) {
		const allowedTypes = schema.type.filter((t): t is string => typeof t === "string");
		if (allowedTypes.length > 0 && !allowedTypes.some((t) => matchesPrimitiveType(value, t))) {
			return `Invalid input for operation "${operation}" at ${path}: expected one of [${allowedTypes.join(", ")}]`;
		}
	}

	// String constraints
	if (typeof value === "string") {
		if (typeof schema.minLength === "number" && value.length < schema.minLength) {
			return `Invalid input for operation "${operation}" at ${path}: string length must be >= ${schema.minLength}`;
		}
		if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
			return `Invalid input for operation "${operation}" at ${path}: string length must be <= ${schema.maxLength}`;
		}
		if (typeof schema.pattern === "string") {
			const re = new RegExp(schema.pattern);
			if (!re.test(value)) {
				return `Invalid input for operation "${operation}" at ${path}: string does not match pattern ${schema.pattern}`;
			}
		}
	}

	// Numeric constraints
	if (typeof value === "number" && Number.isFinite(value)) {
		if (typeof schema.minimum === "number" && value < schema.minimum) {
			return `Invalid input for operation "${operation}" at ${path}: value must be >= ${schema.minimum}`;
		}
		if (typeof schema.maximum === "number" && value > schema.maximum) {
			return `Invalid input for operation "${operation}" at ${path}: value must be <= ${schema.maximum}`;
		}
		if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
			return `Invalid input for operation "${operation}" at ${path}: value must be > ${schema.exclusiveMinimum}`;
		}
		if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
			return `Invalid input for operation "${operation}" at ${path}: value must be < ${schema.exclusiveMaximum}`;
		}
		if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
			const ratio = value / schema.multipleOf;
			if (Math.abs(ratio - Math.round(ratio)) > 1e-9) {
				return `Invalid input for operation "${operation}" at ${path}: value must be a multiple of ${schema.multipleOf}`;
			}
		}
	}

	// Array constraints
	if (Array.isArray(value)) {
		if (typeof schema.minItems === "number" && value.length < schema.minItems) {
			return `Invalid input for operation "${operation}" at ${path}: array must have at least ${schema.minItems} item(s)`;
		}
		if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
			return `Invalid input for operation "${operation}" at ${path}: array must have at most ${schema.maxItems} item(s)`;
		}
		if (schema.uniqueItems === true) {
			for (let i = 0; i < value.length; i++) {
				for (let j = i + 1; j < value.length; j++) {
					if (deepEqual(value[i], value[j])) {
						return `Invalid input for operation "${operation}" at ${path}[${j}]: duplicate array item`;
					}
				}
			}
		}
		const prefixItems = Array.isArray(schema.prefixItems) ? schema.prefixItems : Array.isArray(schema.items) ? schema.items : null;
		if (prefixItems) {
			for (let i = 0; i < Math.min(value.length, prefixItems.length); i++) {
				const itemSchema = prefixItems[i];
				if (!isPlainObject(itemSchema)) continue;
				const err = validateNode(operation, itemSchema, value[i], `${path}[${i}]`, depth + 1);
				if (err) return err;
			}
		} else if (isPlainObject(schema.items)) {
			for (let i = 0; i < value.length; i++) {
				const err = validateNode(operation, schema.items, value[i], `${path}[${i}]`, depth + 1);
				if (err) return err;
			}
		}
	}

	// Object constraints
	if (isPlainObject(value)) {
		const keys = Object.keys(value);
		if (typeof schema.minProperties === "number" && keys.length < schema.minProperties) {
			return `Invalid input for operation "${operation}" at ${path}: object must have at least ${schema.minProperties} property(ies)`;
		}
		if (typeof schema.maxProperties === "number" && keys.length > schema.maxProperties) {
			return `Invalid input for operation "${operation}" at ${path}: object must have at most ${schema.maxProperties} property(ies)`;
		}
		if (Array.isArray(schema.required)) {
			for (const req of schema.required) {
				if (typeof req === "string" && value[req] === undefined) {
					return `Invalid input for operation "${operation}" at ${path}.${req}: missing required field "${req}"`;
				}
			}
		}
		const props = isPlainObject(schema.properties) ? (schema.properties as Record<string, unknown>) : undefined;
		if (props) {
			for (const [key, propSchema] of Object.entries(props)) {
				const propVal = value[key];
				if (propVal === undefined) continue;
				if (!isPlainObject(propSchema)) continue;
				const err = validateNode(operation, propSchema, propVal, `${path}.${key}`, depth + 1);
				if (err) return err;
			}
		}
		if (schema.additionalProperties === false) {
			for (const key of keys) {
				if (!props || !Object.hasOwn(props, key)) {
					return `Invalid input for operation "${operation}" at ${path}.${key}: additional property "${key}" is not allowed`;
				}
			}
		} else if (isPlainObject(schema.additionalProperties)) {
			for (const key of keys) {
				if (props && Object.hasOwn(props, key)) continue;
				const err = validateNode(operation, schema.additionalProperties, value[key], `${path}.${key}`, depth + 1);
				if (err) return err;
			}
		}
	}

	return null;
}

function checkOwnRequired(
	operation: string,
	schema: unknown,
	value: unknown,
	path: string,
	depth: number,
): void {
	if (depth > MAX_SCHEMA_DEPTH || !isPlainObject(schema) || value === null || typeof value !== "object") return;
	if (!Array.isArray(value)) {
		const obj = value as Record<string, unknown>;
		if (Array.isArray(schema.required)) {
			for (const req of schema.required) {
				if (typeof req === "string" && !Object.hasOwn(obj, req)) {
					throw new Error(`Invalid input for operation "${operation}" at ${path}.${req}: missing required field "${req}"`);
				}
			}
		}
		if (isPlainObject(schema.properties)) {
			for (const [key, propSchema] of Object.entries(schema.properties)) {
				if (Object.hasOwn(obj, key)) {
					checkOwnRequired(operation, propSchema, obj[key], `${path}.${key}`, depth + 1);
				}
			}
		}
	} else if (isPlainObject(schema.items)) {
		for (let i = 0; i < value.length; i++) {
			checkOwnRequired(operation, schema.items, value[i], `${path}[${i}]`, depth + 1);
		}
	}
}

/** Validates JSON-compatible input against a compiled TypeBox validator
 *  (preferred) or compiles on demand. Handles boolean schemas, enforces own-
 *  property `required` checks, and throws a descriptive error with JSON path. */
export function validateRpcInput(
	operation: string,
	schema: TSchema | undefined,
	input: unknown,
	compiledValidator?: ReturnType<typeof validatePluginSchema>,
): void {
	if (schema === undefined) return;
	if (typeof (schema as unknown) === "boolean") {
		if ((schema as unknown) === false) {
			throw new Error(`Invalid input for operation "${operation}" at $: schema rejects all values`);
		}
		return;
	}
	checkOwnRequired(operation, schema, input, "$", 0);
	const validator = compiledValidator ?? validatePluginSchema(schema);
	if (validator.Check(input)) return;
	const first = Array.from(validator.Errors(input))[0];
	const pointerPath = first?.instancePath
		? `$${first.instancePath.replace(/\/(\d+)(?=\/|$)/g, "[$1]").replace(/\//g, ".")}`
		: "$";
	const params = (first?.params ?? {}) as Record<string, unknown>;
	const message =
		first?.keyword === "required"
			? `missing required field "${String((params.requiredProperties as string[] | undefined)?.[0] ?? "")}"`
			: first?.keyword === "type"
				? `expected ${String(params.type ?? "valid type")}`
				: first?.keyword === "minLength"
					? `string length must be >= ${String(params.minLength ?? "")}`
					: first?.keyword === "maxLength"
						? `string length must be <= ${String(params.maxLength ?? "")}`
						: first?.keyword === "additionalProperties"
							? `additional property "${String((params.additionalProperties as string[] | undefined)?.[0] ?? "")}" is not allowed`
							: first?.message === "schema is false" && first?.instancePath
								? `additional property "${first.instancePath.split("/").pop() ?? ""}" is not allowed`
								: first?.message ?? "value did not match schema";
	throw new Error(`Invalid input for operation "${operation}" at ${pointerPath}: ${message}`);
}

/** Per-activation typed contribution registry for v2 RPC and streaming RPC.
 *  Supports transactional clear() on deactivation or activation rollback. */
export function createContributionRegistry() {
	const rpcHandlers = new Map<string, RegisteredRpcEntry>();
	const streamHandlers = new Map<string, RegisteredStreamRpcEntry>();

	return {
		registerRpc<I extends TSchema, O>(definition: PluginRpcDefinition<I, O>): () => void {
			if (!definition || !OPERATION_ID.test(definition.name) || typeof definition.handler !== "function") {
				throw new Error("Invalid plugin RPC definition");
			}
			const validator = definition.inputSchema !== undefined
				? validatePluginSchema(definition.inputSchema)
				: undefined;
			if (rpcHandlers.has(definition.name)) {
				throw new Error(`Duplicate plugin RPC operation: ${definition.name}`);
			}
			const entry: RegisteredRpcEntry = {
				name: definition.name,
				inputSchema: definition.inputSchema,
				validator,
				handler: (input, ctx) => definition.handler(input, ctx),
			};
			rpcHandlers.set(definition.name, entry);
			return () => {
				if (rpcHandlers.get(definition.name) === entry) rpcHandlers.delete(definition.name);
			};
		},

		registerStream<I extends TSchema>(definition: PluginStreamRpcDefinition<I>): () => void {
			if (!definition || !OPERATION_ID.test(definition.name) || typeof definition.stream !== "function") {
				throw new Error("Invalid plugin stream RPC definition");
			}
			const validator = definition.inputSchema !== undefined
				? validatePluginSchema(definition.inputSchema)
				: undefined;
			if (streamHandlers.has(definition.name)) {
				throw new Error(`Duplicate plugin stream operation: ${definition.name}`);
			}
			const entry: RegisteredStreamRpcEntry = {
				name: definition.name,
				inputSchema: definition.inputSchema,
				validator,
				stream: (input, ctx) => definition.stream(input, ctx),
			};
			streamHandlers.set(definition.name, entry);
			return () => {
				if (streamHandlers.get(definition.name) === entry) streamHandlers.delete(definition.name);
			};
		},

		getRpc(name: string): RegisteredRpcEntry | undefined {
			return rpcHandlers.get(name);
		},

		getStream(name: string): RegisteredStreamRpcEntry | undefined {
			return streamHandlers.get(name);
		},

		clear(): void {
			rpcHandlers.clear();
			streamHandlers.clear();
		},
	};
}

export type ContributionRegistry = ReturnType<typeof createContributionRegistry>;
