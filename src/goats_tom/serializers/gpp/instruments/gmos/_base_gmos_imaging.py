"""
Base serializer for GMOS imaging instrument-specific fields.
"""

__all__ = ["_BaseGMOSImagingSerializer"]

import json
from enum import Enum
from typing import Any

from rest_framework import serializers

from goats_tom.serializers.gpp._base_gpp import _BaseGPPSerializer
from goats_tom.serializers.gpp.instruments.gmos.exposure_mode import (
    ExposureModeSerializer,
    normalize_blank_fields,
)
from goats_tom.serializers.gpp.instruments.gmos.imaging_variant import (
    ImagingVariantSerializer,
)


class _BaseGMOSImagingSerializer(_BaseGPPSerializer):
    """
    Base serializer for GMOS imaging input data.

    Submits the offset variant and the filters, each with its own exposure time
    mode, as the form sends them in ``imagingFilters``: always when creating from
    an approved configuration, and when updating only once the user changed them.
    Binning, read mode and ROI are displayed read-only.
    This does not extend the long-slit GMOS base because that one always requires
    an exposure mode.
    """

    filter_enum: type[Enum] | None = None
    """The site specific filter enum, defined by the subclasses."""

    def to_internal_value(self, data: dict[str, Any]) -> dict[str, Any]:
        """
        Deserialize the input data and validate the filters and the offset variant.

        Parameters
        ----------
        data : dict[str, Any]
            The raw input data.

        Returns
        -------
        dict[str, Any]
            The validated and deserialized imaging data.

        Raises
        ------
        serializers.ValidationError
            If the filters or the offset variant are invalid.
        """
        internal = super().to_internal_value(data)
        self._variant_serializer = None
        self._filters = self._parse_filters(data.get("imagingFilters"))

        raw_variant = data.get("imagingOffsetVariant")
        if raw_variant in (None, ""):
            return internal

        if isinstance(raw_variant, str):
            try:
                raw_variant = json.loads(raw_variant)
            except json.JSONDecodeError:
                raise serializers.ValidationError(
                    {"imagingOffsetVariant": "Invalid JSON for the offset variant."}
                )

        self._variant_serializer = ImagingVariantSerializer(data=raw_variant)
        self._variant_serializer.is_valid(raise_exception=True)

        return internal

    def _parse_filters(
        self, raw: str | list | None
    ) -> list[tuple[str, ExposureModeSerializer]]:
        """
        Validate each filter and its exposure time mode.

        Parameters
        ----------
        raw : str | list | None
            The filters as the form sends them: a JSON list of objects, each with
            the filter and the exposure fields of one.

        Returns
        -------
        list[tuple[str, ExposureModeSerializer]]
            Each filter with its validated exposure mode serializer.

        Raises
        ------
        serializers.ValidationError
            If the JSON is invalid, a filter is unknown to the instrument, or an
            exposure is incomplete.
        """
        if raw in (None, ""):
            return []
        if isinstance(raw, str):
            try:
                raw = json.loads(raw)
            except json.JSONDecodeError:
                raise serializers.ValidationError(
                    {"imagingFilters": "Invalid JSON for the filters."}
                )
        if not isinstance(raw, list):
            raise serializers.ValidationError(
                {"imagingFilters": "The filters must be a list."}
            )

        allowed = {f.value for f in self.filter_enum} if self.filter_enum else set()
        filters = []
        for item in raw:
            filter_ = item.get("filter") if isinstance(item, dict) else None
            if filter_ not in allowed:
                message = f"Unknown filter for this instrument: {filter_}."
                raise serializers.ValidationError({"imagingFilters": message})
            exposure_mode = ExposureModeSerializer(data=normalize_blank_fields(item))
            if not exposure_mode.is_valid():
                raise serializers.ValidationError(
                    {"imagingFilters": {filter_: exposure_mode.errors}}
                )
            filters.append((filter_, exposure_mode))
        return filters

    def format_gpp(self) -> dict[str, Any] | None:
        """
        Format validated GMOS imaging data for GPP.

        Returns
        -------
        dict[str, Any] | None
            The formatted imaging input, or ``None`` if nothing was submitted.
        """
        result: dict[str, Any] = {}

        if self.variant is not None:
            variant_data = self.variant.format_gpp()
            if variant_data:
                result["variant"] = variant_data

        filters = getattr(self, "_filters", [])
        if filters:
            result["filters"] = [
                {"filter": f, "exposureTimeMode": exposure_mode.format_gpp()}
                for f, exposure_mode in filters
            ]

        return result if result else None

    @property
    def variant(self) -> ImagingVariantSerializer | None:
        """
        Get the validated offset variant serializer instance.

        Returns
        -------
        ImagingVariantSerializer | None
            The variant serializer, or ``None`` if none was submitted.
        """
        return getattr(self, "_variant_serializer", None)
