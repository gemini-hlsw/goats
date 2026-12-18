"""Tests for :mod:`goats_tom.jdaviz_app`.

Focuses on the data-resolution layer (query parsing, the DRAGONS ``SCI`` FITS
reader and ``_resolve_spectra``) that decides what gets handed to jdaviz. The
Solara ``Page`` component and the jdaviz app itself are not constructed here:
they need a live jdaviz kernel and a browser, so they are out of scope for unit
tests.
"""

import ast
import io
import types
import warnings
from pathlib import Path

import astropy.units as u
import factory
import gwcs
import numpy as np
import pytest
from astrodata.fits import wcs_to_asdftablehdu
from astropy.io import fits
from astropy.modeling import models
from astropy.nddata import StdDevUncertainty
from astropy.wcs import WCS
from django.db import connections
from django.test import Client, override_settings
from guardian.shortcuts import assign_perm
from gwcs import coordinate_frames as cf
from jdaviz.core.events import SnackbarMessage
from jdaviz.utils import COMMENTCARD_KEY, PRIHDR_KEY
from specreduce.extract import BoxcarExtract
from specreduce.tracing import ArrayTrace
from specutils import Spectrum
from tom_dataproducts.models import ReducedDatum
from tom_dataproducts.processors import (
    spectroscopy_processor as tom_spectroscopy_processor,
)
from tom_targets.models import Target

from goats_tom import jdaviz_app
from goats_tom.jdaviz_app import (
    AIR_WAVELENGTH_MESSAGE,
    APERTURES_META_KEY,
    FORMAT_1D,
    FORMAT_2D,
    NOT_FOUND_MESSAGE,
    OPEN_FAILED_MESSAGE,
    QUALITY_EXTENSION,
    SCIENCE_EXTENSION,
    SPECTRAL_DISPLAY_UNIT,
    UNSUPPORTED_MESSAGE,
    VARIANCE_EXTENSION,
    _build_specviz,
    _build_viewer,
    _call_off_event_loop,
    _dragons_hdu_to_spectrum,
    _query_param,
    _read_dragons_spectra,
    _read_processor_spectra,
    _resolve_spectra,
    _resolve_spectra_for_session,
    _resolve_spectra_timed,
    _spectra_are_2d,
    _widget,
    _with_display_spectral_axis,
)
from goats_tom.tests.factories import DataProductFactory, UserFactory

GOATS_PROCESSOR = "goats_tom.processors.spectroscopy_processor.SpectroscopyProcessor"


def _spectrum(ndim):
    """A stand-in spectrum exposing just the ``flux.ndim`` the code inspects."""
    return types.SimpleNamespace(flux=np.zeros((2, 3) if ndim == 2 else (3,)))


def _linear_wcs_header(data, ctype="WAVE", bunit="count"):
    """Header with a minimal linear spectral WCS matching ``data``'s shape."""
    hdu = fits.ImageHDU(data=data)
    header = hdu.header
    for axis in range(1, data.ndim + 1):
        header[f"CTYPE{axis}"] = ctype if axis == 1 else "PIXEL"
        header[f"CRVAL{axis}"] = 1.0
        header[f"CRPIX{axis}"] = 1.0
        header[f"CDELT{axis}"] = 1.0
    if bunit is not None:
        header["BUNIT"] = bunit
    return header


def _chebyshev_wcs_hdu(extver=1):
    """``WCS`` table HDU with a non-linear pixel -> wavelength (nm) gWCS."""
    model = models.Chebyshev1D(2, c0=500.0, c1=50.0, c2=5.0, domain=[0, 9])
    pixels = cf.CoordinateFrame(1, "SPATIAL", (0,), unit=(u.pix,), name="pixels")
    world = cf.SpectralFrame(unit=(u.nm,), name="world", axes_names=("WAVE",))
    return wcs_to_asdftablehdu(
        gwcs.WCS([(pixels, model), (world, None)]), extver=extver
    ), model


APERTURE_COEFFS = (30.0, 3.0, -1.0)
APERTURE_DOMAIN = (0.0, 199.0)


SECOND_COEFFS = (50.0, 0.0, 0.0)


def _aperture_hdu(
    extver=1,
    columns=("number", "c0", "c1", "c2", "aper_lower", "aper_upper"),
    two=False,
):
    """``APERTURE`` table: aperture 1 on the bright ridge, optionally 2 on the faint.

    Rows are written in reverse order when ``two`` so the reader has to sort them.
    """
    values = {
        "number": [1],
        "c0": [APERTURE_COEFFS[0]],
        "c1": [APERTURE_COEFFS[1]],
        "c2": [APERTURE_COEFFS[2]],
        "aper_lower": [-4.0],
        "aper_upper": [4.0],
    }
    if two:
        second = dict(
            zip(
                values,
                (2, *SECOND_COEFFS, -3.0, 3.0),
            )
        )
        values = {k: [second[k], *v] for k, v in values.items()}
    hdu = fits.BinTableHDU.from_columns(
        [fits.Column(name=name, format="D", array=values[name]) for name in columns],
        name="APERTURE",
    )
    hdu.ver = extver
    hdu.header["MODEL"] = "Chebyshev1D"
    hdu.header["DOMAIN_START"] = APERTURE_DOMAIN[0]
    hdu.header["DOMAIN_END"] = APERTURE_DOMAIN[1]
    return hdu


def _ridge_image(shape=(60, 200)):
    """Bright Gaussian ridge along the aperture trace plus a fainter one at row 50."""
    trace = models.Chebyshev1D(2, domain=APERTURE_DOMAIN, c0=30.0, c1=3.0, c2=-1.0)
    columns = np.arange(shape[1])
    rows = np.arange(shape[0])[:, None]
    image = 100 * np.exp(-0.5 * ((rows - trace(columns)) / 1.5) ** 2)
    return image + 30 * np.exp(-0.5 * ((rows - 50) / 1.5) ** 2), trace


def _write_2d_with_aperture(path, sky=True, columns=None, two=False):
    data, _ = _ridge_image()
    sci = fits.ImageHDU(
        data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
    )
    var = fits.ImageHDU(data=np.full(data.shape, 4.0), name=VARIANCE_EXTENSION)
    primary = fits.PrimaryHDU()
    if sky:
        primary.header["SKYCORR"] = "2026-01-01"
    extra = {} if columns is None else {"columns": columns}
    fits.HDUList([primary, sci, var, _aperture_hdu(two=two, **extra)]).writeto(path)


class TestQueryParam:
    def test_none_search_returns_none(self):
        assert _query_param(None, "dataproduct") is None

    def test_empty_search_returns_none(self):
        assert _query_param("", "dataproduct") is None

    def test_returns_value(self):
        assert _query_param("dataproduct=42", "dataproduct") == "42"

    def test_returns_value_among_several_params(self):
        assert _query_param("x=1&dataproduct=42&y=2", "dataproduct") == "42"

    def test_missing_param_returns_none(self):
        assert _query_param("x=1", "dataproduct") is None

    def test_returns_first_when_repeated(self):
        assert _query_param("dataproduct=1&dataproduct=2", "dataproduct") == "1"


class TestSpectraAre2d:
    def test_none_is_not_2d(self):
        assert _spectra_are_2d(None) is False

    def test_empty_is_not_2d(self):
        assert _spectra_are_2d([]) is False

    def test_all_1d_is_not_2d(self):
        assert _spectra_are_2d([("a", _spectrum(1)), ("b", _spectrum(1))]) is False

    def test_any_2d_is_2d(self):
        assert _spectra_are_2d([("a", _spectrum(1)), ("b", _spectrum(2))]) is True


class TestDragonsHduToSpectrum:
    def test_reads_1d_flux_with_bunit(self):
        data = np.arange(5, dtype="float64")
        hdu = fits.ImageHDU(data=data, header=_linear_wcs_header(data, bunit="Jy"))
        spectrum = _dragons_hdu_to_spectrum(hdu)
        assert spectrum is not None
        assert spectrum.flux.ndim == 1
        assert spectrum.flux.unit.to_string() == "Jy"

    def test_defaults_to_count_when_bunit_missing(self):
        data = np.arange(5, dtype="float64")
        hdu = fits.ImageHDU(data=data, header=_linear_wcs_header(data, bunit=None))
        spectrum = _dragons_hdu_to_spectrum(hdu)
        assert spectrum is not None
        assert spectrum.flux.unit == jdaviz_app.u.count

    def test_invalid_bunit_falls_back_to_count(self):
        data = np.arange(5, dtype="float64")
        header = _linear_wcs_header(data, bunit=None)
        header["BUNIT"] = "not-a-real-unit"
        hdu = fits.ImageHDU(data=data, header=header)
        spectrum = _dragons_hdu_to_spectrum(hdu)
        assert spectrum is not None
        assert spectrum.flux.unit == jdaviz_app.u.count

    def test_unreadable_hdu_returns_none(self):
        # ``data is None`` makes the flux conversion raise; the helper swallows it.
        hdu = fits.ImageHDU(data=None)
        assert _dragons_hdu_to_spectrum(hdu) is None

    @staticmethod
    def _sci(data, bunit="count"):
        return fits.ImageHDU(
            data=data, header=_linear_wcs_header(data, bunit=bunit), name="SCI"
        )

    def test_var_becomes_std_dev_uncertainty_in_flux_unit(self):
        data = np.arange(1, 6, dtype="float64")
        var = np.array([1, 4, 9, 16, 25], dtype="float32")
        spectrum = _dragons_hdu_to_spectrum(
            self._sci(data, bunit="W m-2 nm-1"), var_hdu=fits.ImageHDU(data=var)
        )
        assert isinstance(spectrum.uncertainty, StdDevUncertainty)
        np.testing.assert_allclose(spectrum.uncertainty.array, [1, 2, 3, 4, 5])
        assert spectrum.uncertainty.unit == spectrum.flux.unit
        assert spectrum.uncertainty.unit == u.Unit("W m-2 nm-1")

    def test_negative_variance_becomes_nan_without_warning(self):
        data = np.ones(3)
        var = np.array([4.0, -1.0, np.inf], dtype="float32")
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            spectrum = _dragons_hdu_to_spectrum(
                self._sci(data), var_hdu=fits.ImageHDU(data=var)
            )
        sigma = spectrum.uncertainty.array
        assert sigma[0] == 2.0
        assert np.isnan(sigma[1])
        assert np.isinf(sigma[2])

    def test_dq_becomes_boolean_mask(self):
        data = np.ones(6)
        dq = np.array([0, 1, 4, 0, 8, 1 | 16 | 64], dtype="uint16")
        spectrum = _dragons_hdu_to_spectrum(
            self._sci(data), dq_hdu=fits.ImageHDU(data=dq)
        )
        assert spectrum.mask.dtype == bool
        np.testing.assert_array_equal(spectrum.mask, dq != 0)

    def test_uint16_dq_round_trips_through_a_file(self, tmp_path):
        path = tmp_path / "dq.fits"
        dq = np.array([0, 1, 40000, 0, 65535], dtype="uint16")
        fits.HDUList([fits.PrimaryHDU(), fits.ImageHDU(data=dq)]).writeto(path)
        with fits.open(path) as hdul:
            spectrum = _dragons_hdu_to_spectrum(self._sci(np.ones(5)), dq_hdu=hdul[1])
        assert spectrum.mask.dtype == bool
        np.testing.assert_array_equal(spectrum.mask, [False, True, True, False, True])

    def test_mismatched_var_is_ignored(self):
        spectrum = _dragons_hdu_to_spectrum(
            self._sci(np.ones(5)),
            var_hdu=fits.ImageHDU(data=np.ones(4, dtype="float32")),
            dq_hdu=fits.ImageHDU(data=np.zeros(5, dtype="uint16")),
        )
        assert spectrum is not None
        assert spectrum.uncertainty is None
        assert spectrum.mask is not None

    def test_mismatched_dq_is_ignored(self):
        spectrum = _dragons_hdu_to_spectrum(
            self._sci(np.ones(5)),
            var_hdu=fits.ImageHDU(data=np.ones(5, dtype="float32")),
            dq_hdu=fits.ImageHDU(data=np.zeros(3, dtype="uint16")),
        )
        assert spectrum is not None
        assert spectrum.mask is None
        assert spectrum.uncertainty is not None

    def test_without_companions_has_no_uncertainty_or_mask(self):
        spectrum = _dragons_hdu_to_spectrum(self._sci(np.ones(5)))
        assert spectrum.uncertainty is None
        assert spectrum.mask is None

    def test_2d_companions_match_flux_shape(self):
        data = np.ones((4, 6))
        spectrum = _dragons_hdu_to_spectrum(
            self._sci(data),
            var_hdu=fits.ImageHDU(data=np.full((4, 6), 4.0, dtype="float32")),
            dq_hdu=fits.ImageHDU(data=np.ones((4, 6), dtype="uint16")),
        )
        assert spectrum.uncertainty.array.shape == spectrum.flux.shape
        assert spectrum.mask.shape == spectrum.flux.shape
        assert spectrum.mask.all()

    def test_sci_header_becomes_meta_with_comments(self):
        data = np.arange(5, dtype="float64")
        header = _linear_wcs_header(data)
        header["OBJECT"] = ("HD 1234", "target name")
        spectrum = _dragons_hdu_to_spectrum(fits.ImageHDU(data=data, header=header))
        assert spectrum.meta["OBJECT"] == "HD 1234"
        assert spectrum.meta["CTYPE1"] == "WAVE"
        assert spectrum.meta[COMMENTCARD_KEY]["OBJECT"] == "target name"
        assert PRIHDR_KEY not in spectrum.meta

    def test_primary_header_goes_under_prihdr_key(self):
        data = np.arange(5, dtype="float64")
        primary = fits.Header({"INSTRUME": "GMOS-N"})
        spectrum = _dragons_hdu_to_spectrum(self._sci(data), primary_header=primary)
        assert spectrum.meta[PRIHDR_KEY]["INSTRUME"] == "GMOS-N"

    def test_meta_failure_does_not_drop_the_spectrum(self, monkeypatch):
        def boom(header):
            raise ValueError("bad header")

        monkeypatch.setattr(jdaviz_app, "standardize_metadata", boom)
        spectrum = _dragons_hdu_to_spectrum(self._sci(np.arange(5.0)))
        assert spectrum is not None
        assert PRIHDR_KEY not in spectrum.meta

    def test_meta_survives_display_spectral_axis(self):
        data = np.arange(5, dtype="float64")
        header = _linear_wcs_header(data)
        header["OBJECT"] = "HD 1234"
        spectrum = _dragons_hdu_to_spectrum(
            fits.ImageHDU(data=data, header=header),
            primary_header=fits.Header({"INSTRUME": "GMOS-N"}),
        )
        converted = _with_display_spectral_axis(spectrum)
        assert converted.meta["OBJECT"] == "HD 1234"
        assert converted.meta[PRIHDR_KEY]["INSTRUME"] == "GMOS-N"

    def test_gwcs_extension_replaces_header_wcs(self):
        wcs_hdu, model = _chebyshev_wcs_hdu()
        data = np.ones(10)
        spectrum = _dragons_hdu_to_spectrum(self._sci(data), wcs_hdu=wcs_hdu)
        expected = model(np.arange(10))
        np.testing.assert_allclose(spectrum.spectral_axis.to_value(u.nm), expected)
        # The linear header WCS would give 1, 2, 3, ... instead.
        assert not np.allclose(spectrum.spectral_axis.value, np.arange(1, 11))

    def test_unparsable_wcs_extension_falls_back_to_header(self):
        col = fits.Column(name="other", format="A4", array=np.array(["abcd"]))
        bad = fits.TableHDU.from_columns([col], name="WCS")
        spectrum = _dragons_hdu_to_spectrum(self._sci(np.ones(5)), wcs_hdu=bad)
        assert spectrum is not None
        np.testing.assert_allclose(spectrum.spectral_axis.value, np.arange(1, 6))

    def test_gwcs_rejected_by_spectrum_falls_back_to_header(self, monkeypatch):
        real = jdaviz_app.Spectrum

        def picky(*, flux, wcs, **kw):
            if not isinstance(wcs, WCS):
                raise ValueError("unsupported")
            return real(flux=flux, wcs=wcs, **kw)

        monkeypatch.setattr(jdaviz_app, "Spectrum", picky)
        monkeypatch.setattr(jdaviz_app, "_dragons_gwcs", lambda hdu: object())
        spectrum = _dragons_hdu_to_spectrum(self._sci(np.ones(5)), wcs_hdu=object())
        assert spectrum is not None
        np.testing.assert_allclose(spectrum.spectral_axis.value, np.arange(1, 6))


class TestReadDragonsSpectra:
    def test_non_fits_file_returns_none(self, tmp_path):
        path = tmp_path / "data.csv"
        path.write_text("wavelength,flux\n1,2\n")
        assert _read_dragons_spectra(path) is None

    def test_fits_without_sci_extension_returns_none(self, tmp_path):
        path = tmp_path / "image.fits"
        fits.HDUList([fits.PrimaryHDU(data=np.zeros(5))]).writeto(path)
        assert _read_dragons_spectra(path) is None

    def test_truncated_fits_returns_none(self, tmp_path):
        path = tmp_path / "cut.fits"
        fits.HDUList(
            [fits.PrimaryHDU(), fits.ImageHDU(np.zeros((400, 400)), name="SCI")]
        ).writeto(path)
        path.write_bytes(path.read_bytes()[: path.stat().st_size // 2])
        assert _read_dragons_spectra(path) is None

    def test_single_sci_extension_uses_stem_label(self, tmp_path):
        path = tmp_path / "spec.fits"
        data = np.arange(5, dtype="float64")
        sci = fits.ImageHDU(
            data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
        )
        fits.HDUList([fits.PrimaryHDU(), sci]).writeto(path)

        spectra = _read_dragons_spectra(path)
        assert spectra is not None
        assert len(spectra) == 1
        (label, spectrum) = spectra[0]
        assert label == "spec"
        assert spectrum.flux.ndim == 1

    def test_multiple_sci_extensions_get_versioned_labels(self, tmp_path):
        path = tmp_path / "multi.fits"
        data = np.arange(5, dtype="float64")
        hdus = [fits.PrimaryHDU()]
        for ver in (1, 2):
            sci = fits.ImageHDU(
                data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
            )
            sci.ver = ver
            hdus.append(sci)
        fits.HDUList(hdus).writeto(path)

        spectra = _read_dragons_spectra(path)
        assert spectra is not None
        assert len(spectra) == 2
        labels = {label for label, _ in spectra}
        assert labels == {"multi [SCI,1]", "multi [SCI,2]"}

    def test_companions_are_matched_by_extver_with_shuffled_hdus(self, tmp_path):
        path = tmp_path / "apertures.fits"
        data = np.arange(1, 5, dtype="float64")
        hdus = {"SCI": [], VARIANCE_EXTENSION: [], QUALITY_EXTENSION: []}
        for ver in (1, 2):
            sci = fits.ImageHDU(data=data, header=_linear_wcs_header(data), name="SCI")
            var = fits.ImageHDU(
                data=np.full(4, 4.0 * ver**2, dtype="float32"), name="VAR"
            )
            dq = fits.ImageHDU(data=np.full(4, ver - 1, dtype="uint16"), name="DQ")
            for hdu in (sci, var, dq):
                hdu.ver = ver
            hdus["SCI"].append(sci)
            hdus[VARIANCE_EXTENSION].append(var)
            hdus[QUALITY_EXTENSION].append(dq)
        ordered = [fits.PrimaryHDU(), *hdus["SCI"]]
        ordered += [*hdus[VARIANCE_EXTENSION][::-1], *hdus[QUALITY_EXTENSION]]
        fits.HDUList(ordered).writeto(path)

        spectra = dict(_read_dragons_spectra(path))
        first, second = spectra["apertures [SCI,1]"], spectra["apertures [SCI,2]"]
        np.testing.assert_allclose(first.uncertainty.array, 2.0)
        np.testing.assert_allclose(second.uncertainty.array, 4.0)
        assert not first.mask.any()
        assert second.mask.all()

    def test_sci_without_companions_has_no_uncertainty_or_mask(self, tmp_path):
        path = tmp_path / "plain.fits"
        data = np.arange(5, dtype="float64")
        sci = fits.ImageHDU(
            data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
        )
        fits.HDUList([fits.PrimaryHDU(), sci]).writeto(path)

        spectrum = _read_dragons_spectra(path)[0][1]
        assert spectrum.uncertainty is None
        assert spectrum.mask is None

    def test_headers_reach_meta_from_a_file(self, tmp_path):
        path = tmp_path / "meta.fits"
        data = np.arange(5, dtype="float64")
        sci = fits.ImageHDU(data=data, header=_linear_wcs_header(data), name="SCI")
        sci.header["OBJECT"] = ("HD 1234", "target")
        primary = fits.PrimaryHDU()
        primary.header["INSTRUME"] = "GMOS-N"
        fits.HDUList([primary, sci]).writeto(path)

        meta = _read_dragons_spectra(path)[0][1].meta
        assert meta["OBJECT"] == "HD 1234"
        assert meta[COMMENTCARD_KEY]["OBJECT"] == "target"
        assert meta[PRIHDR_KEY]["INSTRUME"] == "GMOS-N"

    def test_gwcs_extension_is_matched_by_extver(self, tmp_path):
        path = tmp_path / "gwcs.fits"
        wcs_hdu, model = _chebyshev_wcs_hdu(extver=1)
        data = np.ones(10)
        sci = fits.ImageHDU(data=data, header=_linear_wcs_header(data), name="SCI")
        sci.ver = 1
        fits.HDUList([fits.PrimaryHDU(), sci, wcs_hdu]).writeto(path)

        spectrum = _read_dragons_spectra(path)[0][1]
        np.testing.assert_allclose(
            spectrum.spectral_axis.to_value(u.nm), model(np.arange(10))
        )

    def test_unparsable_wcs_extension_still_returns_spectrum(self, tmp_path):
        path = tmp_path / "badwcs.fits"
        data = np.arange(5, dtype="float64")
        sci = fits.ImageHDU(data=data, header=_linear_wcs_header(data), name="SCI")
        col = fits.Column(name="other", format="A4", array=np.array(["abcd"]))
        bad = fits.TableHDU.from_columns([col], name="WCS")
        fits.HDUList([fits.PrimaryHDU(), sci, bad]).writeto(path)

        spectrum = _read_dragons_spectra(path)[0][1]
        np.testing.assert_allclose(spectrum.spectral_axis.value, np.arange(1, 6))

    def test_2d_sci_extension_is_read(self, tmp_path):
        path = tmp_path / "spec2d.fits"
        data = np.zeros((4, 6), dtype="float64")
        sci = fits.ImageHDU(
            data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
        )
        fits.HDUList([fits.PrimaryHDU(), sci]).writeto(path)

        spectra = _read_dragons_spectra(path)
        assert spectra is not None
        assert spectra[0][1].flux.ndim == 2

    @pytest.mark.parametrize("sky", [True, False])
    def test_2d_sci_keeps_the_aperture_in_meta(self, tmp_path, sky):
        path = tmp_path / "ap.fits"
        _write_2d_with_aperture(path, sky=sky)

        meta = _read_dragons_spectra(path)[0][1].meta
        assert meta[APERTURES_META_KEY] == [
            {
                "number": 1,
                "degree": 2,
                "coeffs": list(APERTURE_COEFFS),
                "domain": APERTURE_DOMAIN,
                "lower": -4.0,
                "upper": 4.0,
                "sky_subtracted": sky,
            }
        ]

    def test_2d_sci_keeps_every_aperture_sorted_by_number(self, tmp_path):
        path = tmp_path / "two.fits"
        _write_2d_with_aperture(path, two=True)

        apertures = _read_dragons_spectra(path)[0][1].meta[APERTURES_META_KEY]
        assert [a["number"] for a in apertures] == [1, 2]
        assert apertures[1]["coeffs"] == list(SECOND_COEFFS)
        assert (apertures[1]["lower"], apertures[1]["upper"]) == (-3.0, 3.0)

    def test_1d_sci_never_gets_aperture(self, tmp_path):
        path = tmp_path / "ap1d.fits"
        data = np.arange(5, dtype="float64")
        sci = fits.ImageHDU(
            data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
        )
        fits.HDUList([fits.PrimaryHDU(), sci, _aperture_hdu()]).writeto(path)

        meta = _read_dragons_spectra(path)[0][1].meta
        assert APERTURES_META_KEY not in meta

    def test_aperture_with_other_extver_is_ignored(self, tmp_path):
        path = tmp_path / "ver.fits"
        data, _ = _ridge_image()
        sci = fits.ImageHDU(
            data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
        )
        fits.HDUList([fits.PrimaryHDU(), sci, _aperture_hdu(extver=2)]).writeto(path)

        meta = _read_dragons_spectra(path)[0][1].meta
        assert APERTURES_META_KEY not in meta

    def test_malformed_aperture_keeps_the_spectrum(self, tmp_path):
        path = tmp_path / "bad.fits"
        _write_2d_with_aperture(path, columns=("number", "c0", "aper_lower"))

        spectra = _read_dragons_spectra(path)
        assert spectra is not None
        assert APERTURES_META_KEY not in spectra[0][1].meta

    def test_aperture_survives_display_axis_conversion(self, tmp_path):
        path = tmp_path / "disp.fits"
        _write_2d_with_aperture(path)

        spectrum = _read_dragons_spectra(path)[0][1]
        converted = _with_display_spectral_axis(spectrum)
        assert converted.meta[APERTURES_META_KEY] == spectrum.meta[APERTURES_META_KEY]

    def test_unreadable_sci_extension_is_skipped(self, tmp_path, monkeypatch):
        path = tmp_path / "multi.fits"
        data = np.arange(5, dtype="float64")
        hdus = [fits.PrimaryHDU()]
        for ver in (1, 2):
            sci = fits.ImageHDU(
                data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
            )
            sci.ver = ver
            hdus.append(sci)
        fits.HDUList(hdus).writeto(path)

        real = jdaviz_app._dragons_hdu_to_spectrum
        monkeypatch.setattr(
            jdaviz_app,
            "_dragons_hdu_to_spectrum",
            lambda hdu, **kw: None if hdu.ver == 2 else real(hdu, **kw),
        )

        spectra = _read_dragons_spectra(path)
        assert spectra is not None
        assert [label for label, _ in spectra] == ["multi [SCI,1]"]

    def test_all_sci_extensions_unreadable_returns_none(self, tmp_path, monkeypatch):
        path = tmp_path / "spec.fits"
        data = np.arange(5, dtype="float64")
        sci = fits.ImageHDU(
            data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
        )
        fits.HDUList([fits.PrimaryHDU(), sci]).writeto(path)

        monkeypatch.setattr(
            jdaviz_app, "_dragons_hdu_to_spectrum", lambda hdu, **kw: None
        )
        assert _read_dragons_spectra(path) is None


class _FakeProcessor:
    """Processor stand-in that records its calls and returns no results."""

    calls: list = []

    def process_data(self, dataproduct):
        type(self).calls.append(dataproduct)
        return []


def _table_fits_bytes() -> bytes:
    """FITS with an empty primary and a ``wavelength``/``flux`` table, no SCI."""
    table = fits.BinTableHDU.from_columns(
        [
            fits.Column(
                name="wavelength", format="D", array=np.linspace(5000, 6000, 8)
            ),
            fits.Column(name="flux", format="D", array=np.arange(8, dtype=float)),
        ]
    )
    table.header["CUNIT1"] = "Angstrom"
    buffer = io.BytesIO()
    fits.HDUList([fits.PrimaryHDU(), table]).writeto(buffer)
    return buffer.getvalue()


class TestReadProcessorSpectra:
    @pytest.mark.django_db
    def test_uses_the_configured_processor(self):
        _FakeProcessor.calls = []
        dp = DataProductFactory()
        with override_settings(
            DATA_PROCESSORS={"spectroscopy": f"{__name__}._FakeProcessor"}
        ):
            assert _read_processor_spectra(dp) == []
        assert _FakeProcessor.calls == [dp]

    @pytest.mark.django_db
    def test_falls_back_to_tom_processor_without_the_key(self, monkeypatch):
        _FakeProcessor.calls = []
        monkeypatch.setattr(
            tom_spectroscopy_processor, "SpectroscopyProcessor", _FakeProcessor
        )
        dp = DataProductFactory()
        with override_settings(DATA_PROCESSORS={}):
            assert _read_processor_spectra(dp) == []
        assert _FakeProcessor.calls == [dp]

    @pytest.mark.django_db
    def test_goats_processor_reads_a_table_without_sci(self):
        dp = DataProductFactory(
            data=factory.django.FileField(data=_table_fits_bytes(), filename="t.fits")
        )
        with override_settings(DATA_PROCESSORS={"spectroscopy": GOATS_PROCESSOR}):
            path, spectra, error = _resolve_spectra(str(dp.pk))
        assert error is None
        assert len(spectra) == 1
        assert spectra[0][1].flux.size == 8
        # Analyze only reads: nothing may be persisted.
        assert ReducedDatum.objects.count() == 0


class TestResolveSpectra:
    def test_no_pk_returns_all_none(self):
        assert _resolve_spectra(None) == (None, None, None)

    @pytest.mark.django_db
    def test_unknown_pk_returns_error(self):
        path, spectra, error = _resolve_spectra("999999")
        assert path is None and spectra is None
        assert "not found" in error

    @pytest.mark.django_db
    def test_non_numeric_pk_returns_error(self):
        path, spectra, error = _resolve_spectra("not-a-pk")
        assert path is None and spectra is None
        assert "not found" in error

    @pytest.mark.django_db
    def test_missing_file_on_disk_returns_error(self, monkeypatch):
        dp = DataProductFactory()
        # Remove the backing file so the on-disk existence check fails.
        Path(dp.data.path).unlink()
        path, spectra, error = _resolve_spectra(str(dp.pk))
        assert path is None and spectra is None
        assert "missing on disk" in error

    @pytest.mark.django_db
    def test_dataproduct_without_file_returns_error(self):
        dp = DataProductFactory()
        dp.data = ""
        dp.save()
        path, spectra, error = _resolve_spectra(str(dp.pk))
        assert path is None and spectra is None
        assert "no associated file" in error

    @pytest.mark.django_db
    def test_processor_error_falls_back_to_path(self, monkeypatch):
        dp = DataProductFactory()
        monkeypatch.setattr(jdaviz_app, "_read_dragons_spectra", lambda p: None)

        def boom(dp):
            raise RuntimeError("corrupt file")

        monkeypatch.setattr(jdaviz_app, "_read_processor_spectra", boom)

        path, spectra, error = _resolve_spectra(str(dp.pk))
        # A processor crash is not fatal: jdaviz's own loaders get to try path.
        assert error is None
        assert spectra is None
        assert path is not None

    @pytest.mark.django_db
    def test_dragons_reader_result_is_returned(self, monkeypatch):
        dp = DataProductFactory()
        labelled = [("lbl", _spectrum(1))]
        monkeypatch.setattr(jdaviz_app, "_read_dragons_spectra", lambda p: labelled)

        path, spectra, error = _resolve_spectra(str(dp.pk))
        assert error is None
        assert spectra is labelled
        assert path is not None

    @pytest.mark.django_db
    def test_falls_back_to_path_when_no_reader_handles_file(self, monkeypatch):
        dp = DataProductFactory()
        monkeypatch.setattr(jdaviz_app, "_read_dragons_spectra", lambda p: None)
        monkeypatch.setattr(jdaviz_app, "_read_processor_spectra", lambda dp: [])

        path, spectra, error = _resolve_spectra(str(dp.pk))
        # No reader handled it: caller is told to try jdaviz's own loaders on path.
        assert error is None
        assert spectra is None
        assert path is not None

    @pytest.mark.django_db
    def test_processor_spectra_get_indexed_labels_when_multiple(self, monkeypatch):
        dp = DataProductFactory()
        monkeypatch.setattr(jdaviz_app, "_read_dragons_spectra", lambda p: None)
        monkeypatch.setattr(
            jdaviz_app,
            "_read_processor_spectra",
            lambda dp: [_spectrum(1), _spectrum(1)],
        )

        path, spectra, error = _resolve_spectra(str(dp.pk))
        assert error is None
        assert len(spectra) == 2
        labels = [label for label, _ in spectra]
        assert labels == [f"{path.stem} [0]", f"{path.stem} [1]"]

    @pytest.mark.django_db
    def test_single_processor_spectrum_uses_stem_label(self, monkeypatch):
        dp = DataProductFactory()
        monkeypatch.setattr(jdaviz_app, "_read_dragons_spectra", lambda p: None)
        monkeypatch.setattr(
            jdaviz_app, "_read_processor_spectra", lambda dp: [_spectrum(1)]
        )

        path, spectra, error = _resolve_spectra(str(dp.pk))
        assert error is None
        assert len(spectra) == 1
        assert spectra[0][0] == path.stem


def _login_key(user):
    """Log ``user`` in with the test client and return the session key."""
    client = Client()
    client.force_login(user)
    return client.session.session_key


def _viewer(dataproduct):
    """A user allowed to view ``dataproduct``'s target."""
    user = UserFactory()
    assign_perm("tom_targets.view_target", user, dataproduct.target)
    return user


class TestResolveSpectraForSession:
    SENTINEL = (Path("/x"), None, None)

    @pytest.fixture(autouse=True)
    def _stub(self, monkeypatch):
        monkeypatch.setattr(jdaviz_app, "_resolve_spectra", lambda pk: self.SENTINEL)

    @pytest.mark.django_db
    def test_superuser_opens_private_target(self):
        dp = DataProductFactory()
        key = _login_key(UserFactory(is_superuser=True))
        assert _resolve_spectra_for_session(str(dp.pk), key) == self.SENTINEL

    @pytest.mark.django_db
    def test_user_without_permission_gets_not_found(self):
        dp = DataProductFactory()
        key = _login_key(UserFactory())
        assert _resolve_spectra_for_session(str(dp.pk), key) == (
            None,
            None,
            NOT_FOUND_MESSAGE.format(pk=str(dp.pk)),
        )

    @pytest.mark.django_db
    def test_user_with_view_permission_is_allowed(self):
        dp = DataProductFactory()
        key = _login_key(_viewer(dp))
        assert _resolve_spectra_for_session(str(dp.pk), key) == self.SENTINEL

    @pytest.mark.django_db
    def test_public_target_is_allowed_without_permission(self):
        dp = DataProductFactory()
        dp.target.permissions = Target.Permissions.PUBLIC
        dp.target.save()
        key = _login_key(UserFactory())
        assert _resolve_spectra_for_session(str(dp.pk), key) == self.SENTINEL

    @pytest.mark.django_db
    def test_unknown_pk_has_same_message_as_forbidden(self):
        dp = DataProductFactory()
        key = _login_key(UserFactory())
        forbidden = _resolve_spectra_for_session(str(dp.pk), key)
        missing = _resolve_spectra_for_session(str(dp.pk + 1000), key)
        assert forbidden[2] == NOT_FOUND_MESSAGE.format(pk=str(dp.pk))
        assert missing[2] == NOT_FOUND_MESSAGE.format(pk=str(dp.pk + 1000))
        assert forbidden[2].replace(str(dp.pk), "N") == missing[2].replace(
            str(dp.pk + 1000), "N"
        )

    @pytest.mark.django_db
    @pytest.mark.parametrize("key", [None, "does-not-exist"])
    def test_no_session_is_not_found(self, key):
        dp = DataProductFactory()
        assert _resolve_spectra_for_session(str(dp.pk), key)[2] == (
            NOT_FOUND_MESSAGE.format(pk=str(dp.pk))
        )

    @pytest.mark.django_db
    def test_no_pk_keeps_no_pk_result(self, monkeypatch):
        monkeypatch.undo()
        assert _resolve_spectra_for_session(None, None) == (None, None, None)


class TestMessages:
    def test_unsupported_message(self):
        assert UNSUPPORTED_MESSAGE == (
            "Could not load {name} as a spectrum. It may not be spectroscopic data "
            "(e.g. a calibration frame, or a format jdaviz does not recognize), or "
            "the file may be damaged."
        )

    def test_open_failed_message(self):
        assert OPEN_FAILED_MESSAGE == (
            "Could not open this file in Analyze. Reload the page to try again."
        )


class TestResolveSpectraTimed:
    def test_unexpected_error_returns_open_failed_and_logs(self, monkeypatch, caplog):
        def boom(pk, session_key):
            raise RuntimeError("boom")

        monkeypatch.setattr(jdaviz_app, "_resolve_spectra_for_session", boom)
        with caplog.at_level("ERROR", logger=jdaviz_app.logger.name):
            result = _resolve_spectra_timed("1", None)
        assert result == (None, None, OPEN_FAILED_MESSAGE)
        assert any(r.levelname == "ERROR" for r in caplog.records)

    # The resolver runs in a worker thread, which needs committed rows.
    @pytest.mark.django_db(transaction=True)
    def test_unreadable_folder_returns_open_failed(self, monkeypatch):
        dp = DataProductFactory()
        key = _login_key(_viewer(dp))
        target = Path(dp.data.path)
        real_exists = Path.exists

        def exists(self):
            if self == target:
                raise PermissionError("denied")
            return real_exists(self)

        monkeypatch.setattr(Path, "exists", exists)
        assert _resolve_spectra_timed(str(dp.pk), key) == (
            None,
            None,
            OPEN_FAILED_MESSAGE,
        )

    @pytest.mark.django_db(transaction=True)
    def test_hidden_product_is_not_found_end_to_end(self):
        dp = DataProductFactory()
        key = _login_key(UserFactory())
        assert _resolve_spectra_timed(str(dp.pk), key) == (
            None,
            None,
            NOT_FOUND_MESSAGE.format(pk=str(dp.pk)),
        )


class TestBuildViewer:
    PATH = Path("/data/spec.fits")

    def test_failure_returns_open_failed_and_logs(self, monkeypatch, caplog):
        def boom():
            raise RuntimeError("no app")

        monkeypatch.setattr(jdaviz_app, "_create_app", boom)
        with caplog.at_level("ERROR", logger=jdaviz_app.logger.name):
            assert _build_viewer(self.PATH, None) == (None, OPEN_FAILED_MESSAGE)
        assert any(r.levelname == "ERROR" for r in caplog.records)

    def test_success_returns_what_build_specviz_returns(self, monkeypatch):
        fake = _FakeApp()
        monkeypatch.setattr(jdaviz_app, "_create_app", lambda: fake)
        assert _build_viewer(self.PATH, None) == (fake, None)


class TestCallOffEventLoop:
    def test_returns_result(self):
        assert _call_off_event_loop(lambda: 42) == 42

    def test_propagates_exception(self):
        def boom():
            raise ValueError("nope")

        with pytest.raises(ValueError, match="nope"):
            _call_off_event_loop(boom)

    def test_closes_db_connections_after_call(self, monkeypatch):
        closed = []
        monkeypatch.setattr(connections, "close_all", lambda: closed.append(True))
        _call_off_event_loop(lambda: None)
        assert closed == [True]

    def test_closes_db_connections_even_on_error(self, monkeypatch):
        closed = []
        monkeypatch.setattr(connections, "close_all", lambda: closed.append(True))

        def boom():
            raise RuntimeError("db exploded")

        with pytest.raises(RuntimeError):
            _call_off_event_loop(boom)
        assert closed == [True]


class TestLoaderFormats:
    """The format strings are resolved by jdaviz at runtime, so pin them here."""

    def test_formats_exist_in_jdaviz(self):
        from jdaviz.core.registries import (  # noqa: PLC0415
            loader_importer_registry,
        )

        registered = loader_importer_registry.members
        assert FORMAT_1D in registered
        assert FORMAT_2D in registered


class TestForgetApp:
    def test_removes_the_app_from_the_registry(self, monkeypatch):
        keep, drop = object(), object()
        registry = [keep, drop]
        monkeypatch.setattr(jdaviz_app.jdaviz, "get_all_apps", lambda: registry)

        jdaviz_app._forget_app(drop)

        assert registry == [keep]

    def test_unknown_app_is_a_noop(self, monkeypatch):
        registry = [object()]
        monkeypatch.setattr(jdaviz_app.jdaviz, "get_all_apps", lambda: registry)

        jdaviz_app._forget_app(object())

        assert len(registry) == 1

    def test_registry_failure_is_swallowed(self, monkeypatch):
        def boom():
            raise RuntimeError("no registry")

        monkeypatch.setattr(jdaviz_app.jdaviz, "get_all_apps", boom)

        jdaviz_app._forget_app(object())


class TestJdavizSolaraIsNotImported:
    """``jdaviz.solara`` must never be imported by the embedded viewer.

    It registers a global ``on_kernel_start`` hook whose kernel-close callback
    runs ``os._exit(0)``: leaving the viewer would kill the whole GOATS server.
    """

    def test_module_does_not_import_jdaviz_solara(self):
        tree = ast.parse(Path(jdaviz_app.__file__).read_text())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module)

        assert "jdaviz.solara" not in imported

    def test_no_exiting_kernel_hook_is_registered(self):
        from solara.lifecycle import _on_kernel_start_callbacks  # noqa: PLC0415

        modules = [
            getattr(getattr(entry, "callback", entry), "__module__", "")
            for entry in _on_kernel_start_callbacks
        ]
        assert "jdaviz.solara" not in modules


class TestWidget:
    def test_private_app_is_preferred(self):
        private, public = types.SimpleNamespace(), types.SimpleNamespace()
        viz = types.SimpleNamespace(_app=private, app=public)

        assert _widget(viz) is private

    def test_falls_back_to_public_app(self):
        public = types.SimpleNamespace()
        viz = types.SimpleNamespace(app=public)

        assert _widget(viz) is public


class _FakeApp:
    """Stand-in for the jdaviz app recording ``load`` calls."""

    def __init__(self, fail=False):
        self.loads = []
        self._fail = fail

    def load(self, inp, format=None, data_label=None):  # noqa: A002 -- jdaviz API
        if self._fail:
            raise RuntimeError("cannot load")
        self.loads.append((inp, format, data_label))


class TestWithDisplaySpectralAxis:
    def test_wavelength_axis_is_converted(self):
        spectrum = Spectrum(
            flux=np.arange(5.0) * u.Jy, spectral_axis=np.linspace(400, 500, 5) * u.nm
        )
        converted = _with_display_spectral_axis(spectrum)

        assert converted.spectral_axis.unit == u.Unit(SPECTRAL_DISPLAY_UNIT)
        # 1 nm is 10 Angstrom, so the values scale by ten.
        assert converted.spectral_axis.value[0] == pytest.approx(4000.0)
        assert converted.spectral_axis.value[-1] == pytest.approx(5000.0)

    def test_wcs_axis_in_metres_is_converted(self):
        header = _linear_wcs_header(np.zeros(4), ctype="AWAV")
        header["CUNIT1"] = "nm"
        spectrum = Spectrum(flux=np.zeros(4) * u.count, wcs=WCS(header))
        # astropy normalises the spectral WCS to SI before we ever see it.
        assert spectrum.spectral_axis.unit == u.m

        converted = _with_display_spectral_axis(spectrum)
        assert converted.spectral_axis.unit == u.Unit(SPECTRAL_DISPLAY_UNIT)

    def test_uncalibrated_pixel_axis_is_left_alone(self):
        spectrum = Spectrum(flux=np.zeros(5) * u.count)
        assert _with_display_spectral_axis(spectrum) is spectrum

    def test_frequency_axis_is_left_alone(self):
        spectrum = Spectrum(
            flux=np.zeros(5) * u.Jy, spectral_axis=np.linspace(1e9, 2e9, 5) * u.Hz
        )
        assert _with_display_spectral_axis(spectrum) is spectrum

    def test_uncertainty_mask_and_meta_survive(self):
        spectrum = Spectrum(
            flux=np.arange(5.0) * u.Jy,
            spectral_axis=np.linspace(400, 500, 5) * u.nm,
            uncertainty=StdDevUncertainty(np.full(5, 0.1)),
            mask=np.array([0, 0, 1, 0, 0], dtype=bool),
            meta={"origin": "test"},
        )
        converted = _with_display_spectral_axis(spectrum)

        assert converted.uncertainty.array == pytest.approx(np.full(5, 0.1))
        assert converted.mask.sum() == 1
        assert converted.meta == {"origin": "test"}

    def test_unconvertible_spectrum_is_returned_unchanged(self):
        spectrum = types.SimpleNamespace(flux=np.zeros(3))
        assert _with_display_spectral_axis(spectrum) is spectrum


def _boxcar_reference(spectrum, aperture):
    """Direct specreduce boxcar of ``spectrum`` along ``aperture`` (DRAGONS' trace)."""
    pixels = np.arange(spectrum.flux.shape[-1])
    positions = _dragons_trace(aperture)(pixels)
    trace = ArrayTrace(spectrum, positions)
    return BoxcarExtract(
        spectrum, trace, width=aperture["upper"] - aperture["lower"]
    ).spectrum


def _dragons_trace(aperture):
    model = models.Chebyshev1D(
        aperture["degree"],
        domain=aperture["domain"],
        **{f"c{i}": c for i, c in enumerate(aperture["coeffs"])},
    )
    return lambda x: model(x) + (aperture["lower"] + aperture["upper"]) / 2


class TestSeedDragonsExtraction:
    LABEL = "ridge"

    def _build(self, tmp_path, sky, two=False):
        path = tmp_path / f"{self.LABEL}.fits"
        _write_2d_with_aperture(path, sky=sky, two=two)
        spectra = _read_dragons_spectra(path)
        return _build_specviz(path, spectra), spectra

    def _labels(self, viz):
        return [data.label for data in viz._app.data_collection]

    def test_sky_subtracted_loads_one_1d_per_aperture(self, tmp_path):
        (viz, load_error), spectra = self._build(tmp_path, True, two=True)
        assert load_error is None

        labels = self._labels(viz)
        assert labels == [
            self.LABEL,
            f"{self.LABEL} (aperture 1)",
            f"{self.LABEL} (aperture 2)",
        ]
        spectrum = spectra[0][1]
        for aperture in spectrum.meta[APERTURES_META_KEY]:
            number = aperture["number"]
            loaded = viz._app.data_collection[
                f"{self.LABEL} (aperture {number})"
            ].get_object()
            expected = _boxcar_reference(spectrum, aperture)
            assert loaded.flux.value == pytest.approx(expected.flux.value)
            assert loaded.uncertainty is not None
            assert APERTURES_META_KEY not in loaded.meta
        # Aperture 1 sits on the bright ridge (~376), aperture 2 on the faint one.
        first = viz._app.data_collection[f"{self.LABEL} (aperture 1)"].get_object()
        second = viz._app.data_collection[f"{self.LABEL} (aperture 2)"].get_object()
        assert np.all(first.flux.value[50:150] > 300)
        assert np.all(second.flux.value[50:150] < 150)

    def test_sky_subtracted_seeds_the_plugin_without_extracting(self, tmp_path):
        (viz, _), spectra = self._build(tmp_path, True, two=True)

        plugin = viz.plugins["2D Spectral Extraction"]
        assert plugin.trace_type.selected == "Chebyshev"
        assert plugin.trace_order == 2
        assert plugin.trace_dataset.selected == self.LABEL
        assert plugin.trace_window == 4
        assert plugin.ext_type.selected == "Boxcar"
        assert plugin.ext_width == pytest.approx(8.0)
        assert plugin.ext_dataset.selected == self.LABEL
        _, trace = _ridge_image()
        assert plugin.trace_pixel == pytest.approx(float(trace(99.5)))
        assert not any("auto-ext" in label for label in self._labels(viz))

    def test_the_1d_viewer_shows_every_aperture(self, tmp_path):
        (viz, _), _ = self._build(tmp_path, True, two=True)

        viewer = viz._app.get_viewer("1D Spectrum")
        shown = {layer.layer.label for layer in viewer.layers}
        assert {f"{self.LABEL} (aperture 1)", f"{self.LABEL} (aperture 2)"} <= shown

    def test_a_failing_aperture_is_skipped(self, tmp_path, monkeypatch, caplog):
        real = jdaviz_app._extract_dragons_aperture

        def flaky(spectrum, aperture):
            if aperture["number"] == 1:
                raise RuntimeError("boom")
            return real(spectrum, aperture)

        monkeypatch.setattr(jdaviz_app, "_extract_dragons_aperture", flaky)
        with caplog.at_level("INFO", logger=jdaviz_app.logger.name):
            (viz, load_error), _ = self._build(tmp_path, True, two=True)

        assert load_error is None
        assert self._labels(viz) == [self.LABEL, f"{self.LABEL} (aperture 2)"]
        assert "Could not extract aperture 1" in caplog.text

    @pytest.mark.parametrize("two", [False, True])
    def test_not_sky_subtracted_replaces_the_auto_extraction(self, tmp_path, two):
        (viz, load_error), _ = self._build(tmp_path, False, two=two)
        assert load_error is None

        assert self._labels(viz) == [self.LABEL, f"{self.LABEL} (auto-ext)"]
        plugin = viz.plugins["2D Spectral Extraction"]
        assert plugin.trace_type.selected == "Chebyshev"
        assert plugin.trace_order == 2
        assert plugin.trace_window == 4
        assert plugin.ext_type.selected == "Boxcar"
        assert plugin.ext_width == pytest.approx(8.0)
        assert plugin.ext_dataset.selected == "From Plugin"

        flux = viz._app.data_collection[f"{self.LABEL} (auto-ext)"].get_object().flux
        # Gaussian (A=100, sigma=1.5) sums to ~376; the fainter ridge would give ~113.
        middle = flux.value[50:150]
        assert np.all(middle > 300)
        assert np.all(middle < 420)

    def test_seeding_failure_keeps_jdaviz_auto_extraction(self, tmp_path, monkeypatch):
        def boom(*args, **kwargs):
            raise RuntimeError("boom")

        monkeypatch.setattr(jdaviz_app, "_seed_extraction_plugin", boom)
        (viz, load_error), _ = self._build(tmp_path, False)
        assert load_error is None
        assert self._labels(viz) == [self.LABEL, f"{self.LABEL} (auto-ext)"]
        assert viz.plugins["2D Spectral Extraction"].trace_type.selected == "Flat"

    def test_without_aperture_jdaviz_auto_extracts(self, tmp_path):
        path = tmp_path / "plain.fits"
        data, _ = _ridge_image()
        sci = fits.ImageHDU(
            data=data, header=_linear_wcs_header(data), name=SCIENCE_EXTENSION
        )
        fits.HDUList([fits.PrimaryHDU(), sci]).writeto(path)

        viz, load_error = _build_specviz(path, _read_dragons_spectra(path))
        assert load_error is None
        assert self._labels(viz) == ["plain", "plain (auto-ext)"]
        assert viz.plugins["2D Spectral Extraction"].trace_type.selected == "Flat"


class TestFinishLoad:
    @staticmethod
    def _spectrum(ctype=None, mask=True, n=20, ndim=1):
        shape = (n,) if ndim == 1 else (10, n)
        data = np.ones(shape)
        kwargs = {}
        if mask:
            bad = np.zeros(shape, dtype=bool)
            bad[..., 3] = True
            kwargs["mask"] = bad
        if ctype is not None:
            kwargs["meta"] = {"CTYPE1": ctype}
        return Spectrum(
            flux=data * u.count, wcs=WCS(_linear_wcs_header(data)), **kwargs
        )

    @staticmethod
    def _record(monkeypatch):
        sent = []
        original = jdaviz_app._create_app

        def create():
            viz = original()
            viz._app.hub.subscribe(viz._app, SnackbarMessage, handler=sent.append)
            return viz

        monkeypatch.setattr(jdaviz_app, "_create_app", create)
        return sent

    def test_mask_is_loaded_but_not_drawn(self):
        viz, error = _build_specviz(Path("s.fits"), [("s", self._spectrum())])
        assert error is None
        assert viz._app.data_collection["s"].get_component("mask").data.sum() == 1
        viewers = [
            v for v in viz._app._viewer_store.values() if hasattr(v, "display_mask")
        ]
        assert viewers
        assert not any(v.display_mask for v in viewers)

    def test_air_wavelengths_send_one_snackbar(self, monkeypatch):
        sent = self._record(monkeypatch)
        spectra = [(f"s{i}", self._spectrum("AWAV")) for i in range(3)]
        _, error = _build_specviz(Path("s.fits"), spectra)
        assert error is None
        assert [m.text for m in sent].count(AIR_WAVELENGTH_MESSAGE) == 1
        assert AIR_WAVELENGTH_MESSAGE == (
            "Wavelengths in this file are in air. Select an air line list in "
            "Line Lists to mark lines at the right positions."
        )

    def test_air_wavelengths_2d_send_snackbar(self, monkeypatch):
        sent = self._record(monkeypatch)
        spectra = [("s", self._spectrum("AWAV", ndim=2, n=40))]
        _, error = _build_specviz(Path("s.fits"), spectra)
        assert error is None
        assert [m.text for m in sent].count(AIR_WAVELENGTH_MESSAGE) == 1

    @pytest.mark.parametrize("ctype", ["WAVE", None])
    def test_other_wavelengths_send_no_snackbar(self, monkeypatch, ctype):
        sent = self._record(monkeypatch)
        _, error = _build_specviz(Path("s.fits"), [("s", self._spectrum(ctype))])
        assert error is None
        assert AIR_WAVELENGTH_MESSAGE not in [m.text for m in sent]

    def test_failing_broadcast_does_not_fail_the_load(self, monkeypatch):
        def boom(*args, **kwargs):
            raise RuntimeError("boom")

        monkeypatch.setattr(jdaviz_app, "SnackbarMessage", boom)
        _, error = _build_specviz(Path("s.fits"), [("s", self._spectrum("AWAV"))])
        assert error is None


class TestBuildSpecviz:
    PATH = Path("spec.fits")

    def test_1d_spectra_load_as_1d_format(self, monkeypatch):
        fake = _FakeApp()
        monkeypatch.setattr(jdaviz_app, "_create_app", lambda: fake)
        s1, s2 = _spectrum(1), _spectrum(1)

        viz, load_error = _build_specviz(self.PATH, [("a", s1), ("b", s2)])
        assert viz is fake
        assert load_error is None
        assert fake.loads == [(s1, FORMAT_1D, "a"), (s2, FORMAT_1D, "b")]

    def test_no_spectra_uses_jdaviz_loader_on_path(self, monkeypatch):
        fake = _FakeApp()
        monkeypatch.setattr(jdaviz_app, "_create_app", lambda: fake)

        viz, load_error = _build_specviz(self.PATH, None)
        assert viz is fake
        assert load_error is None
        # No format: jdaviz resolves the loader from the file itself.
        assert fake.loads == [(str(self.PATH), None, None)]

    def test_2d_spectrum_loads_as_2d_format(self, monkeypatch):
        fake = _FakeApp()
        monkeypatch.setattr(jdaviz_app, "_create_app", lambda: fake)
        s2d = _spectrum(2)

        viz, load_error = _build_specviz(self.PATH, [("img", s2d)])
        assert viz is fake
        assert load_error is None
        assert fake.loads == [(s2d, FORMAT_2D, "img")]

    def test_mixed_spectra_keep_their_own_format(self, monkeypatch):
        fake = _FakeApp()
        monkeypatch.setattr(jdaviz_app, "_create_app", lambda: fake)
        s2d, s1d = _spectrum(2), _spectrum(1)

        viz, load_error = _build_specviz(self.PATH, [("img", s2d), ("trace", s1d)])
        assert load_error is None
        assert fake.loads == [
            (s2d, FORMAT_2D, "img"),
            (s1d, FORMAT_1D, "trace"),
        ]

    def _failing_then_clean(self, monkeypatch):
        """Patch ``_create_app`` so the first app fails to load and the next is clean.

        Returns ``(created, forgotten)``: the apps handed out, and the ones passed
        to ``_forget_app``.
        """
        pending = [_FakeApp(fail=True), _FakeApp()]
        created, forgotten = [], []

        def factory():
            app = pending.pop(0)
            created.append(app)
            return app

        monkeypatch.setattr(jdaviz_app, "_create_app", factory)
        monkeypatch.setattr(jdaviz_app, "_forget_app", forgotten.append)
        return created, forgotten

    def test_1d_load_failure_returns_clean_viewer_and_reports(self, monkeypatch):
        created, forgotten = self._failing_then_clean(monkeypatch)

        viz, load_error = _build_specviz(self.PATH, None)
        # The app that failed is discarded: it may hold half-resolved data.
        assert len(created) == 2
        assert viz is created[1]
        # ...and dropped from jdaviz's registry, so a failure retains one app.
        assert forgotten == [created[0]]
        assert load_error == UNSUPPORTED_MESSAGE.format(name=self.PATH.name)

    def test_2d_load_failure_returns_clean_viewer_and_reports(self, monkeypatch):
        created, forgotten = self._failing_then_clean(monkeypatch)

        viz, load_error = _build_specviz(self.PATH, [("img", _spectrum(2))])
        assert len(created) == 2
        assert viz is created[1]
        assert forgotten == [created[0]]
        assert load_error == UNSUPPORTED_MESSAGE.format(name=self.PATH.name)
