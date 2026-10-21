import os

import keyring
import keyring.errors

SERVICE = os.getenv("STUDIO_KEYRING_SERVICE", "MotovlogAIStudio")


class SecretStoreError(RuntimeError):
    pass


def _account(provider_id: str) -> str:
    return f"provider:{provider_id}"


def set_secret(provider_id: str, value: str) -> None:
    try:
        keyring.set_password(SERVICE, _account(provider_id), value)
    except keyring.errors.KeyringError as exc:
        raise SecretStoreError(
            f"could not store the secret in the OS credential store ({SERVICE}): "
            f"{type(exc).__name__}. No fallback storage is used by design."
        ) from exc


def get_secret(provider_id: str) -> str | None:
    try:
        return keyring.get_password(SERVICE, _account(provider_id))
    except keyring.errors.KeyringError as exc:
        raise SecretStoreError(
            f"could not read the secret from the OS credential store ({SERVICE}): "
            f"{type(exc).__name__}"
        ) from exc


def delete_secret(provider_id: str) -> bool:
    try:
        if get_secret(provider_id) is None:
            return False
        keyring.delete_password(SERVICE, _account(provider_id))
        return True
    except keyring.errors.KeyringError as exc:
        raise SecretStoreError(
            f"could not delete the secret from the OS credential store ({SERVICE}): "
            f"{type(exc).__name__}"
        ) from exc


def has_secret(provider_id: str) -> bool:
    return get_secret(provider_id) is not None


def redact(text: str, *secrets: str | None) -> str:
    result = text or ""
    for secret in secrets:
        if secret:
            result = result.replace(secret, "***REDACTED***")
    return result
