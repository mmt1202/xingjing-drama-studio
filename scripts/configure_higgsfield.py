"""Configure Higgsfield for one existing local workspace without changing its defaults."""

from __future__ import annotations

import argparse
import asyncio
import getpass
import json
import os
import re
import sys
from datetime import UTC, datetime
from decimal import ROUND_CEILING, Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


async def provision(
    workspace_id: str,
    api_key: str,
    *,
    currency: str = "USD",
    exchange_rate: Decimal = Decimal("1"),
    pricing_version: str = "higgsfield-2026-12-03",
) -> int:
    from sqlalchemy import select, update

    from lib.config.registry import PROVIDER_REGISTRY
    from lib.cost_calculator import CostCalculator
    from lib.db.engine import async_session_factory
    from lib.db.models.credential import ProviderCredential
    from lib.pricing.strategies import PricingParams
    from lib.video_backends.higgsfield import ASPECT_RATIOS, BASE_URL, MODELS, HiggsfieldVideoBackend
    from server.xingjing_ai.models import AiProfile
    from server.xingjing_generation_runtime.higgsfield_gateway import CAPABILITIES
    from server.xingjing_model_control.runtime import (
        ModelDefinitionRow,
        ModelHealthRow,
        ModelPricingRow,
        ModelRoutingPolicyRow,
    )

    if currency not in {"USD", "CNY"} or not exchange_rate.is_finite() or not Decimal("0") < exchange_rate <= 100:
        raise ValueError("A supported currency and a positive exchange rate are required")
    if currency == "USD" and exchange_rate != 1:
        raise ValueError("USD settlement requires an exchange rate of 1")
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", pricing_version):
        raise ValueError("Use a short, unique pricing version")
    rates = json.loads(os.environ.get("XINGJING_M06_HIGGSFIELD_EXCHANGE_RATES", "{}"))
    if not isinstance(rates, dict):
        raise ValueError("Higgsfield exchange rates must be a version-to-rate object")
    if pricing_version in rates and Decimal(str(rates[pricing_version])) != exchange_rate:
        raise ValueError("An existing pricing version cannot change its exchange rate; use a new version")
    HiggsfieldVideoBackend(api_key=api_key, model=MODELS[0])
    async with async_session_factory.begin() as session:
        profile = await session.scalar(
            select(AiProfile)
            .where(AiProfile.workspace_id == workspace_id, AiProfile.project_id == "")
            .with_for_update()
        )
        if profile is None:
            raise ValueError("An existing workspace AI profile is required")
        credential = await session.scalar(
            select(ProviderCredential).where(
                ProviderCredential.provider == "higgsfield", ProviderCredential.is_active.is_(True)
            )
        )
        if credential is None:
            credential = ProviderCredential(provider="higgsfield", name="Higgsfield API", is_active=True)
            session.add(credential)
        if credential.api_key != api_key:
            credential.api_key = api_key
        credential.base_url = BASE_URL
        await session.flush()
        reference = f"secret://provider-credential/{credential.id}"
        registry_keys = []
        for model_id, info in PROVIDER_REGISTRY["higgsfield"].models.items():
            registry_key = f"higgsfield:{model_id}"
            registry_keys.append(registry_key)
            row = await session.get(ModelDefinitionRow, registry_key)
            if row is None:
                row = ModelDefinitionRow(registry_key=registry_key, version=1)
                session.add(row)
            row.provider_id, row.provider_model_name = "higgsfield", model_id
            row.display_name, row.model_version, row.region = info.display_name, model_id.rsplit("-", 1)[-1], "global"
            row.media_types, row.capabilities = ["video"], sorted(CAPABILITIES)
            row.credential_ref, row.max_concurrency, row.active = reference, 2, True
            row.parameter_schema = {
                "duration_seconds": {"type": "integer", "enum": info.supported_durations},
                "duration_ms": {"type": "integer", "enum": [seconds * 1000 for seconds in info.supported_durations]},
                "resolution": {"type": "string", "enum": info.resolutions},
                "aspect_ratio": {"type": "string", "enum": list(ASPECT_RATIOS)},
                "generate_audio": {"type": "boolean"},
                "negative_prompt": {"type": "string"},
            }
            row.updated_at = datetime.now(UTC)
            if await session.get(ModelHealthRow, registry_key) is None:
                session.add(ModelHealthRow(registry_key=registry_key, status="unknown"))
            price = await session.scalar(
                select(ModelPricingRow).where(
                    ModelPricingRow.registry_key == registry_key, ModelPricingRow.pricing_version == pricing_version
                )
            )
            maximum = max(
                CostCalculator().calculate_cost(
                    "higgsfield",
                    PricingParams(
                        call_type="video",
                        model=model_id,
                        resolution=resolution,
                        duration_seconds=max(info.supported_durations),
                    ),
                )[0]
                for resolution in info.resolutions
            )
            estimate = int((Decimal(str(maximum)) * exchange_rate * 100).quantize(Decimal("1"), rounding=ROUND_CEILING))
            if price is not None and (
                price.retired_at is not None or price.currency != currency or price.estimated_minor != estimate
            ):
                raise ValueError("An existing pricing version cannot be changed or reactivated; use a new version")
            if price is None:
                await session.execute(
                    update(ModelPricingRow)
                    .where(
                        ModelPricingRow.registry_key == registry_key,
                        ModelPricingRow.retired_at.is_(None),
                    )
                    .values(retired_at=datetime.now(UTC))
                )
                session.add(
                    ModelPricingRow(
                        registry_key=registry_key,
                        pricing_version=pricing_version,
                        currency=currency,
                        estimated_minor=estimate,
                        effective_at=datetime.now(UTC),
                    )
                )
        for policy in (
            await session.scalars(
                select(ModelRoutingPolicyRow).where(
                    ModelRoutingPolicyRow.workspace_id == workspace_id,
                    ModelRoutingPolicyRow.media_type == "video",
                    ModelRoutingPolicyRow.capability.in_(CAPABILITIES),
                )
            )
        ).all():
            policy.allowed_registry_keys = list(dict.fromkeys([*policy.allowed_registry_keys, *registry_keys]))
            policy.version += 1
        profile.allowed_models = list(
            dict.fromkeys(
                [
                    *profile.allowed_models,
                    *(f"higgsfield/{model}" for model in MODELS),
                ]
            )
        )
        profile.version += 1
        credential_id = credential.id
    return credential_id


def main() -> None:
    from alembic.config import Config
    from dotenv import dotenv_values, set_key

    from alembic import command
    from scripts.local_platform import configure

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace-id", required=True)
    parser.add_argument("--settlement-currency", choices=["USD", "CNY"], default="USD")
    parser.add_argument("--usd-exchange-rate", type=Decimal)
    parser.add_argument("--pricing-version", default="higgsfield-2026-12-03")
    args = parser.parse_args()
    rate = args.usd_exchange_rate if args.settlement_currency != "USD" else Decimal("1")
    if rate is None or not rate.is_finite() or not Decimal("0") < rate <= Decimal("100"):
        parser.error("CNY settlement requires an explicit positive USD exchange rate")
    python_env, _ = configure()
    os.environ.update(python_env)
    api_key = os.environ.pop("HF_KEY", "") or getpass.getpass("Higgsfield KEY_ID:KEY_SECRET: ")
    command.upgrade(Config(str(ROOT / "alembic.ini")), "head")
    credential_id = asyncio.run(
        provision(
            args.workspace_id,
            api_key,
            currency=args.settlement_currency,
            exchange_rate=rate,
            pricing_version=args.pricing_version,
        )
    )
    del api_key
    grants = json.loads(os.environ.get("XINGJING_M06_NATIVE_CREDENTIAL_GRANTS", "{}"))
    grants[args.workspace_id] = list(
        dict.fromkeys(
            [
                *grants.get(args.workspace_id, []),
                f"secret://provider-credential/{credential_id}",
            ]
        )
    )
    rates = json.loads(os.environ.get("XINGJING_M06_HIGGSFIELD_EXCHANGE_RATES", "{}"))
    rates[args.pricing_version] = str(rate)
    for key, value in {
        "XINGJING_M06_HIGGSFIELD_EXCHANGE_RATES": json.dumps(rates, separators=(",", ":")),
        "XINGJING_M06_NATIVE_CREDENTIAL_GRANTS": json.dumps(grants, separators=(",", ":")),
        "XINGJING_M06_HIGGSFIELD_ENABLED": "true",
    }.items():
        target = ROOT / (".env" if key in dotenv_values(ROOT / ".env") else ".env.local")
        set_key(target, key, value, encoding="utf-8")
    print("Higgsfield credentials encrypted; two video models enabled. Restart the managed backend.")


if __name__ == "__main__":
    main()
