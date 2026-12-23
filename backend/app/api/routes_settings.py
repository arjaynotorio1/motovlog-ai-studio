from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import ProviderConfig, utcnow_iso
from ..providers import clients, registry, secrets
from ..schemas import ProviderOut, ProviderTestRequest, ProviderUpdate
from .helpers import error

router = APIRouter(prefix="/api/settings/providers", tags=["settings"])


def _provider_out(db: Session, defn: registry.ProviderDef) -> dict:
    row = db.get(ProviderConfig, defn.id)
    base_url = row.base_url if row else defn.default_base_url
    model = row.model if row else defn.default_model
    return ProviderOut(
        id=defn.id,
        display=defn.display,
        protocol=defn.protocol,
        default_base_url=defn.default_base_url,
        default_model=defn.default_model,
        key_url=defn.key_url,
        notes=defn.notes,
        base_url=base_url,
        model=model,
        enabled=bool(row.enabled) if row else False,
        configured=row is not None,
        api_key_set=secrets.has_secret(defn.id),
        timeout_s=float(row.timeout_s) if row else 60.0,
        max_retries=int(row.max_retries) if row else 1,
        supports_vision=bool(row.supports_vision) if row is not None and row.supports_vision is not None else bool(getattr(defn, "supports_vision", True)),
        updated_at=row.updated_at if row else None,
    ).model_dump()


def _get_def_or_404(provider_id: str) -> registry.ProviderDef:
    defn = registry.get_def(provider_id)
    if defn is None:
        raise error(404, "unknown_provider", f"provider '{provider_id}' is not supported")
    return defn


@router.get("")
def list_providers(db: Session = Depends(get_db)):
    return {
        "providers": [_provider_out(db, d) for d in registry.PROVIDERS.values()],
        "secret_backend": str(type(secrets.keyring.get_keyring()).__module__ + "." + type(secrets.keyring.get_keyring()).__name__),
    }


@router.get("/{provider_id}")
def get_provider(provider_id: str, db: Session = Depends(get_db)):
    defn = _get_def_or_404(provider_id)
    return _provider_out(db, defn)


@router.put("/{provider_id}")
def update_provider(provider_id: str, body: ProviderUpdate, db: Session = Depends(get_db)):
    defn = _get_def_or_404(provider_id)
    row = db.get(ProviderConfig, provider_id)
    if row is None:
        row = ProviderConfig(
            provider_id=provider_id,
            base_url=defn.default_base_url,
            model=defn.default_model,
            enabled=0,
        )
        db.add(row)
    if body.base_url is not None:
        cleaned = body.base_url.strip().rstrip("/")
        if not cleaned.startswith(("http://", "https://")):
            raise error(422, "invalid_base_url", "base_url must start with http:// or https://")
        row.base_url = cleaned
    if body.model is not None:
        cleaned_model = body.model.strip()
        if not cleaned_model:
            raise error(422, "invalid_model", "model must not be empty")
        row.model = cleaned_model
    if body.enabled is not None:
        row.enabled = int(body.enabled)
    if body.timeout_s is not None:
        row.timeout_s = float(body.timeout_s)
    if body.max_retries is not None:
        row.max_retries = int(body.max_retries)
    if body.supports_vision is not None:
        row.supports_vision = 1 if body.supports_vision else 0
    row.updated_at = utcnow_iso()
    if body.clear_key:
        secrets.delete_secret(provider_id)
    if body.api_key:
        key = body.api_key.strip()
        if len(key) < 8:
            raise error(422, "invalid_api_key", "api_key looks too short to be valid")
        secrets.set_secret(provider_id, key)
    db.commit()
    return _provider_out(db, defn)


@router.delete("/{provider_id}/key")
def delete_provider_key(provider_id: str, db: Session = Depends(get_db)):
    defn = _get_def_or_404(provider_id)
    removed = secrets.delete_secret(provider_id)
    return _provider_out(db, defn) | {"key_removed": removed}


@router.post("/{provider_id}/test")
def test_provider(provider_id: str, body: ProviderTestRequest, db: Session = Depends(get_db)):
    defn = _get_def_or_404(provider_id)
    row = db.get(ProviderConfig, provider_id)
    base_url = row.base_url if row else defn.default_base_url
    model = row.model if row else defn.default_model
    api_key = (body.api_key or "").strip() or secrets.get_secret(provider_id)
    if not api_key:
        raise error(
            409, "no_api_key",
            "no API key stored for this provider and none supplied. "
            f"Get a key from {defn.key_url} and save it in Settings first.",
        )
    result = clients.test_connection(
        provider_id=provider_id,
        protocol=defn.protocol,
        api_key=api_key,
        base_url=base_url,
        model=model,
        timeout=body.timeout,
    )
    return result.as_dict()
