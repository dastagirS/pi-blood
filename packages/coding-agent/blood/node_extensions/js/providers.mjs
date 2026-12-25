import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const NO_CONFIG = { getProvider: () => undefined };

function endOf(event, message) {
	return {
		type: event.type, reason: event.reason, usage: message.usage, errorMessage: message.errorMessage,
		responseId: message.responseId, responseModel: message.responseModel, providerThinkingLevel: message.providerThinkingLevel,
	};
}

function wireEvent(event) {
	const { type, contentIndex, partial } = event;
	const block = partial?.content[contentIndex];
	switch (type) {
		case "start":
		case "text_start":
		case "thinking_start":
			return { type, contentIndex };
		case "text_delta":
		case "thinking_delta":
		case "toolcall_delta":
			return { type, contentIndex, delta: event.delta };
		case "text_end":
			return { type, contentIndex, content: event.content, contentSignature: block?.textSignature };
		case "thinking_end":
			return { type, contentIndex, content: event.content, contentSignature: block?.thinkingSignature, redacted: block?.redacted };
		case "toolcall_start":
			return { type, contentIndex, id: block?.id ?? "", toolName: block?.name ?? "" };
		case "toolcall_end":
			return { type, contentIndex, toolCall: event.toolCall };
		case "done":
			return endOf(event, event.message);
		case "error":
			return endOf(event, event.error);
		default:
			return undefined;
	}
}

export class Providers {
	constructor(modules, agentDir) {
		this.modules = modules;
		this.authFile = join(agentDir, "auth.json");
		this.storeFile = join(agentDir, "models-store.json");
		this.owners = new Map();
		this.environment = new Map();
	}

	get models() {
		if (this.known) return this.known;
		const { ReadOnlyAuthStorage } = this.modules.piFile("core/auth-storage.js");
		this.known = this.modules.aiFile("models.js").createModels({
			credentials: new ReadOnlyAuthStorage(this.authFile),
			modelsStore: this.catalogs(),
			authContext: { env: async (name) => this.variable(name), fileExists: async (path) => statSync(path, { throwIfNoEntry: false }) !== undefined },
		});
		return this.known;
	}

	catalogs() {
		const entries = new Map();
		const stored = () => {
			try {
				return JSON.parse(readFileSync(this.storeFile, "utf8"));
			} catch (cause) {
				if (cause.code === "ENOENT") return {};
				throw new Error(`${this.storeFile} cannot be read: ${cause.message}`);
			}
		};
		return {
			read: async (id) => entries.get(id) ?? stored()[id],
			write: async (id, entry) => { entries.set(id, entry); },
			delete: async (id) => { entries.delete(id); },
		};
	}

	variable(name) {
		const value = process.env[name]?.trim() ? process.env[name] : undefined;
		this.environment.set(name, value !== undefined);
		return value;
	}

	register(owner, provider, config) {
		const id = typeof provider === "string" ? provider : provider.id;
		const holder = this.owners.get(id);
		if (holder !== undefined && holder !== owner) throw new Error(`The provider ${id} is already registered by another extension`);
		if (typeof provider !== "string") {
			this.models.setProvider(provider);
		} else {
			if (!config) throw new Error("Provider config is required when registering by name");
			const base = this.modules.aiFile("providers/all.js").builtinProviders().find((one) => one.id === id);
			this.models.setProvider(this.modules.piFile("core/provider-composer.js").composeModelProvider(id, base, NO_CONFIG, config));
		}
		this.owners.set(id, owner);
	}

	unregister(owner, id) {
		if (this.owners.get(id) !== owner) return;
		this.owners.delete(id);
		this.models.deleteProvider(id);
	}

	async describe(owner) {
		const ids = [...this.owners].filter(([, holder]) => holder === owner).map(([id]) => id);
		if (ids.length === 0) return [];
		const { errors } = await this.models.refresh({ allowNetwork: false, providers: ids });
		for (const [id, cause] of errors) console.error(`The model list of ${id} could not be restored: ${cause.message}`);
		return Promise.all(ids.map(async (id) => ({
			id,
			configured: (await this.models.checkAuth(id)) !== undefined,
			models: this.models.getProvider(id).getModels().map(({ name, reasoning, input, contextWindow, maxTokens, cost, thinkingLevelMap, api, ...model }) => ({
				id: model.id, name, api, reasoning, input, contextWindow, maxTokens, cost: { input: cost?.input ?? 0, output: cost?.output ?? 0 }, ...(thinkingLevelMap && { thinkingLevelMap }),
			})),
		})));
	}

	files() {
		return this.owners.size > 0 ? [this.authFile, this.storeFile] : [];
	}

	variables() {
		return [...this.environment].map(([name, set]) => ({ name, set }));
	}

	async stream({ provider, request, options }, signal, onEvent) {
		const model = this.models.getModel(provider, request.model);
		if (!model) throw new Error(`The extension no longer offers the model ${provider}/${request.model}`);
		const messages = request.context.messages.map((message) => (message.role === "assistant" && message.provider === provider && message.model === model.id ? { ...message, api: model.api } : message));
		for await (const event of this.models.streamSimple(model, { messages }, { ...request.options, ...options, signal })) {
			const wired = wireEvent(event);
			if (wired) onEvent(wired);
		}
	}
}
