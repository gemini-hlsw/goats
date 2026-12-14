"""Tests for `goats_tom.views.tasks`."""

import pytest
from django.urls import reverse

from goats_tom.tests.factories import DownloadFactory, UserFactory


@pytest.fixture
def user():
    return UserFactory()


@pytest.fixture
def logged_client(client, user):
    client.force_login(user)
    return client


def get_tasks(client):
    response = client.get(reverse("ongoing_tasks"))
    assert response.status_code == 200
    return response.json()


@pytest.mark.django_db
def test_anonymous_is_redirected_to_login(client):
    response = client.get(reverse("ongoing_tasks"))

    assert response.status_code == 302
    assert "login" in response.url


@pytest.mark.django_db
def test_returns_only_own_unfinished_downloads(logged_client, user):
    mine = DownloadFactory(user=user)
    DownloadFactory()

    assert [t["unique_id"] for t in get_tasks(logged_client)] == [mine.unique_id]


@pytest.mark.django_db
def test_finished_downloads_are_excluded(logged_client, user):
    DownloadFactory(user=user, done=True, status="Completed")

    assert get_tasks(logged_client) == []


@pytest.mark.django_db
def test_item_has_unique_id_and_observation_id(logged_client, user):
    download = DownloadFactory(user=user, observation_id="GN-2024A-Q-5")

    assert get_tasks(logged_client) == [
        {"unique_id": download.unique_id, "observation_id": "GN-2024A-Q-5"}
    ]
