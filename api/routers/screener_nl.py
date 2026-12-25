"""POST /api/screener/compile -- plain English to a finished screen (FT-024/030).

404 unless BOTH `SCREENER_NL_COMPILE_ENABLED` and `SCREENER_LOGIC_ENABLED` are
on: the compile's output is a `logic` tree, which the screener refuses while
the logic surface is dark, so a compile door without it would hand the member
a screen they cannot run. Paid (402). Metered per member and per population.
Plain `def`: it blocks on the model, so FastAPI runs it in the threadpool,
bounded by the shared client's timeout with zero SDK retries.
"""
from __future__ import annotations

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user

router = APIRouter()
log = logging.getLogger(__name__)

#: What a member reads when the model provider fails. The exception's class name is an internal
#: detail: it goes to the server log, never into this sentence.
UNAVAILABLE_SENTENCE = "Plain-English screens are unavailable right now. Try again shortly."


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Plain-English screens require a paid plan")
    return user


def _armed() -> None:
    from api.services.screener import logic, nl_compile
    if not (nl_compile.is_enabled() and logic.is_enabled()):
        raise HTTPException(status_code=404, detail="Not Found")


class CompileIn(BaseModel):
    text: str


@router.get("/api/screener/compile", dependencies=[Depends(_armed)])
def compile_available(user: dict = Depends(require_paid)):
    from api.services import daily_counters
    from api.services.screener import nl_compile
    used = int(daily_counters.value(nl_compile._et_day(), nl_compile.SCOPE, str(user["id"])))
    return {"available": True, "used": used, "cap": nl_compile.daily_cap()}


def _metered(uid, ask):
    """One plain-English request on the member's day, then the population's. A refusal and a failure charge nothing."""
    from api.services import ai_population_cap
    from api.services.screener import nl_compile
    if not nl_compile.take(uid):
        raise HTTPException(status_code=429, detail=nl_compile.CAP_SENTENCE)
    refusal = ai_population_cap.admit("screener_nl")
    if refusal:
        nl_compile.give_back(uid)
        raise HTTPException(status_code=429, detail=refusal)
    try:
        return ask()
    except nl_compile.CompileError as e:
        nl_compile.give_back(uid)
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # noqa: BLE001 -- a provider failure is a sentence, not a 500
        nl_compile.give_back(uid)
        log.warning("screener compile: provider failure (%s)", type(e).__name__)
        raise HTTPException(status_code=503, detail=UNAVAILABLE_SENTENCE)


@router.post("/api/screener/compile", dependencies=[Depends(_armed)])
def compile_screen(body: CompileIn, user: dict = Depends(require_paid)):
    from api.services.screener import nl_compile
    return _metered(user["id"], lambda: nl_compile.compile_english(body.text))


class OpenScreen(BaseModel):
    name: str = Field("", max_length=120)
    filters: list[dict] = Field([], max_length=60)
    logic: dict | None = None
    sort: dict | None = None
    rank: dict | None = None
    columns: list[str] | None = Field(None, max_length=60)


class OfferedWidget(BaseModel):
    type: str = Field(..., max_length=40)
    name: str = Field(..., max_length=60)
    about: str = Field("", max_length=240)


class PlannedWidget(BaseModel):
    """A widget of the board plan on show, as the plan itself said it."""
    widget: str = Field(max_length=40)
    fields: list[Annotated[str, Field(max_length=60)]] = Field([], max_length=4)
    measures: list[dict[Annotated[str, Field(max_length=10)], Annotated[str, Field(max_length=60)] | None]] = Field([], max_length=6)
    past_days: int = Field(0, ge=0, le=400)
    changes: bool = False
    of_list: int = Field(1, ge=1, le=3)


class PlannedBoard(BaseModel):
    name: str = Field("", max_length=120)
    widgets: list[PlannedWidget] = Field([], max_length=12)
    #: the lists beside its own, which is `screen`
    more: list[OpenScreen] = Field([], max_length=2)


class CreateIn(BaseModel):
    text: str
    screen: OpenScreen | None = None
    widgets: list[OfferedWidget] = Field([], max_length=60)
    #: the names of the screens the member can open, never their rules
    screens: list[Annotated[str, Field(max_length=120)]] = Field([], max_length=200)
    #: this page can make a whole board (a build from before that says nothing, and is never sent one)
    boards: bool = False
    board: PlannedBoard | None = None


def _boards_armed(user: dict = Depends(require_paid)) -> None:
    # The page's own reading of the flag: while it is `admin`, an admin sees the boards and Create with them.
    from api.routers import auth
    if not auth._screener_flags(is_admin=user.get("role") == "admin")["screener_workspace_enabled"]:
        raise HTTPException(status_code=404, detail="Not Found")


@router.post("/api/screener/create", dependencies=[Depends(_armed), Depends(_boards_armed)])
def create_from_words(body: CreateIn, user: dict = Depends(require_paid)):
    """One sentence -> a plan for the Screener's board (`nl_create`): a screen, columns, a widget, a whole board or a formula. It changes
    nothing; the page shows the plan and the member places it. Spends the same daily allowance as `/compile`."""
    from api.services.screener import nl_create
    return _metered(user["id"], lambda: nl_create.create(
        body.text, screen=body.screen.model_dump() if body.screen else None,
        widgets=[w.model_dump() for w in body.widgets], screens=body.screens, user_id=user["id"],
        boards=body.boards, board=body.board.model_dump() if body.board else None))
