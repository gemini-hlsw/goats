"""Solara app that embeds a jdaviz spectral viewer for a GOATS DataProduct.

This module is served by Solara and mounted into the GOATS ASGI application
under the ``/jdaviz`` prefix (see the project ``asgi.py``). A request to
``/jdaviz/?dataproduct=<pk>`` loads that DataProduct's file into jdaviz's
top-level ("deconfigged") app for interactive analysis, as a 1D or a 2D
spectrum. It backs the "Analyze" button in the data product visualizer.

Solara selects this module through the ``SOLARA_APP`` environment variable,
which :func:`goats_tom.jdaviz_asgi.init_solara` sets to ``"goats_tom.jdaviz_app"``.

.. note::
    Access is gated on an authenticated Django session: the dispatcher in
    :func:`goats_tom.jdaviz_asgi.mount_jdaviz` rejects every HTTP and websocket
    request under ``/jdaviz`` unless it carries the session of an active user.
    A data product is then opened only if its target is visible to that user, the
    same rule as the target page; otherwise it reports "not found".
"""

from __future__ import annotations

import logging
import os
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as _FuturesTimeoutError
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs

import astropy.units as u
import ipygoldenlayout
import ipysplitpanes
import ipyvue
import jdaviz
import numpy as np
import solara
from astropy.io import fits
from astropy.modeling import models
from astropy.nddata import StdDevUncertainty
from astropy.wcs import WCS
from jdaviz.app import custom_components
from jdaviz.core.events import SnackbarMessage
from jdaviz.utils import PRIHDR_KEY, standardize_metadata
from specreduce.extract import BoxcarExtract
from specreduce.tracing import ArrayTrace
from specutils import Spectrum

from goats_tom.jdaviz_asgi import DATAPRODUCT_PARAM

__all__ = ["Page"]

logger = logging.getLogger(__name__)

#: FITS extension holding the science flux in DRAGONS/Gemini MEF spectra.
SCIENCE_EXTENSION = "SCI"

#: FITS extension holding the flux variance (same EXTVER as its ``SCI``).
VARIANCE_EXTENSION = "VAR"

#: FITS extension holding the data-quality bitmask (same EXTVER as its ``SCI``).
QUALITY_EXTENSION = "DQ"

#: FITS extension holding DRAGONS' serialized gWCS (same EXTVER as its ``SCI``).
WCS_EXTENSION = "WCS"

#: FITS extension holding DRAGONS' extraction apertures (same EXTVER as its ``SCI``).
APERTURE_EXTENSION = "APERTURE"

#: Private ``meta`` key (hidden by jdaviz's Metadata plugin) with all aperture traces.
APERTURES_META_KEY = "_dragons_apertures"

#: Processor used when ``DATA_PROCESSORS`` has no ``"spectroscopy"`` entry.
DEFAULT_SPECTROSCOPY_PROCESSOR = (
    "tom_dataproducts.processors.spectroscopy_processor.SpectroscopyProcessor"
)

#: User-facing message when a file cannot be loaded as a spectrum (1D or 2D).
UNSUPPORTED_MESSAGE = (
    "Could not load {name} as a spectrum. It may not be spectroscopic data "
    "(e.g. a calibration frame, or a format jdaviz does not recognize), or the "
    "file may be damaged."
)

#: Message for a missing data product; also used for one the user cannot see.
NOT_FOUND_MESSAGE = "Data product {pk!r} not found."

#: User-facing message for an unexpected failure opening a file (details are logged).
OPEN_FAILED_MESSAGE = (
    "Could not open this file in Analyze. Reload the page to try again."
)

#: Snackbar shown when a DRAGONS file has air wavelengths (``CTYPE1 = "AWAV"``).
AIR_WAVELENGTH_MESSAGE = (
    "Wavelengths in this file are in air. Select an air line list in Line Lists "
    "to mark lines at the right positions."
)

#: Unit the spectral axis is displayed in, matching the TOM spectrum plots.
#: Without this jdaviz shows the WCS unit, which wcslib normalises to SI metres.
SPECTRAL_DISPLAY_UNIT = "Angstrom"

#: jdaviz loader formats. The top-level app resolves the loader from the input,
#: so an ambiguous ``Spectrum`` (1D and 2D both match) must say which one it is.
FORMAT_1D = "1D Spectrum"
FORMAT_2D = "2D Spectrum"

#: Environment variable overriding the worker pool size (see :func:`_pool_size`).
MAX_WORKERS_ENV = "GOATS_JDAVIZ_MAX_WORKERS"

#: Maximum seconds a single FITS file open/read may take before it is abandoned.
#: Generous enough for a large MEF on a slow disk, short enough that the fallback
#: still gets a turn within :data:`_WORKER_TIMEOUT`.
_FITS_TIMEOUT = 45.0

#: Maximum seconds the overall data-resolution worker may run before giving up.
#: Budgeted to nest the stages: ``_FITS_TIMEOUT`` for the DRAGONS reader plus a
#: comparable slice for the ``SpectroscopyProcessor`` fallback. Kept well under
#: two minutes because the caller blocks a Solara render thread while waiting.
_WORKER_TIMEOUT = 90.0


def _pool_size() -> int:
    """Return the worker-pool size, honouring :data:`MAX_WORKERS_ENV`.

    Defaults to ``2x`` the CPU count, capped at 16.

    The cap is about the *work*, not the database: GOATS runs on SQLite, which
    serialises access to one file, so extra threads never multiply query
    throughput. What they do parallelise is the expensive part -- reading FITS and
    running the ``SpectroscopyProcessor`` -- which is CPU- and disk-bound, hence a
    modest multiple of the CPU count rather than a large I/O-style pool.

    Deployments that need a different trade-off can override it via the
    environment.
    """
    override = os.environ.get(MAX_WORKERS_ENV)
    if override:
        try:
            return max(1, int(override))
        except ValueError:
            logger.warning(
                "Ignoring invalid %s=%r; falling back to the default pool size.",
                MAX_WORKERS_ENV,
                override,
            )
    return min(16, (os.cpu_count() or 4) * 2)


#: Shared worker pool for off-event-loop DB/file reads (reused across requests).
_executor = ThreadPoolExecutor(
    max_workers=_pool_size(),
    thread_name_prefix="goats-jdaviz",
)

#: Dedicated pool for blocking FITS reads, kept separate from :data:`_executor`
#: so a stalled file read cannot consume the slots shared with DB queries. Sized
#: to match :data:`_executor` because every ``_executor`` worker can be waiting on
#: one of these -- a smaller pool here would just move the bottleneck. These
#: threads touch no ORM, so they cost no database connections.
#:
#: Note that a read that exceeds :data:`_FITS_TIMEOUT` is only *abandoned*: the
#: thread cannot be killed and keeps its slot until the read returns. A stalled
#: mount can therefore exhaust this pool for the life of the process, after which
#: every DRAGONS read times out and the viewer falls back to the processor.
_io_executor = ThreadPoolExecutor(
    max_workers=_pool_size(),
    thread_name_prefix="goats-jdaviz-io",
)


def _call_off_event_loop(
    func: Callable[[], Any], timeout: float = _WORKER_TIMEOUT
) -> Any:
    """Run a synchronous, DB-touching callable in a loop-free worker thread.

    Solara renders inside an asyncio event loop, where Django refuses synchronous
    ORM access (``SynchronousOnlyOperation``). Running ``func`` on the shared
    worker pool gives it a context with no running event loop.

    Parameters
    ----------
    func : callable
        Zero-argument callable to run off the event loop.
    timeout : float
        Maximum seconds to wait for ``func`` to complete. Raises
        ``concurrent.futures.TimeoutError`` if the deadline is exceeded.

    Returns
    -------
    Any
        Whatever ``func`` returns. Exceptions raised by ``func`` propagate to the
        caller.
    """
    # Imported lazily so this module stays importable without Django configured.
    from django.db import connections  # noqa: PLC0415

    def worker() -> Any:
        try:
            return func()
        finally:
            # Close this thread's database connections so they are not leaked.
            connections.close_all()

    return _executor.submit(worker).result(timeout=timeout)


def _query_param(search: str | None, name: str) -> str | None:
    """Return the first value of query parameter ``name`` from a search string."""
    if not search:
        return None
    values = parse_qs(search).get(name)
    return values[0] if values else None


def _read_processor_spectra(dataproduct: Any) -> list:
    """Reduce a DataProduct to 1D spectra with the configured spectroscopy processor.

    The class is the one in ``settings.DATA_PROCESSORS["spectroscopy"]`` (the one
    the "Plot" button runs), falling back to TOM's ``SpectroscopyProcessor``. Only
    ``process_data`` is called, so nothing is written to the database. The
    serialized output is rebuilt into ``specutils.Spectrum`` objects with
    ``SpectrumSerializer.deserialize``.

    Parameters
    ----------
    dataproduct : tom_dataproducts.models.DataProduct
        The data product to process.

    Returns
    -------
    list of specutils.Spectrum
        One spectrum per serialized result (usually a single element).
    """
    # Imported lazily so this module stays importable without Django configured.
    from django.conf import settings  # noqa: PLC0415
    from django.utils.module_loading import import_string  # noqa: PLC0415
    from tom_dataproducts.processors.data_serializers import (  # noqa: PLC0415
        SpectrumSerializer,
    )

    dotted_path = getattr(settings, "DATA_PROCESSORS", {}).get(
        "spectroscopy", DEFAULT_SPECTROSCOPY_PROCESSOR
    )
    results = import_string(dotted_path)().process_data(dataproduct)
    serializer = SpectrumSerializer()
    return [serializer.deserialize(serialized) for _, serialized, _ in results]


def _resolve_spectra(
    pk: str | None,
) -> tuple[Path | None, list | None, str | None]:
    """Resolve a DataProduct primary key to spectra (or a path) for jdaviz.

    Tries, in order: the DRAGONS ``SCI`` reader (keeps the real nm WCS), then
    the configured spectroscopy processor (the one the "Plot" button uses). If both
    decline, the file path is returned so the caller can fall back to jdaviz's
    own loaders (which cover the many specutils formats: JWST, SDSS, ECSV, ...).

    Parameters
    ----------
    pk : str or None
        The DataProduct primary key from the URL.

    Returns
    -------
    tuple
        A ``(path, spectra, error)`` triple. ``spectra`` is a list of
        ``(label, specutils.Spectrum)`` when our readers handled the file, else
        ``None`` (the caller should try jdaviz's loaders with ``path``).
        ``error`` is set only for hard failures (missing data product/file). All
        three are ``None`` when no primary key was supplied.
    """
    # Imported lazily so this module stays importable without Django configured.
    from tom_dataproducts.models import DataProduct  # noqa: PLC0415

    if not pk:
        return None, None, None

    try:
        dataproduct = DataProduct.objects.get(pk=pk)
    except (DataProduct.DoesNotExist, ValueError, TypeError):
        return None, None, NOT_FOUND_MESSAGE.format(pk=pk)

    if not dataproduct.data:
        return None, None, f"Data product {pk} has no associated file."

    path = Path(dataproduct.data.path)
    if not path.exists():
        return None, None, f"File for data product {pk} is missing on disk."

    # DRAGONS MEF: read every SCI extension directly to keep its real (nm)
    # wavelength WCS. Handles multi-aperture/multi-order 1D spectra (several SCI
    # extensions) and 2D spectra (a 2D SCI image), which the processor cannot.
    dragons = _read_dragons_spectra(path)
    if dragons:
        return path, dragons, None

    # Otherwise reduce to 1D with the configured spectroscopy processor.
    try:
        spectra = _read_processor_spectra(dataproduct)
    except Exception as exc:
        logger.info("Processor could not read %s: %s", path.name, exc)
        spectra = None

    if not spectra:
        # Let jdaviz try its own loaders (specutils formats) on the raw file.
        return path, None, None

    multiple = len(spectra) > 1
    labelled = [
        (f"{path.stem} [{index}]" if multiple else path.stem, spectrum)
        for index, spectrum in enumerate(spectra)
    ]
    return path, labelled, None


def _dragons_hdu_to_spectrum(
    hdu: Any,
    var_hdu: Any | None = None,
    dq_hdu: Any | None = None,
    wcs_hdu: Any | None = None,
    primary_header: Any | None = None,
    aperture_hdu: Any | None = None,
) -> Any | None:
    """Build a specutils ``Spectrum`` from a single DRAGONS ``SCI`` HDU.

    Works for both 1D (extracted) and 2D (rectified) ``SCI`` images: the flux
    keeps the HDU's WCS, so its real wavelength axis (nm for DRAGONS) survives.
    ``VAR`` becomes a ``StdDevUncertainty`` (sqrt of the variance, in the flux unit)
    and ``DQ`` a boolean mask (``True`` where the bitmask is non-zero). A companion
    that is missing or whose shape differs from ``SCI`` is ignored.

    When ``wcs_hdu`` holds DRAGONS' exact gWCS it replaces the (approximate) header
    WCS; if it cannot be parsed or used, the header WCS is used. The ``SCI`` header
    (and the primary header, if given) become the spectrum's ``meta`` so jdaviz's
    Metadata plugin shows them.

    Parameters
    ----------
    hdu : astropy.io.fits.ImageHDU
        A ``SCI`` image HDU (1D or 2D data).
    var_hdu : astropy.io.fits.ImageHDU, optional
        The ``VAR`` HDU with the same ``EXTVER`` as ``hdu``.
    dq_hdu : astropy.io.fits.ImageHDU, optional
        The ``DQ`` HDU with the same ``EXTVER`` as ``hdu``.
    wcs_hdu : astropy.io.fits.TableHDU, optional
        The ``WCS`` table HDU with the same ``EXTVER`` as ``hdu``.
    primary_header : astropy.io.fits.Header, optional
        The file's primary header, exposed under ``meta[PRIHDR_KEY]``.
    aperture_hdu : astropy.io.fits.BinTableHDU, optional
        The ``APERTURE`` table with the same ``EXTVER`` as ``hdu``; for a 2D ``SCI``
        all its apertures are kept in ``meta[APERTURES_META_KEY]``.

    Returns
    -------
    specutils.Spectrum or None
        The spectrum, or ``None`` if the HDU could not be turned into one.
    """
    header = hdu.header
    try:
        flux_unit = u.Unit(header["BUNIT"]) if header.get("BUNIT") else u.count
    except (ValueError, KeyError):
        flux_unit = u.count
    try:
        flux = hdu.data.astype("float64") * flux_unit
        kwargs = {}
        try:
            kwargs["meta"] = standardize_metadata(header)
            if primary_header is not None:
                kwargs["meta"][PRIHDR_KEY] = standardize_metadata(primary_header)
        except Exception as exc:  # noqa: BLE001 -- metadata is optional.
            logger.info("Could not read FITS headers as metadata: %s", exc)
            kwargs.pop("meta", None)
        if flux.ndim == 2:
            apertures = _dragons_apertures(aperture_hdu, primary_header)
            if apertures is not None:
                kwargs.setdefault("meta", {})[APERTURES_META_KEY] = apertures
        variance = _companion_data(var_hdu, flux.shape, VARIANCE_EXTENSION)
        if variance is not None:
            with np.errstate(invalid="ignore"):
                # No unit: it inherits the flux unit (BUNIT of VAR is not squared).
                kwargs["uncertainty"] = StdDevUncertainty(
                    np.sqrt(variance.astype("float64"))
                )
        quality = _companion_data(dq_hdu, flux.shape, QUALITY_EXTENSION)
        if quality is not None:
            # Boolean: jdaviz does ``flux[~mask]``, which would flip bits on integers.
            kwargs["mask"] = quality != 0
        gwcs = _dragons_gwcs(wcs_hdu)
        if gwcs is not None:
            try:
                return Spectrum(flux=flux, wcs=gwcs, **kwargs)
            except Exception as exc:  # noqa: BLE001 -- use the header WCS instead.
                logger.info("Could not use the gWCS extension: %s", exc)
        return Spectrum(flux=flux, wcs=WCS(header), **kwargs)
    except Exception as exc:  # noqa: BLE001 -- malformed WCS/data: fall back.
        logger.info("Could not read SCI extension as a spectrum: %s", exc)
        return None


def _dragons_apertures(
    hdu: Any | None, primary_header: Any | None
) -> list[dict] | None:
    """Return every aperture of a DRAGONS ``APERTURE`` table as plain dicts.

    Parameters
    ----------
    hdu : astropy.io.fits.BinTableHDU or None
        The ``APERTURE`` extension, if the file has one.
    primary_header : astropy.io.fits.Header or None
        The file's primary header; ``SKYCORR`` there means the data are sky-subtracted.

    Returns
    -------
    list of dict or None
        One dict per row, sorted by ``number``, with ``number``, ``degree``,
        ``coeffs``, ``domain``, ``lower``, ``upper`` and ``sky_subtracted``;
        ``None`` if the table is missing, empty or malformed.
    """
    if hdu is None or hdu.data is None:
        return None
    try:
        names = hdu.data.columns.names
        coeff_names = sorted(
            (n for n in names if n.startswith("c") and n[1:].isdigit()),
            key=lambda n: int(n[1:]),
        )
        header = hdu.header
        domain = (float(header["DOMAIN_START"]), float(header["DOMAIN_END"]))
        sky_subtracted = primary_header is not None and "SKYCORR" in primary_header
        apertures = [
            {
                "number": int(row["number"]),
                "degree": len(coeff_names) - 1,
                "coeffs": [float(row[n]) for n in coeff_names],
                "domain": domain,
                "lower": float(row["aper_lower"]),
                "upper": float(row["aper_upper"]),
                "sky_subtracted": sky_subtracted,
            }
            for row in hdu.data
        ]
        if not apertures:
            return None
        return sorted(apertures, key=lambda aperture: aperture["number"])
    except Exception as exc:  # noqa: BLE001 -- the apertures are optional.
        logger.info("Could not read the APERTURE extension: %s", exc)
        return None


def _dragons_gwcs(hdu: Any | None) -> Any | None:
    """Return the gWCS stored in a DRAGONS ``WCS`` table HDU, or ``None``.

    Parameters
    ----------
    hdu : astropy.io.fits.TableHDU or None
        The ``WCS`` extension, if the file has one.
    """
    if hdu is None:
        return None
    try:
        # Lazy: astrodata is a heavy import.
        from astrodata.fits import asdftablehdu_to_wcs  # noqa: PLC0415

        return asdftablehdu_to_wcs(hdu)
    except Exception as exc:  # noqa: BLE001 -- includes ImportError.
        logger.info("Could not read the WCS extension: %s", exc)
        return None


def _companion_data(hdu: Any | None, shape: tuple, name: str) -> Any | None:
    """Return a ``VAR``/``DQ`` HDU's data if it matches ``shape``, else ``None``.

    Parameters
    ----------
    hdu : astropy.io.fits.ImageHDU or None
        The companion HDU, if the file has one.
    shape : tuple
        Shape of the ``SCI`` data it must match.
    name : str
        Extension name, used in the log message.
    """
    if hdu is None or hdu.data is None:
        return None
    if hdu.data.shape != shape:
        logger.info("Ignoring %s extension: shape does not match SCI.", name)
        return None
    return hdu.data


def _read_dragons_spectra(path: Path) -> list | None:
    """Read every DRAGONS/Gemini MEF ``SCI`` extension into specutils ``Spectrum``s.

    DRAGONS-reduced spectra are multi-extension FITS with the flux in one or more
    ``SCI`` image extensions carrying a linear wavelength WCS (plus ``VAR``/``DQ``
    and bookkeeping extensions). A file may hold several ``SCI`` extensions
    (multiple apertures/orders) and each may be 1D (extracted) or 2D (rectified).
    jdaviz's auto-loader does not recognise that layout, so the ``SCI`` extensions
    are read explicitly.

    The actual ``fits.open`` call runs in :data:`_io_executor` under a
    :data:`_FITS_TIMEOUT` deadline so a stalled network mount or corrupt file
    cannot hold a :data:`_executor` slot indefinitely. Any error while reading
    (not FITS, truncated, ...) is logged and treated as "not a DRAGONS file".

    Parameters
    ----------
    path : Path
        Path to the FITS file.

    Returns
    -------
    list of tuple or None
        ``(label, specutils.Spectrum)`` pairs, one per usable ``SCI`` extension
        (the label carries the ``SCI`` version when there is more than one). Spectra
        may be 1D or 2D (see :func:`_build_specviz`). ``None`` if the file is not a
        DRAGONS ``SCI`` spectrum (a non-FITS file such as CSV, or a FITS without a
        usable ``SCI`` extension, or an unreadable file), so the caller can fall back
        to the processor.
    """

    def _fits_read() -> list | None:
        try:
            with fits.open(path) as hdul:
                sci_hdus = [
                    hdu
                    for hdu in hdul
                    if hdu.name == SCIENCE_EXTENSION
                    and hdu.data is not None
                    and hdu.data.ndim in (1, 2)
                ]
                if not sci_hdus:
                    return None
                multiple = len(sci_hdus) > 1
                spectra = []
                companions = {(hdu.name, hdu.ver): hdu for hdu in hdul}
                for hdu in sci_hdus:
                    spectrum = _dragons_hdu_to_spectrum(
                        hdu,
                        var_hdu=companions.get((VARIANCE_EXTENSION, hdu.ver)),
                        dq_hdu=companions.get((QUALITY_EXTENSION, hdu.ver)),
                        wcs_hdu=companions.get((WCS_EXTENSION, hdu.ver)),
                        primary_header=hdul[0].header,
                        aperture_hdu=companions.get((APERTURE_EXTENSION, hdu.ver)),
                    )
                    if spectrum is None:
                        continue
                    label = f"{path.stem} [SCI,{hdu.ver}]" if multiple else path.stem
                    spectra.append((label, spectrum))
            return spectra or None
        except Exception as exc:
            # Not a FITS file (CSV) or a damaged one (truncated) -- fall back.
            logger.info("DRAGONS reader skipped %s: %s", path.name, exc)
            return None

    try:
        return _io_executor.submit(_fits_read).result(timeout=_FITS_TIMEOUT)
    except _FuturesTimeoutError:
        logger.warning(
            "FITS read timed out after %.0fs for %s; skipping DRAGONS reader.",
            _FITS_TIMEOUT,
            path.name,
        )
        return None


def _widget(viz: Any) -> Any:
    """Return the ipywidget to display for a jdaviz helper.

    The helper's public ``app`` attribute is deprecated in favour of the private
    ``_app``; prefer the latter and fall back so both keep working.
    """
    private = getattr(viz, "_app", None)
    return private if private is not None else viz.app


def _forget_app(viz: Any) -> None:
    """Drop ``viz`` from jdaviz's process-wide app registry.

    ``jdaviz.new_app`` appends every app it builds to a module-level list that is
    never pruned, so each opened viewer would stay alive for the life of the
    server process. Matching is by identity, and the whole thing is best-effort:
    the registry is private API, so failing to prune must never break the viewer.

    Parameters
    ----------
    viz : Any
        The jdaviz app to remove from the registry.
    """
    try:
        apps = jdaviz.get_all_apps()
        for index, existing in enumerate(apps):
            if existing is viz:
                del apps[index]
                return
    except Exception as exc:  # noqa: BLE001 -- pruning must never break the page.
        logger.debug("Could not drop the jdaviz app from its registry: %s", exc)


def _create_app() -> Any:
    """Create a jdaviz app configured for embedding in GOATS.

    Returns
    -------
    jdaviz.configs.deconfigged.helper.App
        The configured, empty app.
    """
    # Never set as current: the module-level jdaviz API acts on the "current"
    # app, which is process-wide state shared by every user session here.
    return jdaviz.new_app(set_as_current=False)


def _replace_failed_app(viz: Any) -> Any:
    """Return a fresh app to show instead of ``viz``, discarding the failed one.

    A failed load can leave half-resolved data behind (jdaviz's own loaders may
    import a file as the wrong thing before erroring), so the user gets an empty
    app rather than one showing whatever it managed to read. The discarded app is
    dropped from the registry so a failed load does not retain two apps.

    Parameters
    ----------
    viz : Any
        The app whose load failed.

    Returns
    -------
    Any
        A new, empty jdaviz app.
    """
    _forget_app(viz)
    return _create_app()


def _build_viewer(path: Path, spectra: list | None) -> tuple[Any | None, str | None]:
    """Run :func:`_build_specviz`, turning an unexpected failure into a message.

    Parameters
    ----------
    path : Path
        Path to the spectrum file.
    spectra : list of tuple or None
        ``(label, specutils.Spectrum)`` pairs, or ``None`` to use jdaviz's loaders.

    Returns
    -------
    tuple
        The ``(viz, load_error)`` pair from :func:`_build_specviz`, or
        ``(None, OPEN_FAILED_MESSAGE)`` if building the viewer raised (the
        traceback goes to the log).
    """
    try:
        return _build_specviz(path, spectra)
    except Exception:
        logger.exception("Could not build the Analyze viewer for %s.", path.name)
        return None, OPEN_FAILED_MESSAGE


def _spectra_are_2d(spectra: list | None) -> bool:
    """Return whether any spectrum in ``spectra`` carries 2D flux."""
    return bool(spectra) and any(spectrum.flux.ndim == 2 for _, spectrum in spectra)


def _with_display_spectral_axis(spectrum: Any) -> Any:
    """Return ``spectrum`` with its spectral axis in :data:`SPECTRAL_DISPLAY_UNIT`.

    Non-wavelength axes (pixel, frequency) are returned untouched.

    Parameters
    ----------
    spectrum : specutils.Spectrum
        Spectrum as read from the file.

    Returns
    -------
    specutils.Spectrum
        The converted spectrum, or the original one if it could not be converted.
    """
    try:
        axis = spectrum.spectral_axis
        if not axis.unit.is_equivalent(u.m):
            return spectrum
        converted = {
            "flux": spectrum.flux,
            "spectral_axis": axis.to(SPECTRAL_DISPLAY_UNIT),
            "uncertainty": spectrum.uncertainty,
            "mask": spectrum.mask,
            "meta": spectrum.meta,
        }
        if spectrum.flux.ndim > 1:
            converted["spectral_axis_index"] = spectrum.spectral_axis_index
        return Spectrum(**converted)
    except Exception as exc:  # noqa: BLE001 -- cosmetic: never block the viewer.
        logger.info("Could not convert the spectral axis: %s", exc)
        return spectrum


def _dragons_trace_model(aperture: dict) -> Any:
    """Return the Chebyshev model of ``aperture``'s trace, centred on the aperture.

    Parameters
    ----------
    aperture : dict
        Aperture parameters as stored under :data:`APERTURES_META_KEY`.

    Returns
    -------
    astropy.modeling.Model
        Maps a dispersion pixel to the trace's cross-dispersion position.
    """
    trace = models.Chebyshev1D(
        aperture["degree"],
        domain=aperture["domain"],
        **{f"c{i}": c for i, c in enumerate(aperture["coeffs"])},
    )
    centre = (aperture["lower"] + aperture["upper"]) / 2
    return trace + models.Const1D(centre)


def _seed_extraction_plugin(viz: Any, label: str, aperture: dict) -> None:
    """Set the "2D Spectral Extraction" plugin from a DRAGONS aperture.

    Parameters
    ----------
    viz : Any
        The jdaviz app with the 2D spectrum loaded as ``label``.
    label : str
        Data label of the 2D spectrum.
    aperture : dict
        Aperture parameters as stored under :data:`APERTURES_META_KEY`.
    """
    plugin = viz.plugins["2D Spectral Extraction"]
    start, end = aperture["domain"]
    width = aperture["upper"] - aperture["lower"]
    plugin.trace_dataset = label
    plugin.trace_type = "Chebyshev"
    plugin.trace_order = aperture["degree"]
    plugin.trace_pixel = float(_dragons_trace_model(aperture)((start + end) / 2))
    # specreduce fits the trace within +/- window of the guess.
    plugin.trace_window = max(1, int(np.ceil(width / 2)))
    plugin.ext_dataset = label if aperture["sky_subtracted"] else "From Plugin"
    plugin.ext_type = "Boxcar"
    plugin.ext_width = width


def _replace_auto_extraction(viz: Any, label: str) -> None:
    """Replace jdaviz's automatic 1D of ``label`` with the seeded plugin's extraction.

    Parameters
    ----------
    viz : Any
        The jdaviz app whose "2D Spectral Extraction" plugin was seeded.
    label : str
        Data label of the 2D spectrum (the 1D is ``f"{label} (auto-ext)"``).
    """
    plugin = viz.plugins["2D Spectral Extraction"]
    ext_label = f"{label} (auto-ext)"
    # The loader's auto-extraction is not tagged as the plugin's, so allow replacing it.
    results = plugin._obj.ext_add_results
    results.label_whitelist_overwrite = [*results.label_whitelist_overwrite, ext_label]
    plugin.ext_add_results.label = ext_label
    plugin.export_extract_spectrum(add_data=True)


def _extract_dragons_aperture(spectrum: Any, aperture: dict) -> Any:
    """Extract a 1D spectrum along a DRAGONS aperture with a boxcar.

    Parameters
    ----------
    spectrum : specutils.Spectrum
        The 2D spectrum as read from the file (dispersion axis last).
    aperture : dict
        Aperture parameters as stored under :data:`APERTURES_META_KEY`.

    Returns
    -------
    specutils.Spectrum
        The extracted 1D spectrum.
    """
    pixels = np.arange(spectrum.flux.shape[-1])
    trace = ArrayTrace(spectrum, _dragons_trace_model(aperture)(pixels))
    width = aperture["upper"] - aperture["lower"]
    return BoxcarExtract(spectrum, trace, width=width).spectrum


def _load_dragons_apertures(
    viz: Any, label: str, spectrum: Any, apertures: list[dict]
) -> None:
    """Load a 2D spectrum's apertures as 1D spectra and seed the plugin.

    A sky-subtracted file is loaded without jdaviz's automatic extraction and
    each aperture is extracted with DRAGONS' own trace and width. Otherwise the
    auto-extraction stays on and is replaced by the plugin's extraction of aperture
    1, because only the plugin subtracts a background.

    Parameters
    ----------
    viz : Any
        The jdaviz app.
    label : str
        Data label of the 2D spectrum.
    spectrum : specutils.Spectrum
        The 2D spectrum as read from the file.
    apertures : list of dict
        Aperture parameters as stored under :data:`APERTURES_META_KEY`.
    """
    converted = _with_display_spectral_axis(spectrum)
    sky_subtracted = apertures[0]["sky_subtracted"]
    first = next((a for a in apertures if a["number"] == 1), None)
    if sky_subtracted:
        viz.load(converted, format=FORMAT_2D, data_label=label, auto_extract=False)
        meta = {
            k: v for k, v in (spectrum.meta or {}).items() if k != APERTURES_META_KEY
        }
        for aperture in apertures:
            number = aperture["number"]
            try:
                extracted = _with_display_spectral_axis(
                    _extract_dragons_aperture(spectrum, aperture)
                )
                extracted.meta = dict(meta)
                viz.load(
                    extracted,
                    format=FORMAT_1D,
                    data_label=f"{label} (aperture {number})",
                )
            except Exception as exc:  # noqa: BLE001 -- the other apertures still load.
                logger.info(
                    "Could not extract aperture %s of %s: %s", number, label, exc
                )
        seed = first or apertures[0]
    else:
        viz.load(converted, format=FORMAT_2D, data_label=label)
        seed = first
    if seed is None:
        return
    try:
        _seed_extraction_plugin(viz, label, seed)
        if not sky_subtracted:
            _replace_auto_extraction(viz, label)
    except Exception as exc:  # noqa: BLE001 -- keep jdaviz's auto-extraction.
        logger.info("Could not seed the extraction for %s: %s", label, exc)


def _finish_load(viz: Any, spectra: list | None) -> None:
    """Announce air wavelengths once the spectra are loaded; never raises.

    Parameters
    ----------
    viz : Any
        The jdaviz app with the spectra loaded.
    spectra : list of tuple or None
        ``(label, specutils.Spectrum)`` pairs that were loaded.
    """
    try:
        if any(
            (getattr(spectrum, "meta", None) or {}).get("CTYPE1") == "AWAV"
            for _, spectrum in spectra or []
        ):
            viz._app.hub.broadcast(
                SnackbarMessage(
                    AIR_WAVELENGTH_MESSAGE,
                    color="info",
                    timeout=10000,
                    sender=viz._app,
                )
            )
    except Exception as exc:  # noqa: BLE001 -- the notice is cosmetic.
        logger.info("Could not show the air-wavelength notice: %s", exc)


def _build_specviz(path: Path, spectra: list | None) -> tuple[Any, str | None]:
    """Create the jdaviz app with the spectra (or file) loaded.

    Routing:

    * 2D spectra (a DRAGONS rectified ``SCI`` image) are loaded as ``2D
      Spectrum``, which shows the 2D frame. With DRAGONS apertures, each one is
      extracted as ``"<label> (aperture N)"`` (sky-subtracted files) or aperture 1
      replaces jdaviz's auto-extracted 1D; otherwise jdaviz auto-extracts a 1D trace.
    * everything else is loaded as ``1D Spectrum``. If ``spectra`` is provided
      (from our DRAGONS/processor readers) those are loaded; otherwise jdaviz's
      own loaders are tried on ``path`` so any specutils format jdaviz supports
      (JWST, SDSS, ECSV, tabular-fits, ...) works.

    Parameters
    ----------
    path : Path
        Path to the spectrum file.
    spectra : list of tuple or None
        ``(label, specutils.Spectrum)`` pairs, or ``None`` to use jdaviz's loaders.

    Returns
    -------
    tuple
        A ``(viz, load_error)`` pair. A viewer is always returned (so the user
        keeps the tools); ``load_error`` carries a short message if the file could
        not be loaded, instead of crashing the render.
    """
    viz = _create_app()

    if _spectra_are_2d(spectra):
        try:
            for label, spectrum in spectra:
                apertures = (getattr(spectrum, "meta", None) or {}).get(
                    APERTURES_META_KEY
                )
                if apertures and spectrum.flux.ndim == 2:
                    _load_dragons_apertures(viz, label, spectrum, apertures)
                    continue
                converted = _with_display_spectral_axis(spectrum)
                # A Spectrum matches both loaders, so the format is explicit.
                fmt = FORMAT_2D if converted.flux.ndim == 2 else FORMAT_1D
                viz.load(converted, format=fmt, data_label=label)
        except Exception as exc:
            logger.info("Could not load %s as a 2D spectrum: %s", path.name, exc)
            return _replace_failed_app(viz), UNSUPPORTED_MESSAGE.format(name=path.name)
        _finish_load(viz, spectra)
        return viz, None

    try:
        if spectra:
            for label, spectrum in spectra:
                viz.load(
                    _with_display_spectral_axis(spectrum),
                    format=FORMAT_1D,
                    data_label=label,
                )
        else:
            viz.load(str(path))
    except Exception as exc:
        logger.info("Could not load %s as a spectrum: %s", path.name, exc)
        return _replace_failed_app(viz), UNSUPPORTED_MESSAGE.format(name=path.name)
    _finish_load(viz, spectra)
    return viz, None


def _register_jdaviz_components() -> None:
    """Register the vue components jdaviz needs to render inside Solara.

    Deliberately duplicates ``create_shared_widgets`` from jdaviz's own
    ``jdaviz/solara.py`` instead of importing it: that module registers a global
    ``@solara.lab.on_kernel_start`` hook whose kernel-close callback calls
    ``os._exit(0)``. That is right for the standalone ``jdaviz`` app (closing the
    tab shuts its server down) but fatal here, where the process is the whole
    GOATS ASGI server -- leaving the viewer would kill GOATS for every user.
    **Do not replace this with an import of jdaviz.solara.**

    Registration is per Solara kernel, so the caller runs this once per kernel
    via ``solara.use_memo(..., [])`` -- a new kernel (e.g. reopening the viewer on
    another spectrum) re-mounts the component and runs it again, while re-renders
    within a kernel skip it (re-registering every render is wasted work).
    """
    ipysplitpanes.SplitPanes()
    ipygoldenlayout.GoldenLayout()
    jdaviz_dir = os.path.dirname(jdaviz.__file__)
    for name, relative_path in custom_components.items():
        ipyvue.register_component_from_file(
            None, name, os.path.join(jdaviz_dir, relative_path)
        )
    ipyvue.register_component_from_file(
        "g-viewer-tab", "container.vue", jdaviz.__file__
    )


def _inject_jdaviz_styles() -> None:
    """Inject the stylesheets jdaviz needs inside Solara (called every render).

    ``solara.Style`` is a component and must run in the render body; Solara
    reconciles repeated calls so re-renders do not stack duplicate ``<style>``
    tags.
    """
    jdaviz_dir = os.path.dirname(jdaviz.__file__)
    solara.Style(Path(jdaviz_dir) / "solara.css")


def _resolve_spectra_for_session(
    pk: str | None, session_key: str | None
) -> tuple[Path | None, list | None, str | None]:
    """Run :func:`_resolve_spectra` if the session's user may see the product.

    Parameters
    ----------
    pk : str or None
        The DataProduct primary key from the URL.
    session_key : str or None
        The Django session key of the viewer's user.

    Returns
    -------
    tuple
        The :func:`_resolve_spectra` triple, or the "not found" triple if the
        product does not exist or its target is not visible to the user.
    """
    # Imported lazily so this module stays importable without Django configured.
    from goats_tom.jdaviz_asgi import user_for_session_key  # noqa: PLC0415
    from goats_tom.visibility import can_view_dataproduct  # noqa: PLC0415

    if pk and not can_view_dataproduct(user_for_session_key(session_key), pk):
        return None, None, NOT_FOUND_MESSAGE.format(pk=pk)
    return _resolve_spectra(pk)


def _resolve_spectra_timed(
    pk: str | None, session_key: str | None
) -> tuple[Path | None, list | None, str | None]:
    """Run :func:`_resolve_spectra_for_session` under a timeout, degrading to a message.

    Failures are turned into a user-facing message instead of a broken render: the
    worker deadline expiring, SQLite refusing the read because the database is
    locked, and any other error (logged with its traceback). The database case is
    not hypothetical -- GOATS stores its data on SQLite, whose writers take a
    database-wide lock, so a background download or reduction writing DataProducts
    can stall this read until the configured busy timeout elapses and the driver
    raises.

    Returns
    -------
    tuple
        The ``(path, spectra, error)`` triple from :func:`_resolve_spectra`, or a
        triple carrying a user-facing message if the read could not be completed.
    """
    # Imported lazily so this module stays importable without Django configured.
    from django.db import OperationalError  # noqa: PLC0415

    try:
        return _call_off_event_loop(
            lambda: _resolve_spectra_for_session(pk, session_key)
        )
    except _FuturesTimeoutError:
        logger.warning("Data resolution timed out for data product %r.", pk)
        return None, None, "Timed out loading the data product — please try again."
    except OperationalError as exc:
        logger.warning(
            "Database unavailable while loading data product %r: %s", pk, exc
        )
        return (
            None,
            None,
            "The database is busy right now — please try again in a moment.",
        )
    except Exception:
        logger.exception("Could not resolve data product %r.", pk)
        return None, None, OPEN_FAILED_MESSAGE


@solara.component
def Page() -> None:
    """Render the jdaviz app for the data product identified in the URL."""
    solara.Title("GOATS · Analyze")
    _inject_jdaviz_styles()
    # Register jdaviz's shared vue components once per kernel (not every render).
    solara.use_memo(_register_jdaviz_components, [])

    # All hooks must run unconditionally (rules of hooks). The primary key is
    # passed as a query param (/jdaviz/?dataproduct=<pk>) so the Solara route
    # stays "/" -- dynamic path segments are not registered routes and would be
    # rejected by the router.
    router = solara.use_router()
    pk = _query_param(router.search, DATAPRODUCT_PARAM)

    # Resolve the spectra (data only, no widgets) during render. This touches the
    # Django ORM and the file system, so it runs off the event loop under a timeout.
    # Imported lazily so this module stays importable without Django configured.
    from django.conf import settings  # noqa: PLC0415

    session_key = (solara.lab.cookies.value or {}).get(settings.SESSION_COOKIE_NAME)
    path, spectra, error = solara.use_memo(
        lambda: _resolve_spectra_timed(pk, session_key), [pk, session_key]
    )

    # Build the jdaviz app *after* the initial render, in a use_effect. jdaviz
    # instantiates internal Solara components (file_drop, file_browser) when its
    # app is constructed; building it during render makes Solara detect and mount
    # those at the top level -- the duplicated file browser / drag-and-drop seen
    # outside the viewer. Deferring construction to an effect lets the first
    # render complete so they stay inside the app. This mirrors jdaviz's own
    # ``Jdaviz`` Solara component.
    viz_state, set_viz_state = solara.use_state((None, None))  # (viz, load_error)

    def build_viewer() -> Callable[[], None] | None:
        if path is None:
            return None
        viz, load_error = _build_viewer(path, spectra)
        set_viz_state((viz, load_error))
        if viz is None:
            return None
        # Unmounting (closing the tab, or the kernel being culled) is the only
        # chance to prune jdaviz's registry -- see :func:`_forget_app`.
        return lambda: _forget_app(viz)

    solara.use_effect(build_viewer, [pk])

    viz, load_error = viz_state

    # Always render a single stable container and only swap its children -- this
    # mirrors jdaviz's own ``Jdaviz`` Solara component. Changing the *shape* of
    # the tree between renders (early returns + ``solara.display``) makes Solara
    # tear down and remount the heavy jdaviz widget tree, which crashes
    # ipypopout's ``beforeDestroy`` ("Cannot read properties of null").
    with solara.Column():
        if error is not None:
            solara.Error(error)
        elif path is None:
            solara.Warning("No data product specified in the URL.")
        elif viz is None and load_error is not None:
            solara.Error(load_error)
        elif viz is None:
            # The effect that builds the viewer has not run yet (first render).
            solara.ProgressLinear(True)
        else:
            if load_error is not None:
                solara.Error(load_error)
            solara.display(_widget(viz))
