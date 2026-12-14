"""Class that stores and sends the current state of a download task."""

__all__ = ["DownloadState"]

import logging
import uuid
from datetime import datetime

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.utils import timezone

from goats_tom.context.user_context import get_current_user_id
from goats_tom.models import Download

from .groups import UPDATES_PREFIX, user_group

logger = logging.getLogger(__name__)


class DownloadState:
    """Class responsible for managing the state of the download task.

    Updates reach only the user whose download they describe, resolved from the
    task context. Once started, the state is saved in a `Download` row before each
    update is sent, so the page can load it again from the server.
    """

    func_type = "download.message"

    def __init__(self) -> None:
        self.unique_id: str = f"{uuid.uuid4()}"
        self.label: str = ""
        self.status: str = ""
        self.downloaded_bytes: int | None = None
        self.message: str = ""
        self.done: bool = False
        self.error: bool = False
        self.download: Download | None = None

    @classmethod
    def from_download(cls, download: Download) -> "DownloadState":
        """Build the state a `Download` row holds.

        Parameters
        ----------
        download : `Download`
            The saved download.
        """
        state = cls()
        state.unique_id = download.unique_id
        state.label = download.observation_id
        state.status = download.step
        state.downloaded_bytes = download.downloaded_bytes
        state.message = download.message or ""
        state.done = download.done
        state.error = download.error
        state.download = download
        return state

    @classmethod
    def fail_interrupted(cls, started_before: datetime) -> int:
        """Fail the unfinished downloads that started before ``started_before``.

        Parameters
        ----------
        started_before : `datetime`
            Downloads that started earlier cannot be alive any more.

        Returns
        -------
        `int`
            How many downloads were failed.
        """
        interrupted = Download.objects.filter(done=False, start_time__lt=started_before)
        return interrupted.update(
            done=True,
            error=True,
            status="Failed",
            step="Failed.",
            end_time=timezone.now(),
            message="GOATS stopped before the download finished.",
        )

    def start(self, observation_id: str, user_id: int | None) -> Download:
        """Create the `Download` row of this task and announce it.

        Parameters
        ----------
        observation_id : `str`
            The observation the files belong to, also the label.
        user_id : `int | None`
            The user the download belongs to.

        Returns
        -------
        `Download`
            The new row, bound to this state.
        """
        self.download = Download.objects.create(
            observation_id=observation_id,
            status="Running",
            unique_id=self.unique_id,
            user_id=user_id,
        )
        self.update_and_send(label=observation_id, status="Starting...")
        return self.download

    def finish(self, message: str | None = None, error: bool = False) -> None:
        """Finish the `Download` row, if any, and tell the page.

        Parameters
        ----------
        message : `str | None`, optional
            Detail of why the download ended, by default `None`.
        error : `bool`, optional
            Whether the download failed, by default `False`.
        """
        if self.download is not None:
            self.download.finish(message=message, error=error)
        self.update_and_send(
            status="Failed." if error else "Done.",
            message=message or "",
            done=True,
            error=error,
        )

    def update_and_send(
        self,
        label: str | None = None,
        status: str | None = None,
        downloaded_bytes: int | None = None,
        message: str | None = None,
        done: bool | None = None,
        error: bool | None = None,
    ) -> None:
        """Updates part or all of the current state of the download and then
        sends.

        Parameters
        ----------
        label : `str | None`, optional
            The label to display, by default `None`.
        status : `str | None`, optional
            The current status, by default `None`.
        downloaded_bytes : `int | None`, optional
            Total amount of bytes downloaded so far, by default `None`.
        message : `str | None`, optional
            Message describing in detail extra details, by default `None`.
        done : `bool | None`, optional
            Whether the download task is done or not, by default `None`.
        error : `bool | None`, optional
            Whether there was an error in the task, by default `None`.

        """
        if label is not None:
            self.label = label
        if status is not None:
            self.status = status
        if downloaded_bytes is not None:
            self.downloaded_bytes = downloaded_bytes
        if message is not None:
            self.message = message
        if done is not None:
            self.done = done
        if error is not None:
            self.error = error

        if self.download is not None:
            self.download.step = self.status
            self.download.downloaded_bytes = self.downloaded_bytes
            self.download.save(update_fields=["step", "downloaded_bytes"])
        self._send()

    def as_message(self) -> dict:
        """Return the state as the page receives it."""
        return {
            "unique_id": self.unique_id,
            "label": self.label,
            "message": self.message,
            "status": self.status,
            "downloaded_bytes": self.format_bytes(self.downloaded_bytes),
            "done": self.done,
            "error": self.error,
        }

    def _send(self) -> None:
        """Sends a download update over the websocket."""
        group = user_group(UPDATES_PREFIX, get_current_user_id())
        if group is None:
            # Dropped rather than broadcast: better lost than shown to all.
            logger.warning(
                "Dropping download update %r: no user to address it to.", self.label
            )
            return

        channel_layer = get_channel_layer()

        async_to_sync(channel_layer.group_send)(
            group,
            {"type": self.func_type, **self.as_message()},
        )

    @staticmethod
    def format_bytes(downloaded_bytes: int | None = None) -> str:
        """Converts the number of bytes into a more readable format, choosing the
        appropriate unit from bytes, kilobytes (KB), megabytes (MB),
        gigabytes (GB), or terabytes (TB), with a specific number of decimal
        places for each unit.

        Parameters
        ----------
        downloaded_bytes : `int | None`, optional
            The total amount of data in bytes.

        Returns
        -------
        `str`
            A string representation of the data size.

        """
        if downloaded_bytes is None:
            return ""

        # Define thresholds and formatting rules for each unit
        if downloaded_bytes < 1024:  # Bytes
            return f"{downloaded_bytes} B"
        elif downloaded_bytes < 1024**2:  # Kilobytes
            return f"{downloaded_bytes / 1024:.0f} KB"
        elif downloaded_bytes < 1024**3:  # Megabytes
            return f"{downloaded_bytes / 1024**2:.1f} MB"
        elif downloaded_bytes < 1024**4:  # Gigabytes
            return f"{downloaded_bytes / 1024**3:.2f} GB"
        else:  # Terabytes and beyond
            return f"{downloaded_bytes / 1024**4:.3f} TB"
