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
                "Requires a Standard API key from the Z.AI Open Platform (pay-as-you-go billing).",
                "A GLM Coding Plan key is NOT valid here: Z.ai documents the Coding Plan as "
                "'strictly limited to use within officially supported tools' (OpenCode, Claude Code, "
                "Cursor, ...), with separate, non-interchangeable keys and dedicated endpoints "
                "(coding: https://api.z.ai/api/coding/paas/v4).",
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
    ]
}


def get_def(provider_id: str) -> ProviderDef | None:
    return PROVIDERS.get(provider_id)
