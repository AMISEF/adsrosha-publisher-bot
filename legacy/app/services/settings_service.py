"""Read and change platform settings across the three layers."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import and_, delete, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import settings_registry as sr
from app.core.adtypes import AD_TYPES
from app.db.models import AuditLog, Campaign, SettingValue


@dataclass
class Effective:
    defn: sr.SettingDef
    value: Any
    source: str  # campaign | adtype | global | default
    own_value_set: bool  # set at the scope being viewed

    @property
    def display(self) -> str:
        return sr.format_value(self.defn, self.value)

    @property
    def unset(self) -> bool:
        return sr.is_unset(self.defn, self.value)


def _scope_id(scope: str, scope_id: str | int | None) -> str:
    return "" if scope == sr.GLOBAL else str(scope_id)


async def get_campaign(session: AsyncSession, campaign_id: int) -> Campaign | None:
    return await session.get(Campaign, campaign_id)


async def _load(session: AsyncSession, ad_type: str | None, campaign_id: int | None) -> dict[tuple[str, str], Any]:
    conds = [and_(SettingValue.scope == sr.GLOBAL, SettingValue.scope_id == "")]
    if ad_type:
        conds.append(and_(SettingValue.scope == sr.ADTYPE, SettingValue.scope_id == ad_type))
    if campaign_id is not None:
        conds.append(and_(SettingValue.scope == sr.CAMPAIGN, SettingValue.scope_id == str(campaign_id)))
    rows = (await session.execute(select(SettingValue).where(or_(*conds)))).scalars().all()
    return {(r.scope, r.key): r.value for r in rows}


async def effective_all(
    session: AsyncSession, scope: str, *, ad_type: str | None = None, campaign_id: int | None = None
) -> list[Effective]:
    """Every setting visible at a scope, with the value that actually applies and where it comes from."""
    if scope == sr.CAMPAIGN and campaign_id is not None and ad_type is None:
        campaign = await get_campaign(session, campaign_id)
        ad_type = campaign.ad_type if campaign else None
    layers = await _load(session, ad_type, campaign_id if scope == sr.CAMPAIGN else None)
    result = []
    for defn in sr.keys_for_scope(scope, ad_type):
        value, source = sr.resolve(
            defn,
            global_value=layers.get((sr.GLOBAL, defn.key), sr.MISSING),
            adtype_value=layers.get((sr.ADTYPE, defn.key), sr.MISSING) if scope != sr.GLOBAL else sr.MISSING,
            campaign_value=layers.get((sr.CAMPAIGN, defn.key), sr.MISSING) if scope == sr.CAMPAIGN else sr.MISSING,
        )
        result.append(Effective(defn, value, source, own_value_set=(scope, defn.key) in layers))
    return result


async def get(session: AsyncSession, key: str, *, ad_type: str | None = None, campaign_id: int | None = None) -> Any:
    """The value that applies for a key (campaign > ad type > global > default)."""
    defn = sr.get_def(key)
    if campaign_id is not None and ad_type is None:
        campaign = await get_campaign(session, campaign_id)
        ad_type = campaign.ad_type if campaign else None
    layers = await _load(session, ad_type, campaign_id)
    value, _ = sr.resolve(
        defn,
        global_value=layers.get((sr.GLOBAL, key), sr.MISSING),
        adtype_value=layers.get((sr.ADTYPE, key), sr.MISSING),
        campaign_value=layers.get((sr.CAMPAIGN, key), sr.MISSING),
    )
    return value


def _check_scope(defn: sr.SettingDef, scope: str, ad_type: str | None) -> None:
    if scope not in defn.scopes:
        raise sr.SettingError("این تنظیم در این سطح قابل تغییر نیست")
    if scope != sr.GLOBAL and not defn.applies(ad_type):
        raise sr.SettingError("این تنظیم برای این نوع تبلیغ کاربرد نداره")


async def _resolve_scope_adtype(session: AsyncSession, scope: str, scope_id: str | int | None) -> str | None:
    if scope == sr.ADTYPE:
        if scope_id not in AD_TYPES:
            raise sr.SettingError("نوع تبلیغ ناشناخته")
        return str(scope_id)
    if scope == sr.CAMPAIGN:
        campaign = await get_campaign(session, int(scope_id))  # type: ignore[arg-type]
        if campaign is None:
            raise sr.SettingError("کمپین پیدا نشد")
        return campaign.ad_type
    return None


async def set_value(
    session: AsyncSession, *, scope: str, scope_id: str | int | None, key: str, raw: str, actor_tg_id: int
) -> Any:
    """Parse admin input, store it at the scope, and log the change. Commits."""
    defn = sr.get_def(key)
    ad_type = await _resolve_scope_adtype(session, scope, scope_id)
    _check_scope(defn, scope, ad_type)
    tiers = await get(session, "publisher.tiers") if "publisher.tiers" in sr.BY_KEY else None
    value = sr.parse_value(defn, raw, tiers=tiers)
    sid = _scope_id(scope, scope_id)

    old = (
        await session.execute(
            select(SettingValue.value).where(
                SettingValue.scope == scope, SettingValue.scope_id == sid, SettingValue.key == key
            )
        )
    ).scalar_one_or_none()
    stmt = pg_insert(SettingValue).values(scope=scope, scope_id=sid, key=key, value=value, updated_by=actor_tg_id)
    await session.execute(
        stmt.on_conflict_do_update(
            constraint="uq_setting_scope_key",
            set_={"value": stmt.excluded["value"], "updated_by": actor_tg_id},
        )
    )
    session.add(
        AuditLog(
            actor_tg_id=actor_tg_id,
            action="setting_set",
            target=f"{scope}:{sid}:{key}",
            before={"value": old},
            after={"value": value},
        )
    )
    await session.commit()
    return value


async def clear_value(session: AsyncSession, *, scope: str, scope_id: str | int | None, key: str, actor_tg_id: int) -> None:
    """Remove the override at this scope so the value falls back to the layer above. Commits."""
    sid = _scope_id(scope, scope_id)
    cond = (SettingValue.scope == scope, SettingValue.scope_id == sid, SettingValue.key == key)
    old = (await session.execute(select(SettingValue.value).where(*cond))).scalar_one_or_none()
    await session.execute(delete(SettingValue).where(*cond))
    session.add(
        AuditLog(actor_tg_id=actor_tg_id, action="setting_clear", target=f"{scope}:{sid}:{key}", before={"value": old})
    )
    await session.commit()
