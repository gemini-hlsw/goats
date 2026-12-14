"""Tests for `goats_tom.views.tasks`."""

import datetime

import pytest
from django.urls import reverse
from django.utils import timezone

from goats_tom.models import Download
from goats_tom.tests.factories import DownloadFactory, UserFactory


@pytest.fixture
def user():
    return UserFactory()


@pytest.fixture
def logged_client(client, user):
    client.force_login(user)
    return client


def get_tasks(client, *unique_ids):
    response = client.get(reverse("ongoing_tasks"), {"unique_id": list(unique_ids)})
    assert response.status_code == 200
    return response.json()


@pytest.mark.django_db
def test_anonymous_is_redirected_to_login(client):
    response = client.get(reverse("ongoing_tasks"))

    assert response.status_code == 302
    assert "login" in response.url


@pytest.mark.django_db
def test_returns_only_own_running_downloads(logged_client, user):
    mine = DownloadFactory(user=user)
    DownloadFactory()

    assert [t["unique_id"] for t in get_tasks(logged_client)] == [mine.unique_id]


@pytest.mark.django_db
def test_finished_downloads_need_to_be_requested(logged_client, user):
    finished = DownloadFactory(user=user, done=True, status="Completed")

    assert get_tasks(logged_client) == []
    assert [t["unique_id"] for t in get_tasks(logged_client, finished.unique_id)] == [
        finished.unique_id
    ]


@pytest.mark.django_db
def test_requested_download_of_another_user_is_not_returned(logged_client):
    other = DownloadFactory(done=True, status="Completed")

    assert get_tasks(logged_client, other.unique_id) == []


@pytest.mark.django_db
def test_item_has_the_websocket_message_shape(logged_client, user):
    download = DownloadFactory(
        user=user,
        observation_id="GN-2024A-Q-5",
        status="Failed",
        step="Failed.",
        message="boom",
        downloaded_bytes=2048,
        done=True,
        error=True,
    )

    assert get_tasks(logged_client, download.unique_id) == [
        {
            "unique_id": download.unique_id,
            "label": "GN-2024A-Q-5",
            "message": "boom",
            "status": "Failed.",
            "downloaded_bytes": "2 KB",
            "done": True,
            "error": True,
        }
    ]


@pytest.mark.django_db
def test_running_item_shows_its_step(logged_client, user):
    DownloadFactory(user=user, step="Unbundling GHOST data...")

    [item] = get_tasks(logged_client)

    assert item["status"] == "Unbundling GHOST data..."
    assert item["downloaded_bytes"] == ""


@pytest.mark.django_db
def test_ordered_by_start_time(logged_client, user):
    now = timezone.now()
    newer = DownloadFactory(user=user)
    older = DownloadFactory(user=user)
    # start_time is auto_now_add, so set it after creation.
    Download.objects.filter(pk=newer.pk).update(start_time=now)
    Download.objects.filter(pk=older.pk).update(
        start_time=now - datetime.timedelta(hours=1)
    )

    assert [t["unique_id"] for t in get_tasks(logged_client)] == [
        older.unique_id,
        newer.unique_id,
    ]
