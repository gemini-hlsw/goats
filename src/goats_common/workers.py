"""Values the GOATS command line and the background workers share."""

__all__ = ["WORKERS_STARTED_AT_ENV"]

WORKERS_STARTED_AT_ENV = "GOATS_WORKERS_STARTED_AT"
"""Environment variable with the epoch seconds at which the workers were launched."""
