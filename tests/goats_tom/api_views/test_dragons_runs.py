"""Test module for a DRAGONS run."""

import tempfile
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
from astrodata import AstroDataError
from astropy.io import fits
from django.test import override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIRequestFactory, APITestCase, force_authenticate
from tom_observations.tests.factories import ObservingRecordFactory
from tom_targets.tests.factories import SiderealTargetFactory

from goats_tom.api_views import DRAGONSRunsViewSet
from goats_tom.models import DRAGONSFile, DRAGONSRun
from goats_tom.tests.factories import DataProductFactory, DRAGONSRunFactory, UserFactory


class TestDRAGONSRunViewSet(APITestCase):
    """Class to test the `DRAGONSRun` API View."""

    @classmethod
    def setUpTestData(cls):
        cls.factory = APIRequestFactory()
        cls.user = UserFactory()
        cls.list_view = DRAGONSRunsViewSet.as_view({"get": "list", "post": "create"})
        cls.detail_view = DRAGONSRunsViewSet.as_view(
            {"get": "retrieve", "delete": "destroy"},
        )

    def authenticate(self, request):
        """Helper method to authenticate requests."""
        force_authenticate(request, user=self.user)

    def test_list_runs(self):
        """Test listing all DRAGONS runs."""
        DRAGONSRunFactory.create_batch(3)

        request = self.factory.get(reverse("dragonsruns-list"))
        self.authenticate(request)

        response = self.list_view(request)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data.get("results")), 3)

    def test_list_runs_newest_first(self):
        """Test the run list defaults to newest first."""
        older, newer = DRAGONSRunFactory.create_batch(2)
        DRAGONSRun.objects.filter(pk=older.pk).update(
            created=datetime(2020, 1, 1, tzinfo=timezone.utc)
        )

        request = self.factory.get(reverse("dragonsruns-list"))
        self.authenticate(request)

        response = self.list_view(request)

        self.assertEqual(
            [run["id"] for run in response.data["results"]], [newer.pk, older.pk]
        )

    def test_retrieve_run(self):
        """Test retrieving a single DRAGONS run."""
        dragons_run = DRAGONSRunFactory()

        request = self.factory.get(reverse("dragonsruns-detail", args=[dragons_run.id]))
        self.authenticate(request)

        response = self.detail_view(request, pk=dragons_run.id)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["run_id"], dragons_run.run_id)

    def test_delete_run(self):
        """Test deleting a DRAGONS run."""
        dragons_run = DRAGONSRunFactory()

        request = self.factory.delete(
            reverse("dragonsruns-detail", args=[dragons_run.id]),
        )
        self.authenticate(request)

        response = self.detail_view(request, pk=dragons_run.id)

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(DRAGONSRun.objects.count(), 0)

    def test_filter_by_observation_record(self):
        """Test filtering DRAGONS runs by observation record."""
        target = SiderealTargetFactory.create()
        observation_record = ObservingRecordFactory.create(target_id=target.id)
        DRAGONSRunFactory.create_batch(2, observation_record=observation_record)
        DRAGONSRunFactory.create_batch(3)

        request = self.factory.get(
            reverse("dragonsruns-list"),
            {"observation_record": observation_record.pk},
        )
        self.authenticate(request)

        response = self.list_view(request)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data.get("results")), 2)

    def test_invalid_create_run(self):
        """Test creating a DRAGONS run with invalid data."""
        data = {
            "observation_record": None,
            "run_id": "test-run",
            "config_filename": "test-config",
            "output_directory": "output",
            "cal_manager_filename": "test-cal-manager.db",
            "log_filename": "test-log.log",
        }

        request = self.factory.post(reverse("dragonsruns-list"), data, format="json")
        self.authenticate(request)

        response = self.list_view(request)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_authentication_required(self):
        """Test that authentication is required to access the view."""
        request = self.factory.get(reverse("dragonsruns-list"))

        response = self.list_view(request)

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    @patch.object(DRAGONSRun._meta.get_field("version"), "default", lambda: "0.0.0")
    @patch("goats_tom.api_views.dragons_runs.DRAGONSRunsViewSet._initialize")
    def test_perform_create_success(self, mock_initialize):
        """Test successful creation of a DRAGONS run."""
        target = SiderealTargetFactory.create()
        observation_record = ObservingRecordFactory.create(target_id=target.id)
        DataProductFactory.create(observation_record=observation_record)
        data = {
            "observation_record": observation_record.id,
            "run_id": "test-run",
            "config_filename": "test-config",
            "output_directory": "output",
            "cal_manager_filename": "test-cal-manager.db",
            "log_filename": "test-log.log",
        }

        request = self.factory.post(reverse("dragonsruns-list"), data, format="json")
        self.authenticate(request)

        response = self.list_view(request)

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(DRAGONSRun.objects.count(), 1)
        self.assertEqual(DRAGONSRun.objects.get().run_id, "test-run")
        self.assertEqual(response.data["skipped_files"], [])
        mock_initialize.assert_called_once()

    @patch.object(DRAGONSRun._meta.get_field("version"), "default", lambda: "0.0.0")
    @patch("goats_tom.api_views.dragons_runs.DRAGONSRunsViewSet._initialize")
    def test_perform_create_success_reports_skipped_files(self, mock_initialize):
        """Test the 201 body lists the files skipped during initialization."""
        skipped = {"file": "bad.fits", "reason": "cannot be read as Gemini data"}
        mock_initialize.side_effect = lambda run, skipped_files: skipped_files.append(
            skipped
        )
        target = SiderealTargetFactory.create()
        observation_record = ObservingRecordFactory.create(target_id=target.id)
        DataProductFactory.create(observation_record=observation_record)
        data = {
            "observation_record": observation_record.id,
            "run_id": "test-run",
            "config_filename": "test-config",
            "output_directory": "output",
            "cal_manager_filename": "test-cal-manager.db",
            "log_filename": "test-log.log",
        }

        request = self.factory.post(reverse("dragonsruns-list"), data, format="json")
        self.authenticate(request)

        response = self.list_view(request)

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["skipped_files"], [skipped])

    @patch.object(DRAGONSRun._meta.get_field("version"), "default", lambda: "0.0.0")
    @patch("goats_tom.api_views.dragons_runs.DRAGONSRunsViewSet._initialize")
    def test_perform_create_failure(self, mock_initialize):
        """Test failure during creation of a DRAGONS run."""
        mock_initialize.side_effect = Exception("Initialization failed")
        target = SiderealTargetFactory.create()
        observation_record = ObservingRecordFactory.create(target_id=target.id)
        DataProductFactory.create(observation_record=observation_record)
        data = {
            "observation_record": observation_record.id,
            "run_id": "test-run",
            "config_filename": "test-config",
            "output_directory": "output",
            "cal_manager_filename": "test-cal-manager.db",
            "log_filename": "test-log.log",
        }

        request = self.factory.post(reverse("dragonsruns-list"), data, format="json")
        self.authenticate(request)

        response = self.list_view(request)

        self.assertEqual(response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.assertEqual(
            response.data, {"detail": "Initialization failed", "skipped_files": []}
        )
        self.assertEqual(DRAGONSRun.objects.count(), 0)

    @patch.object(DRAGONSRun._meta.get_field("version"), "default", lambda: "0.0.0")
    @patch("goats_tom.api_views.dragons_runs.DRAGONSRunsViewSet._initialize")
    def test_perform_create_failure_reports_skipped_files(self, mock_initialize):
        """Test the 500 body lists the files skipped before the failure."""
        skipped = {"file": "bad.fits", "reason": "no longer on disk"}

        def fail(run, skipped_files):
            skipped_files.append(skipped)
            raise RuntimeError(
                "No files in this observation are compatible with DRAGONS."
            )

        mock_initialize.side_effect = fail
        target = SiderealTargetFactory.create()
        observation_record = ObservingRecordFactory.create(target_id=target.id)
        DataProductFactory.create(observation_record=observation_record)
        data = {
            "observation_record": observation_record.id,
            "run_id": "test-run",
            "config_filename": "test-config",
            "output_directory": "output",
            "cal_manager_filename": "test-cal-manager.db",
            "log_filename": "test-log.log",
        }

        request = self.factory.post(reverse("dragonsruns-list"), data, format="json")
        self.authenticate(request)

        response = self.list_view(request)

        self.assertEqual(response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.assertEqual(
            response.data,
            {
                "detail": "No files in this observation are compatible with DRAGONS.",
                "skipped_files": [skipped],
            },
        )
        self.assertEqual(DRAGONSRun.objects.count(), 0)

    @patch("goats_tom.api_views.dragons_runs.DataProduct.objects.filter")
    def test_initialize_no_processible_files(self, mock_data_products):
        """Test initialization failure when no processible files are found."""
        dragons_run = DRAGONSRunFactory()
        mock_data_products.return_value = []

        viewset = DRAGONSRunsViewSet()

        with self.assertRaises(RuntimeError) as context:
            viewset._initialize(dragons_run, [])

        self.assertEqual(
            str(context.exception),
            "No files in this observation are compatible with DRAGONS.",
        )

    def test_initialize_skips_unreadable_files(self):
        """Test unreadable files are skipped with a warning, not a crash."""
        with tempfile.TemporaryDirectory() as tmpdir:
            with override_settings(MEDIA_ROOT=Path(tmpdir)):
                target = SiderealTargetFactory.create()
                observation_record = ObservingRecordFactory.create(target_id=target.id)
                text_product = DataProductFactory.create(
                    observation_record=observation_record, target=target
                )
                missing_product = DataProductFactory.create(
                    observation_record=observation_record, target=target
                )
                missing_product.data.name = "missing/not_here.fits"
                missing_product.save()
                fits_product = DataProductFactory.create(
                    observation_record=observation_record, target=target
                )
                fits_path = Path(tmpdir) / "plain.fits"
                fits.PrimaryHDU(np.zeros((2, 2))).writeto(fits_path)
                fits_product.data.name = "plain.fits"
                fits_product.save()
                dragons_run = DRAGONSRunFactory(observation_record=observation_record)

                viewset = DRAGONSRunsViewSet()
                skipped_files = []

                with self.assertLogs(
                    "goats_tom.api_views.dragons_runs", level="WARNING"
                ) as logs:
                    with self.assertRaises(RuntimeError) as context:
                        viewset._initialize(dragons_run, skipped_files)

        self.assertEqual(
            str(context.exception),
            "No files in this observation are compatible with DRAGONS.",
        )
        self.assertCountEqual(
            skipped_files,
            [
                {
                    "file": text_product.get_file_name(),
                    "reason": "cannot be read as Gemini data",
                },
                {
                    "file": fits_product.get_file_name(),
                    "reason": "cannot be read as Gemini data",
                },
                {
                    "file": missing_product.get_file_name(),
                    "reason": "no longer on disk",
                },
            ],
        )
        for product in (text_product, missing_product, fits_product):
            self.assertTrue(
                any(
                    "Skipping file" in line and product.get_file_name() in line
                    for line in logs.output
                ),
                product.get_file_name(),
            )

    @patch("goats_tom.api_views.dragons_runs.get_recipes_and_primitives")
    @patch("goats_tom.api_views.dragons_runs.astrodata.open")
    def test_initialize_skips_unreadable_file_and_processes_readable(
        self, mock_open, mock_recipes
    ):
        """Test one unreadable file does not prevent processing the readable one."""
        with tempfile.TemporaryDirectory() as tmpdir:
            with override_settings(MEDIA_ROOT=Path(tmpdir)):
                target = SiderealTargetFactory.create()
                observation_record = ObservingRecordFactory.create(target_id=target.id)
                bad_product = DataProductFactory.create(
                    observation_record=observation_record, target=target
                )
                good_product = DataProductFactory.create(
                    observation_record=observation_record, target=target
                )
                dragons_run = DRAGONSRunFactory(observation_record=observation_record)

                good_ad = MagicMock()
                good_ad.tags = {"GMOS", "SPECT"}
                good_ad.instrument.return_value = "GMOS-N"
                good_ad.observation_type.return_value = "OBJECT"
                good_ad.object.return_value = "target"
                good_ad.observation_class.return_value = "science"
                good_ad.descriptors = []

                def open_side_effect(path):
                    if path == bad_product.data.path:
                        raise AstroDataError("No access, or not supported format")
                    return good_ad

                mock_open.side_effect = open_side_effect
                mock_recipes.return_value = {
                    "recipes": {
                        "reduce": {
                            "recipes_module": "recipes_SPECT",
                            "function_definition": "def reduce(p):\n    pass",
                            "is_default": True,
                        }
                    }
                }

                skipped_files = []
                DRAGONSRunsViewSet()._initialize(dragons_run, skipped_files)

        files = DRAGONSFile.objects.filter(dragons_run=dragons_run)
        self.assertEqual(files.count(), 1)
        self.assertEqual(files.get().data_product, good_product)
        self.assertEqual(
            skipped_files,
            [
                {
                    "file": bad_product.get_file_name(),
                    "reason": "cannot be read as Gemini data",
                }
            ],
        )
