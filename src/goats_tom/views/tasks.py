__all__ = ["ongoing_tasks"]
from django.contrib.auth.decorators import login_required
from django.http import (
    HttpRequest,
    JsonResponse,
)

from goats_tom.models import Download


@login_required
def ongoing_tasks(request: HttpRequest) -> JsonResponse:
    """Provide a JSON response with the signed-in user's ongoing downloads.

    Parameters
    ----------
    request : `HttpRequest`
        The HTTP request object.

    Returns
    -------
    `JsonResponse`
        A list of the user's downloads not marked as done.

    """
    tasks = list(
        Download.objects.filter(done=False, user=request.user).values(
            "unique_id", "observation_id"
        ),
    )
    return JsonResponse(tasks, safe=False)
