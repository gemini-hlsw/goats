__all__ = ["ongoing_tasks"]
from django.contrib.auth.decorators import login_required
from django.db.models import Q
from django.http import (
    HttpRequest,
    JsonResponse,
)

from goats_tom.models import Download
from goats_tom.realtime import DownloadState


@login_required
def ongoing_tasks(request: HttpRequest) -> JsonResponse:
    """List the user's running downloads as the WebSocket download message.

    Downloads whose ``unique_id`` is in the query string are included even when
    finished, so the page learns how the ones it shows as running ended.

    Parameters
    ----------
    request : `HttpRequest`
        The HTTP request, with optional repeated ``unique_id`` parameters.

    Returns
    -------
    `JsonResponse`
        A list of messages, each as `DownloadState.as_message` builds it.

    """
    requested = request.GET.getlist("unique_id")
    downloads = (
        Download.objects.filter(Q(done=False) | Q(unique_id__in=requested))
        .filter(user=request.user)
        .order_by("start_time")
    )
    return JsonResponse(
        [DownloadState.from_download(d).as_message() for d in downloads],
        safe=False,
    )
