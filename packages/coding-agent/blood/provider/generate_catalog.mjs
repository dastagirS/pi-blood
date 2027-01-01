import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, "../../../..");
const dataDirectory = join(repositoryRoot, "packages/ai/src/providers/data");
const outputPath = join(scriptDirectory, "catalog_data.blood");
const traitsPath = join(scriptDirectory, "catalog_traits.blood");
const compatNames = [
	"supportsReasoningEffort",
	"maxTokensField",
	"thinkingFormat",
	"thinkingTokenBudgetField",
	"requiresReasoningContentOnAssistantMessages",
	"chatTemplateKwargs",
	"chatTemplateArgs",
	"forceAdaptiveThinking",
	"supportsMidConvoEffort",
	"supportsTemperature",
	"supportsReasoningReplay",
	"allowEmptySignature",
	"thinkingConfig",
	"sendSessionAffinityHeaders",
	"sessionAffinityFormat",
	"promptCacheKeyMode",
	"supportsLongCacheRetention",
	"supportsCacheControlOnTools",
	"cacheControlFormat",
	"supportsEagerToolInputStreaming",
	"supportsFinishReason",
	"supportsStore",
	"supportsStrictMode",
	"supportsStrictTools",
];

const providerProfiles = [
	{
		id: "amazon-bedrock",
		name: "Amazon Bedrock",
		apiDefault: "bedrock-converse-stream",
		baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
		envApiKey: "AWS_BEARER_TOKEN_BEDROCK",
		supportsOAuth: false,
	},
	{
		id: "ant-ling",
		name: "Ant Ling",
		apiDefault: "openai-completions",
		baseUrl: "https://api.ant-ling.com/v1",
		envApiKey: "ANT_LING_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "anthropic",
		name: "Anthropic",
		apiDefault: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
		envApiKey: "ANTHROPIC_API_KEY",
		supportsOAuth: true,
	},
	{
		id: "azure",
		name: "Azure",
		apiDefault: "azure-openai-responses",
		baseUrl: "",
		envApiKey: "AZURE_OPENAI_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "baseten",
		name: "Baseten",
		apiDefault: "openai-completions",
		baseUrl: "https://inference.baseten.co/v1",
		envApiKey: "BASETEN_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "cerebras",
		name: "Cerebras",
		apiDefault: "openai-completions",
		baseUrl: "https://api.cerebras.ai/v1",
		envApiKey: "CEREBRAS_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "cloudflare-ai-gateway",
		name: "Cloudflare AI Gateway",
		apiDefault: "openai-completions",
		baseUrl: "https://gateway.ai.cloudflare.com/v1/{CLOUDFLARE_ACCOUNT_ID}/{CLOUDFLARE_GATEWAY_ID}/compat",
		envApiKey: "CLOUDFLARE_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "cloudflare-workers-ai",
		name: "Cloudflare Workers AI",
		apiDefault: "openai-completions",
		baseUrl: "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1",
		envApiKey: "CLOUDFLARE_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "deepseek",
		name: "DeepSeek",
		apiDefault: "openai-completions",
		baseUrl: "https://api.deepseek.com",
		envApiKey: "DEEPSEEK_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "fireworks",
		name: "Fireworks",
		apiDefault: "openai-completions",
		baseUrl: "https://api.fireworks.ai/inference/v1",
		envApiKey: "FIREWORKS_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "github-copilot",
		name: "GitHub Copilot",
		apiDefault: "openai-responses",
		baseUrl: "https://api.individual.githubcopilot.com",
		envApiKey: "COPILOT_GITHUB_TOKEN",
		supportsOAuth: true,
	},
	{
		id: "google",
		name: "Google",
		apiDefault: "google-generative-ai",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		envApiKey: "GEMINI_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "google-vertex",
		name: "Google Vertex AI",
		apiDefault: "google-vertex",
		baseUrl: "https://{location}-aiplatform.googleapis.com",
		envApiKey: "GOOGLE_CLOUD_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "groq",
		name: "Groq",
		apiDefault: "openai-completions",
		baseUrl: "https://api.groq.com/openai/v1",
		envApiKey: "GROQ_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "huggingface",
		name: "Hugging Face",
		apiDefault: "openai-completions",
		baseUrl: "https://router.huggingface.co/v1",
		envApiKey: "HF_TOKEN",
		supportsOAuth: false,
	},
	{
		id: "kimi-coding",
		name: "Kimi For Coding",
		apiDefault: "openai-completions",
		baseUrl: "https://api.kimi.com/coding/v1",
		envApiKey: "KIMI_API_KEY",
		supportsOAuth: true,
	},
	{
		id: "meta",
		name: "Meta",
		apiDefault: "openai-responses",
		baseUrl: "https://api.meta.ai/v1",
		envApiKey: "META_API_KEY",
		supportsOAuth: true,
	},
	{
		id: "minimax",
		name: "MiniMax",
		apiDefault: "anthropic-messages",
		baseUrl: "https://api.minimax.io/anthropic",
		envApiKey: "MINIMAX_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "minimax-cn",
		name: "MiniMax CN",
		apiDefault: "anthropic-messages",
		baseUrl: "https://api.minimaxi.com/anthropic",
		envApiKey: "MINIMAX_CN_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "mistral",
		name: "Mistral",
		apiDefault: "mistral-conversations",
		baseUrl: "https://api.mistral.ai",
		envApiKey: "MISTRAL_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "moonshotai",
		name: "Moonshot AI",
		apiDefault: "openai-completions",
		baseUrl: "https://api.moonshot.ai/v1",
		envApiKey: "MOONSHOT_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "moonshotai-cn",
		name: "Moonshot AI CN",
		apiDefault: "openai-completions",
		baseUrl: "https://api.moonshot.cn/v1",
		envApiKey: "MOONSHOT_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "nvidia",
		name: "NVIDIA",
		apiDefault: "openai-completions",
		baseUrl: "https://integrate.api.nvidia.com/v1",
		envApiKey: "NVIDIA_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "openai",
		name: "OpenAI",
		apiDefault: "openai-responses",
		baseUrl: "https://api.openai.com/v1",
		envApiKey: "OPENAI_API_KEY",
		supportsOAuth: true,
	},
	{
		id: "openai-codex",
		name: "OpenAI Codex",
		apiDefault: "openai-codex-responses",
		baseUrl: "https://chatgpt.com/backend-api",
		envApiKey: "",
		supportsOAuth: true,
	},
	{
		id: "opencode",
		name: "OpenCode Zen",
		apiDefault: "openai-completions",
		baseUrl: "https://opencode.ai/inference/openai/v1",
		envApiKey: "OPENCODE_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "opencode-go",
		name: "OpenCode Go",
		apiDefault: "openai-completions",
		baseUrl: "https://opencode.ai/inference/go/openai/v1",
		envApiKey: "OPENCODE_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "openrouter",
		name: "OpenRouter",
		apiDefault: "openai-completions",
		baseUrl: "https://openrouter.ai/api/v1",
		envApiKey: "OPENROUTER_API_KEY",
		supportsOAuth: true,
	},
	{
		id: "qwen-token-plan",
		name: "Qwen Token Plan Team",
		apiDefault: "openai-completions",
		baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1",
		envApiKey: "QWEN_TOKEN_PLAN_TEAM_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "qwen-token-plan-cn",
		name: "Qwen Token Plan Team CN",
		apiDefault: "openai-completions",
		baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
		envApiKey: "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "qwen-token-plan-individual",
		name: "Qwen Token Plan Individual",
		apiDefault: "openai-completions",
		baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1",
		envApiKey: "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "qwen-token-plan-individual-cn",
		name: "Qwen Token Plan Individual CN",
		apiDefault: "openai-completions",
		baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
		envApiKey: "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "radius",
		name: "Radius",
		apiDefault: "pi-messages",
		baseUrl: "https://radius.pi.dev/v1",
		envApiKey: "RADIUS_API_KEY",
		supportsOAuth: true,
	},
	{
		id: "together",
		name: "Together",
		apiDefault: "openai-completions",
		baseUrl: "https://api.together.ai/v1",
		envApiKey: "TOGETHER_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "typesafe",
		name: "TypeSafe",
		apiDefault: "typesafe-system-one",
		baseUrl: "https://api.typesafe.ai/v1/",
		envApiKey: "TYPESAFE_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "vercel-ai-gateway",
		name: "Vercel AI Gateway",
		apiDefault: "anthropic-messages",
		baseUrl: "https://ai-gateway.vercel.sh",
		envApiKey: "AI_GATEWAY_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "xai",
		name: "xAI",
		apiDefault: "openai-responses",
		baseUrl: "https://api.x.ai/v1",
		envApiKey: "XAI_API_KEY",
		supportsOAuth: true,
	},
	{
		id: "xiaomi",
		name: "Xiaomi",
		apiDefault: "openai-completions",
		baseUrl: "https://api.xiaomimimo.com/v1",
		envApiKey: "XIAOMI_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "xiaomi-token-plan-ams",
		name: "Xiaomi Token Plan AMS",
		apiDefault: "openai-completions",
		baseUrl: "https://token-plan-ams.xiaomimimo.com/v1",
		envApiKey: "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "xiaomi-token-plan-cn",
		name: "Xiaomi Token Plan CN",
		apiDefault: "openai-completions",
		baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
		envApiKey: "XIAOMI_TOKEN_PLAN_CN_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "xiaomi-token-plan-sgp",
		name: "Xiaomi Token Plan SGP",
		apiDefault: "openai-completions",
		baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1",
		envApiKey: "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "zai",
		name: "Z.AI",
		apiDefault: "openai-completions",
		baseUrl: "https://api.z.ai/api/coding/paas/v4",
		envApiKey: "ZAI_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "zai-coding-cn",
		name: "Z.AI Coding CN",
		apiDefault: "openai-completions",
		baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
		envApiKey: "ZAI_CODING_CN_API_KEY",
		supportsOAuth: false,
	},
	{
		id: "google-ai-ultra",
		name: "Google AI Ultra plan",
		apiDefault: "google-interactions",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		envApiKey: "",
		supportsOAuth: true,
	},
];

function bloodText(value, field, modelId) {
	if (typeof value !== "string") throw new Error(`Expected string for ${field} on ${modelId}`);
	if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Control character in ${field} on ${modelId}`);
	return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "$$")}"`;
}

function bloodFloat(value, field, modelId) {
	if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid number for ${field} on ${modelId}`);
	return Number.isInteger(value) ? `${value}.0` : String(value);
}

function bloodU64(value, field, modelId) {
	if (!Number.isInteger(value) || value < 0) throw new Error(`Invalid u64 for ${field} on ${modelId}`);
	return `${value}u64`;
}

function bloodBool(value, field, modelId) {
	if (typeof value !== "boolean") throw new Error(`Expected boolean for ${field} on ${modelId}`);
	return String(value);
}

function identifier(value) {
	return value.replaceAll(/[^a-z0-9]/g, "_");
}

const profileIds = new Set();
for (const profile of providerProfiles) {
	if (profileIds.has(profile.id)) throw new Error(`Duplicate provider profile: ${profile.id}`);
	profileIds.add(profile.id);
}

const chatModelsByProvider = new Map();
const seenModels = new Set();
const otherModels = [];
let totalChatModels = 0;

for (const fileName of readdirSync(dataDirectory).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort()) {
	const data = JSON.parse(readFileSync(join(dataDirectory, fileName), "utf8"));
	for (const models of Object.values(data)) {
		for (const model of Object.values(models)) {
			if (model.type !== "chat") {
				if (/["\s]/.test(model.id)) throw new Error(`Unsupported model id ${model.provider}/${model.id}`);
				otherModels.push(`${model.provider}/${model.type}/${model.id}`);
				continue;
			}
			if (!profileIds.has(model.provider)) throw new Error(`Unknown provider ${model.provider} in ${fileName}`);
			const key = `${model.provider}/${model.id}`;
			if (seenModels.has(key)) throw new Error(`Duplicate chat model ${key}`);
			seenModels.add(key);
			for (const field of ["id", "name", "api", "baseUrl"]) {
				if (typeof model[field] !== "string") throw new Error(`Missing ${field} on ${key}`);
			}
			if (!Array.isArray(model.input) || model.input.length === 0) throw new Error(`Missing input on ${key}`);
			for (const modality of model.input) {
				if (modality !== "text" && modality !== "image") throw new Error(`Unknown input ${modality} on ${key}`);
			}
			const hasImage = model.input.includes("image");
			if (!hasImage && model.input.length !== 1) throw new Error(`Unexpected input modalities on ${key}`);
			if (!model.cost || typeof model.cost !== "object") throw new Error(`Missing cost on ${key}`);
			const list = chatModelsByProvider.get(model.provider) ?? [];
			list.push(model);
			chatModelsByProvider.set(model.provider, list);
			totalChatModels += 1;
		}
	}
}

for (const profile of providerProfiles) {
	if (!existsSync(join(dataDirectory, `${profile.id}.json`))) {
		throw new Error(`Missing data file for provider ${profile.id}`);
	}
}

const providerWithModels = providerProfiles.filter((profile) => (chatModelsByProvider.get(profile.id)?.length ?? 0) > 0);

const lines = [];
lines.push("namespace pi_provider");
lines.push("");
lines.push("priv fn push_catalog_model(");
lines.push("    mut out: Vec<CatalogModel>,");
lines.push("    provider: str,");
lines.push("    filter_enabled: bool,");
lines.push("    filter_id: str,");
lines.push("    id: str,");
lines.push("    name: str,");
lines.push("    context_window: u64,");
lines.push("    max_output_tokens: u64,");
lines.push("    api: str,");
lines.push("    base_url: str,");
lines.push("    input_cost: f64,");
lines.push("    output_cost: f64,");
lines.push("    cache_read_cost: f64,");
lines.push("    cache_write_cost: f64,");
lines.push("    supports_reasoning: bool,");
lines.push("    has_image: bool,");
lines.push(") {");
lines.push("    if filter_enabled && filter_id != id {");
lines.push("        return");
lines.push("    }");
lines.push("    let modalities = Vec.new<str>()");
lines.push('    modalities.push("text")');
lines.push("    if has_image {");
lines.push('        modalities.push("image")');
lines.push("    }");
lines.push("    out.push(CatalogModel {");
lines.push("        id: id.clone(),");
lines.push("        name: name.clone(),");
lines.push("        provider: provider.clone(),");
lines.push("        api: api.clone(),");
lines.push("        base_url: base_url.clone(),");
lines.push("        context_window,");
lines.push("        max_output_tokens,");
lines.push("        input_cost_per_million: input_cost,");
lines.push("        output_cost_per_million: output_cost,");
lines.push("        cache_read_cost_per_million: cache_read_cost,");
lines.push("        cache_write_cost_per_million: cache_write_cost,");
lines.push("        supports_tools: true,");
lines.push("        supports_reasoning,");
lines.push("        input_modalities: modalities,");
lines.push("    })");
lines.push("}");
lines.push("");

for (const profile of providerWithModels) {
	const models = chatModelsByProvider.get(profile.id);
	lines.push(
		`priv fn append_${identifier(profile.id)}_models(mut out: Vec<CatalogModel>, filter_enabled: bool, filter_id: str) {`,
	);
	for (const model of models) {
		const key = `${model.provider}/${model.id}`;
		const cost = model.cost;
		const args = [
			bloodText(profile.id, "provider", key),
			"filter_enabled",
			"filter_id",
			bloodText(model.id, "id", key),
			bloodText(model.name, "name", key),
			bloodU64(model.contextWindow, "contextWindow", key),
			bloodU64(model.maxTokens, "maxTokens", key),
			bloodText(model.api, "api", key),
			bloodText(model.baseUrl, "baseUrl", key),
			bloodFloat(cost.input ?? 0, "cost.input", key),
			bloodFloat(cost.output ?? 0, "cost.output", key),
			bloodFloat(cost.cacheRead ?? 0, "cost.cacheRead", key),
			bloodFloat(cost.cacheWrite ?? 0, "cost.cacheWrite", key),
			bloodBool(model.reasoning === true, "reasoning", key),
			bloodBool(model.input.includes("image"), "input", key),
		];
		lines.push(`    push_catalog_model(mut out, ${args.join(", ")})`);
	}
	lines.push("}");
	lines.push("");
}

lines.push("priv fn append_models_for_provider(");
lines.push("    mut out: Vec<CatalogModel>,");
lines.push("    provider: str,");
lines.push("    filter_enabled: bool,");
lines.push("    filter_id: str,");
lines.push(") {");
for (let index = 0; index < providerWithModels.length; index += 1) {
	const profile = providerWithModels[index];
	const prefix = index === 0 ? "    if" : "    } else if";
	lines.push(`${prefix} provider == ${bloodText(profile.id, "provider", profile.id)} {`);
	lines.push(`        append_${identifier(profile.id)}_models(mut out, filter_enabled, filter_id)`);
}
lines.push("    }");
lines.push("}");
lines.push("");

lines.push("/// Return all built-in provider profiles in catalog order.");
lines.push("pub fn provider_profiles() -> Vec<ProviderProfile> {");
lines.push("    let out = Vec.new<ProviderProfile>()");
for (const profile of providerProfiles) {
	const fields = [
		`id: ${bloodText(profile.id, "id", profile.id)}`,
		`name: ${bloodText(profile.name, "name", profile.id)}`,
		`api_default: ${bloodText(profile.apiDefault, "apiDefault", profile.id)}`,
		`base_url: ${bloodText(profile.baseUrl, "baseUrl", profile.id)}`,
		`env_api_key: ${bloodText(profile.envApiKey, "envApiKey", profile.id)}`,
		`supports_oauth: ${Boolean(profile.supportsOAuth)}`,
	];
	lines.push(`    out.push(ProviderProfile { ${fields.join(", ")} })`);
}
lines.push("    out");
lines.push("}");
lines.push("");

lines.push("/// Return every built-in chat model in catalog order.");
lines.push("pub fn catalog_models() -> Vec<CatalogModel> {");
lines.push("    let out = Vec.new<CatalogModel>()");
for (const profile of providerWithModels) {
	lines.push(`    append_${identifier(profile.id)}_models(mut out, false, "")`);
}
lines.push("    out");
lines.push("}");
lines.push("");

lines.push("priv fn catalog_models_matching(provider: str, id: str) -> Vec<CatalogModel> {");
lines.push("    let out = Vec.new<CatalogModel>()");
lines.push("    append_models_for_provider(mut out, provider, true, id)");
lines.push("    out");
lines.push("}");
lines.push("");

writeFileSync(outputPath, lines.join("\n"), "utf8");

const generatedAt = Date.parse(JSON.parse(readFileSync(join(dataDirectory, ".manifest.json"), "utf8")).generatedAt);
if (!Number.isInteger(generatedAt)) throw new Error("The manifest of the model data names no time");

const traitIndexes = new Map();
const traitLines = [];
const tierIndexes = new Map();
const tierLines = [];
for (const models of chatModelsByProvider.values()) {
	for (const model of models) {
		if (model.cost.tiers?.length > 0) {
			const tiers = JSON.stringify(model.cost.tiers);
			if (!tierIndexes.has(tiers)) tierIndexes.set(tiers, tierIndexes.size);
			tierLines.push(`${model.provider}/${model.id}=${tierIndexes.get(tiers)}`);
		}
		const compat = Object.fromEntries(
			compatNames.filter((name) => model.compat?.[name] !== undefined).map((name) => [name, model.compat[name]]),
		);
		const traits = JSON.stringify({
			...(model.thinkingLevelMap && { thinkingLevelMap: model.thinkingLevelMap }),
			...(Object.keys(compat).length > 0 && { compat }),
			...(model.promptCache && { promptCache: model.promptCache }),
			...(model.headers && { headers: model.headers }),
		});
		if (traits === "{}") continue;
		if (traits.includes('"#')) throw new Error(`Traits of ${model.provider}/${model.id} end a raw string`);
		if (/[\s=]/.test(model.id)) throw new Error(`Unsupported model id ${model.provider}/${model.id}`);
		if (!traitIndexes.has(traits)) traitIndexes.set(traits, traitIndexes.size);
		traitLines.push(`${model.provider}/${model.id}=${traitIndexes.get(traits)}`);
	}
}
writeFileSync(
	traitsPath,
	[
		"namespace pi_provider",
		"",
		"/// When the model data of this catalog was generated, in milliseconds since 1970.",
		`priv const CATALOG_GENERATED_AT_MS: u64 = ${generatedAt}`,
		"",
		`priv const CATALOG_TRAITS: [str; ${traitIndexes.size}] = [`,
		...[...traitIndexes.keys()].map((traits) => `    r#"${traits}"#,`),
		"]",
		"",
		`priv const CATALOG_TRAIT_INDEXES: str = r#"\n${traitLines.join("\n")}\n"#`,
		"",
		`priv const CATALOG_TIERS: [str; ${tierIndexes.size}] = [`,
		...[...tierIndexes.keys()].map((tiers) => `    r#"${tiers}"#,`),
		"]",
		"",
		`priv const CATALOG_TIER_INDEXES: str = r#"\n${tierLines.join("\n")}\n"#`,
		"",
		`priv const CATALOG_OTHER_MODELS: str = r#"\n${otherModels.join("\n")}\n"#`,
		"",
	].join("\n"),
	"utf8",
);
console.log(`wrote ${traitIndexes.size} trait sets for ${traitLines.length} models to ${traitsPath}`);
console.log(
	`wrote ${providerProfiles.length} providers and ${totalChatModels} chat models to ${outputPath}`,
);
