"""Module that handles the DRAGONS run API."""

import datetime
import logging

import astrodata
from django.db import transaction
from django.db.models import QuerySet
from django.http import HttpRequest
from recipe_system import cal_service
from rest_framework import mixins, permissions
from rest_framework.exceptions import APIException
from rest_framework.response import Response
from rest_framework.viewsets import GenericViewSet
from tom_dataproducts.models import DataProduct

from goats_tom.models import (
    BaseRecipe,
    DRAGONSFile,
    DRAGONSRecipe,
    DRAGONSRun,
    RecipesModule,
)
from goats_tom.serializers import DRAGONSRunFilterSerializer, DRAGONSRunSerializer
from goats_tom.utils import get_recipes_and_primitives

logger = logging.getLogger(__name__)

SKIP_MISSING = "no longer on disk"
SKIP_UNREADABLE = "cannot be read as Gemini data"
RUN_FAILED_DETAIL = "An unexpected error occurred."


class RunInitializationError(Exception):
    """A run could not be initialized for a reason the user is told."""

    detail = RUN_FAILED_DETAIL


class NoCompatibleFilesError(RunInitializationError):
    """No file in the observation can be processed by DRAGONS."""

    detail = "No files in this observation are compatible with DRAGONS."


class RunFolderExistsError(RunInitializationError):
    """The run folder already exists on disk."""

    detail = "A run folder with this Run ID already exists. Enter another Run ID."


class RunFolderError(RunInitializationError):
    """The run folder or its config file could not be written."""

    detail = "The run folder could not be created."


class CalibrationDatabaseError(RunInitializationError):
    """The calibration database could not be set up or filled."""

    detail = "The calibration database could not be set up."


RUN_INITIALIZATION_ERRORS = (
    NoCompatibleFilesError,
    RunFolderExistsError,
    RunFolderError,
    CalibrationDatabaseError,
)


class DRAGONSRunsViewSet(
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    mixins.DestroyModelMixin,
    mixins.ListModelMixin,
    GenericViewSet,
):
    """A viewset that provides `create`, `retrieve`, `list`, and `delete` actions for a
    reduction run.
    """

    queryset = DRAGONSRun.objects.all().order_by("-created", "-pk")
    serializer_class = DRAGONSRunSerializer
    permission_classes = [permissions.IsAuthenticated]
    filter_serializer_class = DRAGONSRunFilterSerializer

    def get_queryset(self) -> QuerySet:
        """Retrieves the queryset filtered by different options.

        Returns
        -------
        QuerySet
            The filtered queryset.

        """
        queryset = super().get_queryset()

        # Run query parameters through the serializer.
        filter_serializer = self.filter_serializer_class(data=self.request.query_params)

        # Check if any filters provided.
        if filter_serializer.is_valid(raise_exception=False):
            observation_record_pk = filter_serializer.validated_data.get(
                "observation_record",
            )
            if observation_record_pk is not None:
                queryset = queryset.filter(observation_record__pk=observation_record_pk)

        return queryset

    def create(self, request, *args, **kwargs) -> Response:
        """Create a run and report the files skipped during initialization."""
        response = super().create(request, *args, **kwargs)
        response.data["skipped_files"] = self.skipped_files
        return response

    def perform_create(self, serializer: DRAGONSRunSerializer) -> None:
        """Perform the creation of a `DRAGONSRun` instance using the provided
        serializer, initialize its directory, and link related DataProducts.

        Parameters
        ----------
        serializer : `DRAGONSRunSerializer`
            The serializer containing the validated data for creating a `DRAGONSRun`.

        """
        self.skipped_files = []
        with transaction.atomic():
            dragons_run = serializer.save()
            try:
                self._initialize(dragons_run, self.skipped_files)
            except Exception as e:
                logger.exception("DRAGONS run initialization failed, cleaning up...")
                if isinstance(e, RunFolderExistsError):
                    # The existing folder is not this run's, so keep it.
                    super().perform_destroy(dragons_run)
                else:
                    self.perform_destroy(dragons_run)
                # The text comes from the class, never from the exception itself.
                detail = next(
                    (
                        cls.detail
                        for cls in RUN_INITIALIZATION_ERRORS
                        if isinstance(e, cls)
                    ),
                    RUN_FAILED_DETAIL,
                )
                exc = APIException(
                    {
                        "detail": detail,
                        "skipped_files": self.skipped_files,
                    }
                )
                exc.status_code = 500
                raise exc from e
        logger.info("DRAGONS run initialized successfully.")

    def _initialize(self, dragons_run: DRAGONSRun, skipped_files: list) -> None:
        """Initializes everything.

        This method sets up the output directory, creates a calibration manager
        database, and writes the configuration file necessary for the run. The
        directory structure and files created are essential for the operation of
        DRAGONS data processing.

        This method processes each data product linked to the run, using its tags and
        instrument data to fetch applicable recipes and create or update corresponding
        `DRAGONSRecipe` instances. If a file matches the conditions (unprepared and not
        processed or is a BPM file), it initializes recipes, updates the database, and
        creates a DRAGONSFile record.

        Parameters
        ----------
        dragons_run : `DRAGONSRun`
            The DRAGONS run instance for which recipes are being initialized.
        skipped_files : `list`
            Filled in place with a ``{"file", "reason"}`` dict for each data product
            that astrodata could not read.

        Raises
        ------
        RunFolderExistsError
            If the run folder already exists.
        RunFolderError
            If the run folder or its config file cannot be written.
        CalibrationDatabaseError
            If the calibration database cannot be set up or filled.
        NoCompatibleFilesError
            If no files in the observation are compatible with DRAGONS.

        """
        # Create the output directory.
        output_dir = dragons_run.get_output_dir()
        try:
            output_dir.mkdir(parents=True)
        except FileExistsError as e:
            raise RunFolderExistsError(RunFolderExistsError.detail) from e
        except OSError as e:
            raise RunFolderError(RunFolderError.detail) from e

        cal_manager_db_file = dragons_run.get_cal_manager_db_file()
        config_file = dragons_run.get_config_file()

        # Write the DRAGONS config file.
        try:
            with config_file.open("w") as f:
                f.write(f'[calibs]\ndatabases = "{cal_manager_db_file}" get store')
        except OSError as e:
            raise RunFolderError(RunFolderError.detail) from e

        # Create the calibration manager for DRAGONS.
        try:
            cal_db = cal_service.LocalDB(cal_manager_db_file, force_init=True)
        except Exception as e:
            raise CalibrationDatabaseError(CalibrationDatabaseError.detail) from e

        # TODO: Make this more intelligent.
        # Link DataProducts for the run to enable/disable.
        data_products = DataProduct.objects.filter(
            observation_record=dragons_run.observation_record,
        )

        # Store count of processible files to determine if run is valid.
        processible_files = 0

        for data_product in data_products:
            logger.debug("Processing data product: %s", data_product.get_file_name())
            recipes_module_for_file = None
            # Get the tags and instrument.
            try:
                ad = astrodata.open(data_product.data.path)
                tags = set(ad.tags)
                # TODO: Should we store lowercase for instrument and observation_type?
                instrument = ad.instrument(generic=True)
                # TODO: Is there a better place for this?
                descriptors = ad.descriptors
            except Exception as e:
                self._skip_unreadable(data_product, e, skipped_files)
                continue

            # Skip if file is prepared or processed, unless it's a BPM file.
            if "BPM" in tags:
                logger.debug("Adding BPM to calibration database.")
                try:
                    cal_db.add_cal(data_product.data.path)
                except Exception as e:
                    raise CalibrationDatabaseError(
                        CalibrationDatabaseError.detail
                    ) from e
                continue
            if "PROCESSED" in tags and "CAL" in tags:
                logger.debug("Adding procssed cal to calibration database.")
                try:
                    cal_db.add_cal(data_product.data.path)
                except Exception as e:
                    raise CalibrationDatabaseError(
                        CalibrationDatabaseError.detail
                    ) from e
                continue

            metadata = getattr(data_product, "metadata", None)
            if metadata and metadata.processed:
                logger.debug("Skipping prepared or processed file.")
                continue

            try:
                # Hook to check if PINHOLE is in the tags to change the OBSTYPE.
                if "PINHOLE" in tags:
                    logger.debug("PINHOLE found in tags, setting OBSTYPE to 'PINHOLE'")
                    observation_type = "PINHOLE"
                # Hook to check if RONCHI is in the tags to change the OBSTYPE.
                elif "RONCHI" in tags:
                    logger.debug("RONCHI found in tags, setting OBSTYPE to 'RONCHI'")
                    observation_type = "RONCHI"
                # Otherwise, use the standard method.
                else:
                    observation_type = ad.observation_type()
                # Get the file type and the object name if applicable.
                object_name = ad.object()
                observation_class = ad.observation_class()
                instrument_name = instrument.lower()
            except Exception as e:
                self._skip_unreadable(data_product, e, skipped_files)
                continue
            # if observation_type not in processed_base_recipe_observation_types:
            recipes_and_primitives = get_recipes_and_primitives(tags, instrument_name)

            # Check if any recipes were found.
            if not recipes_and_primitives["recipes"]:
                logger.warning(
                    "Skipping file %s, as it is not supported by DRAGONS and no "
                    "recipes were found. ",
                    data_product.get_file_name(),
                )
                continue

            # Create or update recipes in the database.
            for recipe_name, details in recipes_and_primitives["recipes"].items():
                recipes_module_for_file, _ = RecipesModule.objects.get_or_create(
                    name=details["recipes_module"],
                    instrument=instrument,
                    version=dragons_run.version,
                )

                # Create or fetch the base recipe.
                base_recipe, _ = BaseRecipe.objects.get_or_create(
                    name=recipe_name,
                    recipes_module=recipes_module_for_file,
                    defaults={"function_definition": details["function_definition"]},
                )

                DRAGONSRecipe.objects.get_or_create(
                    dragons_run=dragons_run,
                    recipe=base_recipe,
                    object_name=object_name,
                    observation_type=observation_type,
                    observation_class=observation_class,
                    defaults={
                        "is_default": details["is_default"],
                    },
                )

            # Build the astrodata descriptors to save.
            astrodata_descriptors = {}
            for descriptor in descriptors:
                if hasattr(ad, descriptor):
                    try:
                        value = getattr(ad, descriptor)()
                        # Check for unsupported types and convert them.
                        if isinstance(value, (datetime.date, datetime.datetime)):
                            # Convert datetime or date to ISO formatted string.
                            value = value.isoformat()
                        elif not isinstance(value, (str, int, float, bool, type(None))):
                            # Convert any other unsupported types to string.
                            value = str(value)
                        astrodata_descriptors[descriptor] = value
                    except Exception:
                        logger.warning("Error accessing descriptor %s", descriptor)
                        pass

            # Create a file for this run using the recipes module last retrieved.
            DRAGONSFile.objects.create(
                dragons_run=dragons_run,
                data_product=data_product,
                recipes_module=recipes_module_for_file,
                observation_type=observation_type,
                object_name=object_name,
                observation_class=observation_class,
                astrodata_descriptors=astrodata_descriptors,
                product_id=data_product.get_file_name(),
                url=data_product.data.url,
            )
            processible_files += 1

        if processible_files == 0:
            raise NoCompatibleFilesError(NoCompatibleFilesError.detail)

    @staticmethod
    def _skip_unreadable(
        data_product: DataProduct, error: Exception, skipped_files: list
    ) -> None:
        """Log and record a data product that could not be read.

        Parameters
        ----------
        data_product : `DataProduct`
            The skipped data product.
        error : `Exception`
            The error raised while reading it.
        skipped_files : `list`
            Receives a ``{"file", "reason"}`` dict for the file.
        """
        logger.warning(
            "Skipping file %s, as it cannot be read as a Gemini file: %s",
            data_product.get_file_name(),
            error,
        )
        skipped_files.append(
            {
                "file": data_product.get_file_name(),
                "reason": SKIP_MISSING
                if isinstance(error, FileNotFoundError)
                else SKIP_UNREADABLE,
            }
        )

    def retrieve(self, request: HttpRequest, *args, **kwargs) -> Response:
        """Retrieve a DRAGONS run instance along with optional included data based on
        query parameters.

        Parameters
        ----------
        request : `HttpRequest`
            The HTTP request object, containing query parameters.

        Returns
        -------
        `Response`
            Contains serialized DRAGONS run data with optional information.

        """
        instance = self.get_object()
        serializer = self.get_serializer(instance)
        data = serializer.data

        # Validate the query parameters.
        filter_serializer = self.filter_serializer_class(data=request.query_params)
        # If valid, attach the additional information.
        if filter_serializer.is_valid(raise_exception=False):
            include = filter_serializer.validated_data.get("include", [])

            if "groups" in include:
                data["groups"] = instance.list_groups()

        return Response(data)

    def perform_destroy(self, instance: DRAGONSRun) -> None:
        """Handle the deletion of a DRAGONS run instance and its associated output
        directory.

        Parameters
        ----------
        instance : `DRAGONSRun`
            The instance of the run.
        """
        # Delete the output directory.
        instance.remove_output_dir()
        super().perform_destroy(instance)
