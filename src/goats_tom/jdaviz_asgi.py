"""ASGI helpers that mount the embedded jdaviz Solara app under ``/jdaviz``.

See :mod:`goats_tom.jdaviz_app` for the Solara component. :func:`init_solara`
imports and initializes Solara as early as possible, and :func:`mount_jdaviz`
wraps the GOATS Channels application so that requests under the ``/jdaviz``
prefix (both HTTP and their websocket connections) are dispatched to Solara --
every one of them gated behind an authenticated Django user -- while everything
else continues to the Channels router unchanged. If the jdaviz/Solara stack cannot
be imported, GOATS still boots and only the ``/jdaviz`` viewer is disabled.
"""

from __future__ import annotations

import http.cookies
import logging
import os
import threading
from typing import Any, Awaitable, Callable, MutableMapping
from urllib.parse import parse_qs, urlencode

__all__ = ["JDAVIZ_PREFIX", "init_solara", "mount_jdaviz", "user_for_session_key"]

logger = logging.getLogger(__name__)

#: URL prefix the embedded jdaviz viewer is served under.
JDAVIZ_PREFIX = "/jdaviz"

#: Solara's frontend (in jupyter-extension mode) probes readiness at
#: ``<prefix>/solara/readyz``, but the mounted Starlette app serves it at
#: ``<prefix>/readyz``; we rewrite the former to the latter to avoid a benign 404.
READYZ_PROBE_PATH = JDAVIZ_PREFIX + "/solara/readyz"
READYZ_TARGET_PATH = JDAVIZ_PREFIX + "/readyz"

#: Query parameter carrying the DataProduct primary key (``/jdaviz/?dataproduct=<pk>``).
DATAPRODUCT_PARAM = "dataproduct"

#: Dotted path of the Solara component module Solara serves (the ``SOLARA_APP``).
SOLARA_APP_MODULE = "goats_tom.jdaviz_app"

#: How long Solara keeps a disconnected viewer kernel before culling it.
KERNEL_CULL_TIMEOUT = "3h"

#: Max websocket message size (bytes) for the dev server's daphne transport.
#: daphne defaults to 1 MiB per message; the embedded jdaviz kernel streams much
#: larger binary widget state (a 2D spectrum, a long 1D, bqplot marks), which
#: trips daphne's ``PayloadExceededError`` and closes the kernel socket mid-load
#: (the viewer then reconnects in a loop). Raised in :func:`init_solara`.
WEBSOCKET_MAX_MESSAGE_SIZE = 64 * 1024 * 1024

#: Third-party loggers (the jdaviz/glue/solara stack) raised to WARNING so their
#: INFO chatter -- glue hub "Subscribing"/"Broadcasting", settings loading,
#: Solara "Executing ..." -- stays out of the GOATS server logs.
NOISY_LOGGERS = ("glue", "solara")

# ASGI typing aliases (kept lightweight to avoid a Starlette typing dependency).
Scope = MutableMapping[str, Any]
ASGIApp = Callable[[Scope, Callable, Callable], Awaitable[None]]

# Cache for the one-time Solara initialization: ``tried`` guards re-attempts,
# ``app`` is the Solara ASGI app or ``None`` when the stack is unavailable.
_state: dict[str, Any] = {}
_init_lock = threading.Lock()


def _quiet_jdaviz_logging() -> None:
    """Raise the jdaviz/glue/solara stack loggers to WARNING to cut log noise."""
    for name in NOISY_LOGGERS:
        logging.getLogger(name).setLevel(logging.WARNING)


def _raise_daphne_ws_message_limit() -> None:
    """Raise daphne's per-message websocket size cap for the embedded viewer.

    daphne's ``runserver`` hardcodes ``Server(...)`` with a 1 MiB
    ``websocket_max_message_size`` and exposes no flag to change it, so the jdaviz
    kernel's larger binary messages get the socket closed mid-load. We patch
    ``daphne.server.Server.__init__`` in place to default the message and frame
    sizes to :data:`WEBSOCKET_MAX_MESSAGE_SIZE`. Patching the class (rather than
    the runserver's ``server_cls``, which daphne resolves before our ASGI module
    is imported) is what actually takes effect at ``Server`` construction time.
    Best-effort: if daphne is absent or its internals differ, GOATS still boots
    (the viewer may then hit the old cap).
    """
    try:
        import daphne.server  # noqa: PLC0415
    except Exception:
        return
    server_cls = daphne.server.Server
    if getattr(server_cls, "_goats_ws_limit_patched", False):
        return
    original_init = server_cls.__init__

    def _init(self: Any, *args: Any, **kwargs: Any) -> None:
        kwargs.setdefault("websocket_max_message_size", WEBSOCKET_MAX_MESSAGE_SIZE)
        kwargs.setdefault("websocket_max_frame_size", WEBSOCKET_MAX_MESSAGE_SIZE)
        original_init(self, *args, **kwargs)

    server_cls.__init__ = _init
    server_cls._goats_ws_limit_patched = True
    logger.debug(
        "Raised daphne websocket message limit to %d bytes for %s.",
        WEBSOCKET_MAX_MESSAGE_SIZE,
        JDAVIZ_PREFIX,
    )


def init_solara() -> ASGIApp | None:
    """Import and initialize the embedded Solara stack, returning its ASGI app.

    Call this at the very top of the ASGI module, *before* the Django, Channels
    and GOATS imports. Importing Solara runs reacton's display patching, which
    constructs an IPython ``InteractiveShell``. Doing that first -- at process
    start, in a clean single-threaded context, before any other IPython
    machinery is imported -- avoids an intermittent race that crashes with
    ``module 'IPython' has no attribute 'core'`` (reacton reads ``IPython.core``
    while it is still mid-import elsewhere). Idempotent and thread-safe.

    Returns
    -------
    ASGIApp or None
        The Solara Starlette ASGI application, or ``None`` if the jdaviz/Solara
        stack could not be imported (so GOATS can boot without the viewer).
    """
    if _state.get("tried"):
        return _state.get("app")
    with _init_lock:
        if not _state.get("tried"):
            app = None
            try:
                # Quiet the noisy stack loggers before anything imports glue/jdaviz.
                _quiet_jdaviz_logging()
                os.environ.setdefault("SOLARA_APP", SOLARA_APP_MODULE)
                os.environ.setdefault("SOLARA_ROOT_PATH", JDAVIZ_PREFIX)
                # Solara keeps a disconnected kernel alive for 24h by default,
                # which suits notebooks but not this viewer: every "Analyze"
                # opens a fresh kernel holding a full jdaviz app (tens of MB).
                # Long enough to survive a reload or a brief network drop.
                os.environ.setdefault("SOLARA_KERNEL_CULL_TIMEOUT", KERNEL_CULL_TIMEOUT)
                # Serve front-end assets locally (proxied) instead of from a
                # public CDN so the viewer works offline and asset URLs stay
                # under /jdaviz.
                os.environ.setdefault("SOLARA_ASSETS_PROXY", "True")
                # Imported here, not at module top, on purpose: this must run
                # before any other IPython machinery so reacton's display
                # patching wins the race (see the docstring). IPython.core.hooks
                # is forced first so the attribute exists before reacton reads it.
                import IPython.core.hooks  # noqa: PLC0415, F401
                import solara.server.starlette  # noqa: PLC0415

                app = solara.server.starlette.app
                # The viewer is available, so make daphne's websocket able to
                # carry the kernel's large binary messages (see the function).
                _raise_daphne_ws_message_limit()
                logger.debug("Initialized embedded Solara stack at %s", JDAVIZ_PREFIX)
            except Exception:
                logger.exception(
                    "Embedded jdaviz/Solara stack unavailable; the /jdaviz viewer "
                    "is disabled (GOATS continues to run normally)."
                )
                app = None
            _state["app"] = app
            _state["tried"] = True
    return _state.get("app")


def _session_key_from_scope(scope: Scope) -> str | None:
    """Return the Django session key from the request cookies, if present."""
    from django.conf import settings  # noqa: PLC0415

    headers = dict(scope.get("headers") or [])
    cookie_header = headers.get(b"cookie", b"").decode("latin-1")
    if not cookie_header:
        return None
    jar = http.cookies.SimpleCookie()
    try:
        jar.load(cookie_header)
    except http.cookies.CookieError:
        return None
    morsel = jar.get(settings.SESSION_COOKIE_NAME)
    return morsel.value if morsel else None


def user_for_session_key(session_key: str | None) -> Any:
    """Return the Django user for ``session_key``, checked as Django does.

    Uses :func:`django.contrib.auth.get_user`, the function behind
    ``AuthenticationMiddleware``, so inactive users and sessions invalidated by
    a password change resolve to anonymous.

    Parameters
    ----------
    session_key : str or None
        The Django session key from the session cookie.

    Returns
    -------
    django.contrib.auth.models.AbstractBaseUser or AnonymousUser
        The user, or ``AnonymousUser`` if the key is missing or not valid.
    """
    from importlib import import_module  # noqa: PLC0415
    from types import SimpleNamespace  # noqa: PLC0415

    from django.conf import settings  # noqa: PLC0415
    from django.contrib.auth import get_user  # noqa: PLC0415
    from django.contrib.auth.models import AnonymousUser  # noqa: PLC0415

    if not session_key:
        return AnonymousUser()
    engine = import_module(settings.SESSION_ENGINE)
    request = SimpleNamespace(session=engine.SessionStore(session_key))
    return get_user(request)


async def _scope_user(scope: Scope) -> Any:
    """Return the Django user of the request, or ``None`` if there is none."""
    from asgiref.sync import sync_to_async  # noqa: PLC0415

    session_key = _session_key_from_scope(scope)
    if not session_key:
        return None
    try:
        return await sync_to_async(user_for_session_key)(session_key)
    except Exception:
        logger.exception("Session lookup failed for a /jdaviz request")
        return None


async def _is_authenticated(scope: Scope) -> bool:
    """Return whether the request carries a session of an active Django user."""
    user = await _scope_user(scope)
    return bool(user is not None and user.is_authenticated)


async def _can_view_requested_product(scope: Scope, user: Any) -> bool:
    """Return whether ``user`` may open the data product named in the query.

    A request without the ``dataproduct`` parameter is allowed (Solara shows its
    own "no data product" notice).
    """
    from asgiref.sync import sync_to_async  # noqa: PLC0415

    query = scope.get("query_string", b"").decode("latin-1")
    values = parse_qs(query).get(DATAPRODUCT_PARAM)
    if not values or not values[0]:
        return True
    from goats_tom.visibility import can_view_dataproduct  # noqa: PLC0415

    try:
        return await sync_to_async(can_view_dataproduct)(user, values[0])
    except Exception:
        logger.exception("Data product check failed for a /jdaviz request")
        return False


async def _redirect_to_login(scope: Scope, send: Callable) -> None:
    """Redirect (302) to the GOATS login page, returning to this URL afterwards."""
    from django.conf import settings  # noqa: PLC0415
    from django.contrib.auth import REDIRECT_FIELD_NAME  # noqa: PLC0415
    from django.shortcuts import resolve_url  # noqa: PLC0415

    target = scope.get("path", "")
    query = scope.get("query_string", b"").decode("latin-1")
    if query:
        target += "?" + query
    location = (
        f"{resolve_url(settings.LOGIN_URL)}?{urlencode({REDIRECT_FIELD_NAME: target})}"
    )
    await send(
        {
            "type": "http.response.start",
            "status": 302,
            "headers": [(b"location", location.encode("latin-1"))],
        }
    )
    await send({"type": "http.response.body", "body": b""})


async def _deny(scope_type: str, receive: Callable, send: Callable) -> None:
    """Reject an unauthenticated non-page ``/jdaviz`` request (403 / ws close)."""
    if scope_type == "websocket":
        await receive()  # consume websocket.connect before closing
        await send({"type": "websocket.close", "code": 4403})
        return
    await send(
        {
            "type": "http.response.start",
            "status": 403,
            "headers": [(b"content-type", b"text/plain; charset=utf-8")],
        }
    )
    await send({"type": "http.response.body", "body": b"Forbidden: please log in."})


def mount_jdaviz(channels_app: ASGIApp) -> ASGIApp:
    """Wrap ``channels_app`` so ``/jdaviz`` is served by Solara.

    Every request under ``/jdaviz`` needs a logged-in user. Anonymous requests
    to the viewer page are redirected to the login page, and a page request for
    a data product the user cannot see goes to ``channels_app`` (GOATS's 404).
    Other anonymous requests get a 403, or a websocket close.

    Parameters
    ----------
    channels_app : ASGIApp
        The GOATS Channels ``ProtocolTypeRouter`` application.

    Returns
    -------
    ASGIApp
        The ASGI callable to expose as the module-level ``application``. If the
        jdaviz/Solara stack is unavailable, ``channels_app`` is returned
        unchanged so GOATS still serves everything except ``/jdaviz``.
    """
    solara_app = init_solara()
    if solara_app is None:
        logger.warning("Serving GOATS without the embedded /jdaviz viewer.")
        return channels_app
    logger.info(
        "Embedded jdaviz viewer mounted at %s (http+ws -> Solara, auth required).",
        JDAVIZ_PREFIX,
    )

    def _with_root_path(scope: Scope) -> Scope:
        """Return a scope copy declaring ``JDAVIZ_PREFIX`` as the ASGI root_path.

        ``scope["path"]`` is left intact (the full ``/jdaviz/...`` path) and only
        ``root_path`` is set. Starlette's routing strips ``root_path`` from the
        path itself (``get_route_path``), and Solara's ``Mount`` handlers then
        receive the correct sub-path. Stripping the prefix ourselves breaks that
        and makes the CDN proxy build malformed asset URLs.
        """
        new_scope = dict(scope)
        new_scope["root_path"] = JDAVIZ_PREFIX
        return new_scope

    async def application(scope: Scope, receive: Callable, send: Callable) -> None:
        scope_type = scope["type"]
        if scope_type in ("http", "websocket"):
            path = scope.get("path", "")
            if path == JDAVIZ_PREFIX or path.startswith(JDAVIZ_PREFIX + "/"):
                if scope_type == "http" and path in (
                    JDAVIZ_PREFIX,
                    JDAVIZ_PREFIX + "/",
                ):
                    user = await _scope_user(scope)
                    if user is None or not user.is_authenticated:
                        await _redirect_to_login(scope, send)
                        return
                    if not await _can_view_requested_product(scope, user):
                        await channels_app(scope, receive, send)
                        return
                elif not await _is_authenticated(scope):
                    await _deny(scope_type, receive, send)
                    return
                forward_scope = _with_root_path(scope)
                if path == READYZ_PROBE_PATH:
                    forward_scope["path"] = READYZ_TARGET_PATH
                    forward_scope["raw_path"] = READYZ_TARGET_PATH.encode()
                await solara_app(forward_scope, receive, send)
                return
        await channels_app(scope, receive, send)

    return application
