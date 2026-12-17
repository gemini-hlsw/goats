import json

import pytest

from goats_tom.serializers.gpp.instruments import (
    GMOSNorthImagingSerializer,
    GMOSSouthImagingSerializer,
)

SERIALIZERS = [GMOSNorthImagingSerializer, GMOSSouthImagingSerializer]


def variant_payload() -> dict:
    """Build the offset variant the observation form emits."""
    return {
        "variant": "GROUPED",
        "wavelengthOrder": "INCREASING",
        "skyOffsetCount": 1,
        "offsets": "SPIRAL",
        "spiralSize": 12.0,
        "skyOffsets": "NONE",
    }


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_variant_arrives_as_a_json_string(serializer_class) -> None:
    """Test that the variant is parsed from the JSON the form submits."""
    serializer = serializer_class(
        data={"imagingOffsetVariant": json.dumps(variant_payload())}
    )
    assert serializer.is_valid(), serializer.errors

    assert serializer.format_gpp() == {
        "variant": {
            "grouped": {
                "order": "INCREASING",
                "skyCount": 1,
                "offsets": {"spiral": {"size": {"arcseconds": 12.0}}},
            }
        }
    }


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_variant_also_accepts_a_dict(serializer_class) -> None:
    """Test that an already decoded payload is accepted."""
    serializer = serializer_class(data={"imagingOffsetVariant": variant_payload()})
    assert serializer.is_valid(), serializer.errors
    assert serializer.format_gpp() is not None


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_without_a_variant_nothing_is_sent(serializer_class) -> None:
    """Test that an absent variant produces no imaging payload."""
    serializer = serializer_class(data={})
    assert serializer.is_valid(), serializer.errors

    assert serializer.format_gpp() is None
    assert serializer.variant is None


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_invalid_json_is_rejected(serializer_class) -> None:
    """Test that a malformed JSON payload raises a validation error."""
    serializer = serializer_class(data={"imagingOffsetVariant": "{not json"})
    assert not serializer.is_valid()
    assert "imagingOffsetVariant" in serializer.errors


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_invalid_variant_is_rejected(serializer_class) -> None:
    """Test that errors from the nested variant serializer surface."""
    serializer = serializer_class(
        data={"imagingOffsetVariant": json.dumps({"variant": "SPIRALLED"})}
    )
    assert not serializer.is_valid()
    assert "variant" in serializer.errors


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_exposure_mode_fields_are_ignored(serializer_class) -> None:
    """Test that stray exposure-mode fields neither block nor reach the payload.

    Imaging keeps its exposure mode inside each filter, so a flat one has nowhere
    to go and must not be forwarded.
    """
    serializer = serializer_class(
        data={
            "imagingOffsetVariant": json.dumps(variant_payload()),
            "exposureModeSelect": "Signal / Noise",
            "snInput": "100",
            "snWavelengthInput": "500",
        }
    )
    assert serializer.is_valid(), serializer.errors
    assert set(serializer.format_gpp()) == {"variant"}


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_to_pydantic_outputs_valid_model(serializer_class) -> None:
    """Test that to_pydantic returns a valid imaging input model."""
    serializer = serializer_class(
        data={"imagingOffsetVariant": json.dumps(variant_payload())}
    )
    assert serializer.is_valid(), serializer.errors

    model = serializer.to_pydantic()
    assert model.model_dump(exclude_none=True) == {
        "variant": {
            "grouped": {
                "order": "INCREASING",
                "sky_count": 1,
                "offsets": {"spiral": {"size": {"arcseconds": 12.0}}},
            }
        }
    }


def filter_fields(filter_: str, **fields: str) -> dict:
    """Build one filter's exposure as the observation form emits it."""
    return {"filter": filter_, **fields}


SIGNAL_TO_NOISE = {
    "exposureModeSelect": "Signal / Noise",
    "snInput": "100",
    "snWavelengthInput": "500",
}
TIME_AND_COUNT = {
    "exposureModeSelect": "Time & Count",
    "exposureTimeInput": "60",
    "numExposuresInput": "3",
    "countWavelengthInput": "700",
}


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_each_filter_is_sent_with_its_own_exposure(serializer_class) -> None:
    """Test that every filter reaches GPP with the exposure given for it."""
    serializer = serializer_class(
        data={
            "imagingFilters": json.dumps(
                [
                    filter_fields("G_PRIME", **SIGNAL_TO_NOISE),
                    filter_fields("I_PRIME", **TIME_AND_COUNT),
                ]
            )
        }
    )
    assert serializer.is_valid(), serializer.errors

    assert serializer.format_gpp() == {
        "filters": [
            {
                "filter": "G_PRIME",
                "exposureTimeMode": {
                    "signalToNoise": {"value": 100.0, "at": {"nanometers": 500.0}}
                },
            },
            {
                "filter": "I_PRIME",
                "exposureTimeMode": {
                    "timeAndCount": {
                        "time": {"seconds": 60.0},
                        "count": 3,
                        "at": {"nanometers": 700.0},
                    }
                },
            },
        ]
    }


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_an_unknown_filter_is_rejected(serializer_class) -> None:
    """Test that a filter the instrument does not have is refused."""
    serializer = serializer_class(
        data={"imagingFilters": json.dumps([filter_fields("NOPE", **SIGNAL_TO_NOISE)])}
    )

    assert not serializer.is_valid()
    assert "NOPE" in str(serializer.errors["imagingFilters"])


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_an_incomplete_exposure_names_its_filter(serializer_class) -> None:
    """Test that a filter missing part of its exposure is refused by name."""
    incomplete = {**SIGNAL_TO_NOISE, "snInput": ""}
    serializer = serializer_class(
        data={"imagingFilters": json.dumps([filter_fields("G_PRIME", **incomplete)])}
    )

    assert not serializer.is_valid()
    assert "G_PRIME" in serializer.errors["imagingFilters"]


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_invalid_filters_json_is_rejected(serializer_class) -> None:
    """Test that filters that are not a JSON list are refused."""
    serializer = serializer_class(data={"imagingFilters": "{not json"})

    assert not serializer.is_valid()
    assert "imagingFilters" in serializer.errors


@pytest.mark.parametrize("serializer_class", SERIALIZERS)
def test_blank_fields_of_the_other_mode_are_accepted(serializer_class) -> None:
    """Test that the blanks the form sends for the mode not chosen are ignored."""
    blanks = {
        "snInput": "",
        "snWavelengthInput": " ",
        "exposureTimeInput": "",
        "numExposuresInput": "",
        "countWavelengthInput": "",
    }
    serializer = serializer_class(
        data={
            "imagingFilters": json.dumps(
                [
                    filter_fields("G_PRIME", **{**blanks, **SIGNAL_TO_NOISE}),
                    filter_fields("I_PRIME", **{**blanks, **TIME_AND_COUNT}),
                ]
            )
        }
    )
    assert serializer.is_valid(), serializer.errors

    filters = serializer.format_gpp()["filters"]
    assert list(filters[0]["exposureTimeMode"]) == ["signalToNoise"]
    assert list(filters[1]["exposureTimeMode"]) == ["timeAndCount"]
