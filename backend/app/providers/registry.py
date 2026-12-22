from dataclasses import dataclass, field

PROTOCOL_OPENAI_CHAT = "openai_chat"
PROTOCOL_ANTHROPIC = "anthropic"


@dataclass(frozen=True)
class ProviderDef:
    id: str
    display: str
    protocol: str
    default_base_url: str
    default_model: str
    key_url: str
    notes: list[str] = field(default_factory=list)
    supports_vision: bool = True


PROVIDERS: dict[str, ProviderDef] = {
    defn.id: defn
    for defn in [
        ProviderDef(
            id="zai_glm",
            display="Z.ai GLM",
            protocol=PROTOCOL_OPENAI_CHAT,
            default_base_url="https://api.z.ai/api/paas/v4",
            default_model="glm-5.3-flash",
            key_url="https://z.ai/manage-apikey/apikey-list",
            notes=[
                "Z.ai has two key types with matching endpoints: Standard API keys use "
                "https://api.z.ai/api/paas/v4 (pay-as-you-go), GLM Coding Plan keys use "
                "https://api.z.ai/api/coding/paas/v4. A key only works on its own endpoint.",
                "Z.ai documents the Coding Plan as strictly limited to supported coding tools; "
                "for general/standalone use a Standard API key is the intended choice.",
                "Verified against docs.z.ai on 2026-10-22.",
            ],
        ),
        ProviderDef(
            id="openai",
            display="OpenAI",
            protocol=PROTOCOL_OPENAI_CHAT,
            default_base_url="https://api.openai.com/v1",
            default_model="gpt-4o-mini",
            key_url="https://platform.openai.com/api-keys",
            notes=[
                "OpenAI Chat Completions protocol. Base URL and model are configurable.",
            ],
        ),
        ProviderDef(
            id="anthropic",
            display="Anthropic",
            protocol=PROTOCOL_ANTHROPIC,
            default_base_url="https://api.anthropic.com/v1",
            default_model="claude-sonnet-4-5",
            key_url="https://console.anthropic.com/settings/keys",
            notes=[
                "Anthropic Messages protocol (x-api-key + anthropic-version headers).",
            ],
        ),
        ProviderDef(
            id="deepseek",
            display="DeepSeek",
            protocol=PROTOCOL_OPENAI_CHAT,
            default_base_url="https://api.deepseek.com",
            default_model="deepseek-flash",
            key_url="https://platform.deepseek.com/api_keys",
            notes=[
                "DeepSeek API is OpenAI-compatible; base URL https://api.deepseek.com.",
                "Models: deepseek-flash, deepseek-v4-pro.",
                "Verified against api-docs.deepseek.com on 2026-12-22.",
            ],
        ),
        ProviderDef(
            id="opencode",
            display="OpenCode Console",
            protocol=PROTOCOL_OPENAI_CHAT,
            default_base_url="https://opencode.ai/inference/openai/v1",
            default_model="glm-5.3-flash",
            key_url="https://opencode.ai/console",
            notes=[
                "OpenCode Console models via an API key from https://opencode.ai/console (pay-as-you-go credits or Go plan).",
                "OpenAI-compatible base URL https://opencode.ai/inference/openai/v1 (chat completions). Anthropic and "
                "Responses protocols are also available on other paths.",
                "Free-tier chat models require the OpenCode client; paid models and Go work from other clients.",
                "Verified against opencode.ai/docs/zen on 2026-12-22.",
            ],
        ),
    ]
}


def get_def(provider_id: str) -> ProviderDef | None:
    return PROVIDERS.get(provider_id)
