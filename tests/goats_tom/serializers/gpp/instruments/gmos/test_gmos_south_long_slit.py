import json

import pytest
from gpp_client.generated.enums import GuideState

from goats_tom.serializers.gpp.instruments import GMOSSouthLongSlitSerializer


@pytest.fixture(autouse=True)
def mock_exposure_mode_serializer(mocker):
    """
    Automatically mock ExposureModeSerializer inside GMOS serializers so GMOS tests
    do not need to include exposure-mode fields.
    """
    mocker.patch(
        "goats_tom.serializers.gpp.instruments.gmos._base_gmos.ExposureModeSerializer.is_valid",
        return_value=True,
    )

    mocker.patch(
        "goats_tom.serializers.gpp.instruments.gmos._base_gmos.ExposureModeSerializer.format_gpp",
        return_value=None,
    )


def along_slit(*qs: float) -> str:
    """Build the spatial offsets JSON the form emits, guided along the slit."""
    return json.dumps(
        {
            "offsetMode": "NOD_ALONG_SLIT",
            "alongSlit": [{"q": {"arcseconds": q}, "guiding": "ENABLED"} for q in qs],
        }
    )


@pytest.mark.parametrize(
    "input_data",
    [
        {
            "centralWavelengthInput": "750.5",
            "wavelengthDithersInput": "0.0, 8.0, -8.0",
            "spatialOffsets": along_slit(0.0, 15.0, -15.0),
        },
        {"centralWavelengthInput": "700.0"},
        {"wavelengthDithersInput": "1.0, 2.0"},
        {"spatialOffsets": along_slit(5.5, -5.5)},
        {"wavelengthDithersInput": " 1.0 , , 2.0 ", "spatialOffsets": ""},
    ],
)
def test_gmos_south_longslit_valid_inputs(input_data: dict[str, str]) -> None:
    """Test that valid inputs are accepted."""
    serializer = GMOSSouthLongSlitSerializer(data=input_data)
    assert serializer.is_valid(), serializer.errors


@pytest.mark.parametrize(
    "input_data, expected_field, expected_error",
    [
        (
            {"centralWavelengthInput": "not_a_number"},
            "centralWavelengthInput",
            "A valid number is required.",
        ),
        (
            {"wavelengthDithersInput": "1.0, not_a_number"},
            "wavelengthDithersInput",
            "Invalid float value",
        ),
        (
            {"spatialOffsets": "not json"},
            "spatialOffsets",
            "Invalid JSON for the spatial offsets.",
        ),
    ],
)
def test_gmos_south_longslit_invalid_inputs(
    input_data: dict[str, str], expected_field: str, expected_error: str
) -> None:
    """Test that invalid inputs raise expected validation errors."""
    serializer = GMOSSouthLongSlitSerializer(data=input_data)
    assert not serializer.is_valid()
    assert expected_field in serializer.errors
    assert expected_error in str(serializer.errors[expected_field])


def test_format_gpp_outputs_structured_data() -> None:
    """Test that format_gpp returns correctly structured GPP-compatible output."""
    input_data = {
        "centralWavelengthInput": "750.5",
        "wavelengthDithersInput": "0.0, 8.0, -8.0",
        "spatialOffsets": along_slit(0.0, 15.0, -15.0),
    }
    serializer = GMOSSouthLongSlitSerializer(data=input_data)
    assert serializer.is_valid(), serializer.errors

    expected = {
        "centralWavelength": {"nanometers": 750.5},
        "explicitWavelengthDithers": [
            {"nanometers": 0.0},
            {"nanometers": 8.0},
            {"nanometers": -8.0},
        ],
        "explicitTelescopeConfigs": {
            "alongSlit": [
                {"q": {"arcseconds": 0.0}, "guiding": "ENABLED"},
                {"q": {"arcseconds": 15.0}, "guiding": "ENABLED"},
                {"q": {"arcseconds": -15.0}, "guiding": "ENABLED"},
            ]
        },
    }
    assert serializer.format_gpp() == expected


def test_to_pydantic_outputs_valid_model() -> None:
    """Test that to_pydantic returns a valid Pydantic model."""
    input_data = {
        "centralWavelengthInput": "750.5",
        "wavelengthDithersInput": "1.0, -1.0",
        "spatialOffsets": along_slit(5.0, -5.0),
    }
    serializer = GMOSSouthLongSlitSerializer(data=input_data)
    assert serializer.is_valid(), serializer.errors
    model = serializer.to_pydantic()
    assert model.model_dump(exclude_none=True) == {
        "central_wavelength": {"nanometers": 750.5},
        "explicit_wavelength_dithers": [
            {"nanometers": 1.0},
            {"nanometers": -1.0},
        ],
        "explicit_telescope_configs": {
            "along_slit": [
                {"q": {"arcseconds": 5.0}, "guiding": GuideState.ENABLED},
                {"q": {"arcseconds": -5.0}, "guiding": GuideState.ENABLED},
            ]
        },
    }


@pytest.mark.parametrize(
    ("input_data", "expected"),
    [
        ({}, {}),
        ({"wavelengthDithersInput": ""}, {"explicitWavelengthDithers": None}),
        ({"wavelengthDithersInput": ","}, {"explicitWavelengthDithers": None}),
        (
            {"wavelengthDithersInput": "0, 1.25, -1.25"},
            {
                "explicitWavelengthDithers": [
                    {"nanometers": 0.0},
                    {"nanometers": 1.25},
                    {"nanometers": -1.25},
                ]
            },
        ),
    ],
)
def test_wavelength_dithers_left_out_cleared_or_given(
    input_data: dict[str, str], expected: dict
) -> None:
    """Left out, GPP keeps the dithers; cleared, it goes back to its own."""
    serializer = GMOSSouthLongSlitSerializer(data=input_data)
    assert serializer.is_valid(), serializer.errors
    assert (serializer.format_gpp() or {}) == expected


def test_cleared_wavelength_dithers_reach_gpp_as_null() -> None:
    """An explicit None survives into the GPP input, so GPP receives null."""
    serializer = GMOSSouthLongSlitSerializer(data={"wavelengthDithersInput": ""})
    assert serializer.is_valid(), serializer.errors
    model = serializer.to_pydantic()
    assert model.model_dump(by_alias=True, exclude_unset=True) == {
        "explicitWavelengthDithers": None
    }


@pytest.mark.parametrize(
    "data, expected",
    [
        ({}, None),
        ({"filterSelect": ""}, {"filter": None}),
        ({"filterSelect": "OG515"}, {"filter": "OG515"}),
    ],
)
def test_filter_left_out_cleared_or_chosen(data, expected) -> None:
    """Left out, GPP keeps the filter; chosen as None, GPP takes it out."""
    serializer = GMOSSouthLongSlitSerializer(data=data)
    assert serializer.is_valid(), serializer.errors
    model = serializer.to_pydantic()
    dumped = model and model.model_dump(by_alias=True, exclude_unset=True)
    assert dumped == expected
