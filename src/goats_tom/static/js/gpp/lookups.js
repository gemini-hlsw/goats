/**
 * A static utility class that provides dictionary-style mappings
 * from enum-style string keys to human-readable labels for various
 * fields used in observation forms.
 */

class Lookups {
  static imageQuality = {
    POINT_THREE: "< 0.30",
    POINT_FOUR: "< 0.40",
    POINT_SIX: "< 0.60",
    POINT_EIGHT: "< 0.80",
    ONE_POINT_ZERO: "< 1.00",
    ONE_POINT_TWO: "< 1.20",
    ONE_POINT_FIVE: "< 1.50",
    TWO_POINT_ZERO: "< 2.00",
  };

  static cloudExtinction = {
    ZERO: "0.00 mag",
    POINT_ONE: "< 0.10 mag",
    POINT_THREE: "< 0.30 mag",
    POINT_FIVE: "< 0.50 mag",
    ONE_POINT_ZERO: "< 1.00 mag",
    TWO_POINT_ZERO: "< 2.00 mag",
    THREE_POINT_ZERO: "< 3.00 mag",
  };

  /**
   * Brightness bands, by the short names Explore shows. Gaia's G is named with
   * Gaia, so it does not read as Sloan's g.
   */
  static brightnessBand = {
    SLOAN_U: "u",
    SLOAN_G: "g",
    SLOAN_R: "r",
    SLOAN_I: "i",
    SLOAN_Z: "z",
    U: "U",
    B: "B",
    V: "V",
    R: "R",
    I: "I",
    Y: "Y",
    J: "J",
    H: "H",
    K: "K",
    L: "L",
    M: "M",
    N: "N",
    Q: "Q",
    AP: "AP",
    GAIA: "Gaia G",
    GAIA_BP: "Gaia BP",
    GAIA_RP: "Gaia RP",
  };

  /** Brightness units, as Explore writes them. */
  static brightnessUnits = {
    VEGA_MAGNITUDE: "Vega mag",
    AB_MAGNITUDE: "AB mag",
    JANSKY: "Jy",
    W_PER_M_SQUARED_PER_UM: "W/m²/µm",
    ERG_PER_S_PER_CM_SQUARED_PER_A: "erg/s/cm²/Å",
    ERG_PER_S_PER_CM_SQUARED_PER_HZ: "erg/s/cm²/Hz",
  };

  static gmosRoi = {
    FULL_FRAME: "Full Frame",
    CCD2: "CCD2",
    CENTRAL_SPECTRUM: "Central Spectrum",
    CENTRAL_STAMP: "Central Stamp",
    CUSTOM: "Custom",
  };

  static gmosBinning = {
    ONE: "1",
    TWO: "2",
    FOUR: "4",
  };

  static gmosNorthBuiltinFpu = {
    NS0: "NS0",
    NS1: "NS1",
    NS2: "NS2",
    NS3: "NS3",
    NS4: "NS4",
    NS5: "NS5",
    LONG_SLIT_0_25: "Longslit 0.25 arcsec",
    LONG_SLIT_0_50: "Longslit 0.50 arcsec",
    LONG_SLIT_0_75: "Longslit 0.75 arcsec",
    LONG_SLIT_1_00: "Longslit 1.00 arcsec",
    LONG_SLIT_1_50: "Longslit 1.50 arcsec",
    LONG_SLIT_2_00: "Longslit 2.00 arcsec",
    LONG_SLIT_5_00: "Longslit 5.00 arcsec",
    IFU2_SLITS: "IFU2 Slits",
    IFU_BLUE: "IFU Blue",
    IFU_RED: "IFU red",
    PINHOLE: "Pinhole",
  };

  static gmosSouthBuiltinFpu = {
    NS1: "NS1",
    NS2: "NS2",
    NS3: "NS3",
    NS4: "NS4",
    NS5: "NS5",
    LONG_SLIT_0_25: "Longslit 0.25 arcsec",
    LONG_SLIT_0_50: "Longslit 0.50 arcsec",
    LONG_SLIT_0_75: "Longslit 0.75 arcsec",
    LONG_SLIT_1_00: "Longslit 1.00 arcsec",
    LONG_SLIT_1_50: "Longslit 1.50 arcsec",
    LONG_SLIT_2_00: "Longslit 2.00 arcsec",
    LONG_SLIT_5_00: "Longslit 5.00 arcsec",
    IFU2_SLITS: "IFU2 Slits",
    IFU_BLUE: "IFU Blue",
    IFU_RED: "IFU Red",
    IFU_NS2_SLITS: "IFU NS2 Slits",
    IFU_NS_BLUE: "IFU NS Blue",
    IFU_NS_RED: "IFU NS Red",
    PINHOLE: "Pinhole",
  };

  /** GMOS-N filters, by the short names GPP and Explore give them. */
  static gmosNorthFilter = {
    G_PRIME: "g",
    R_PRIME: "r",
    I_PRIME: "i",
    Z_PRIME: "z",
    Z: "Z",
    Y: "Y",
    RI: "r+i",
    GG455: "GG455",
    OG515: "OG515",
    RG610: "RG610",
    CA_T: "CaT",
    HA: "Ha",
    HA_C: "HaC",
    DS920: "DS920",
    SII: "SII",
    OIII: "OIII",
    OIIIC: "OIIIC",
    OVI: "OVI",
    OVIC: "OVIC",
    HE_II: "HeII",
    HE_IIC: "HeIIC",
    HARTMANN_A_R_PRIME: "r+HartA",
    HARTMANN_B_R_PRIME: "r+HartB",
    G_PRIME_GG455: "g+GG455",
    G_PRIME_OG515: "g+OG515",
    R_PRIME_RG610: "r+RG610",
    I_PRIME_CA_T: "i+CaT",
    Z_PRIME_CA_T: "z+CaT",
  };

  /** GMOS-S filters, by the short names GPP and Explore give them. */
  static gmosSouthFilter = {
    U_PRIME: "u",
    G_PRIME: "g",
    R_PRIME: "r",
    I_PRIME: "i",
    Z_PRIME: "z",
    Z: "Z",
    Y: "Y",
    GG455: "GG455",
    OG515: "OG515",
    RG610: "RG610",
    RG780: "RG780",
    CA_T: "CaT",
    HARTMANN_A_R_PRIME: "r+HartA",
    HARTMANN_B_R_PRIME: "r+HartB",
    G_PRIME_GG455: "g+GG455",
    G_PRIME_OG515: "g+OG515",
    R_PRIME_RG610: "r+RG610",
    I_PRIME_RG780: "i+RG780",
    I_PRIME_CA_T: "i+CaT",
    Z_PRIME_CA_T: "z+CaT",
    HA: "Ha",
    SII: "SII",
    HA_C: "HaC",
    OIII: "OIII",
    OIIIC: "OIIIC",
    OVI: "OVI",
    OVIC: "OVIC",
    HE_II: "HeII",
    HE_IIC: "HeIIC",
  };
  static gmosImagingOffsetVariant = {
    PRE_IMAGING: "pre-imaging",
    GROUPED: "grouped",
    INTERLEAVED: "interleaved",
  };

  static gmosImagingOffsets = {
    NONE: "No Offset",
    ENUMERATED: "explicit",
    UNIFORM: "uniform",
    SPIRAL: "spiral",
    RANDOM: "random",
  };

  static gmosImagingWavelengthOrder = {
    INCREASING: "increasing",
    DECREASING: "decreasing",
  };

  /** GPP keys the imaging variant payload by name, not by display label. */
  static gmosImagingVariantDataKeys = {
    PRE_IMAGING: "preImaging",
    GROUPED: "grouped",
    INTERLEAVED: "interleaved",
  };

  /** Long slit offset modes, as lucuma labels them. */
  static slitOffsetMode = {
    NOD_ALONG_SLIT: "Nod along slit",
    NOD_TO_SKY: "Nod to sky",
  };

  /** GPP sends the pre-imaging offsets as four named keys, not as a list. */
  static gmosImagingPreImagingOffsetKeys = [
    "offset1",
    "offset2",
    "offset3",
    "offset4",
  ];

  /**
   * Exposure time mode labels. These travel to the backend as-is:
   * `ExposureModeSerializer.exposureModeSelect` validates them literally, so
   * changing a label here also changes the payload.
   */
  static exposureTimeMode = {
    SIGNAL_TO_NOISE: "Signal / Noise",
    TIME_AND_COUNT: "Time & Count",
  };

  /** Guide state values; toggled with a checkbox, so they have no labels. */
  static guideState = {
    ENABLED: "ENABLED",
    DISABLED: "DISABLED",
  };

  static gmosReadMode = {
    FAST: "Fast",
    SLOW: "Slow",
  };

  static instrument = {
    GMOS_SOUTH: "GMOS South",
    GMOS_NORTH: "GMOS North",
  };

  /**
   * The λ dither GPP takes by default with each GMOS grating, in nm, the same in
   * both sites: it dithers by 0, +this and -this to fill the gaps between the
   * detector's chips (lucuma-odb, `defaultWavelengthDithersNorth` and `South`).
   */
  static gmosDefaultWavelengthDither = {
    B1200: 5,
    R831: 5,
    R600: 5,
    R400: 8,
    B480: 8,
    R150: 20,
  };

  /**
   * What each GMOS-N grating spreads over the three CCDs at once, in nm
   * (lucuma-core, `simultaneousCoverage`).
   */
  static gmosNorthGratingCoverage = {
    B1200: 164,
    R831: 235,
    R600: 328,
    B480: 390,
    R400: 472,
    R150: 1219,
  };

  /** The same for GMOS-S. */
  static gmosSouthGratingCoverage = {
    B1200: 159,
    R831: 230,
    R600: 318,
    B480: 390,
    R400: 462,
    R150: 1190,
  };

  /**
   * GMOS' three Hamamatsu CCDs along the spectrum, and the gap between two of
   * them, in unbinned pixels (DRAGONS, `tile_gaps`), and the size of a pixel on
   * the sky in arcseconds.
   */
  static gmosNorthCcds = { chip: 2048, gap: 67, pixelScale: 0.0807 };
  static gmosSouthCcds = { chip: 2048, gap: 61, pixelScale: 0.08 };

  /** The side of GMOS' square imaging field of view, in arcseconds (5.5′). */
  static gmosImagingFieldSize = 330;

  /** Short names, as Explore shows them in its configuration tables. */
  static instrumentShortName = {
    GMOS_SOUTH: "GMOS-S",
    GMOS_NORTH: "GMOS-N",
  };

  /** Workflow states, in the order the form offers them. */
  static workflowState = {
    READY: "Ready",
    DEFINED: "Defined",
    INACTIVE: "Inactive",
    ONGOING: "Ongoing",
    SUSPENDED: "Suspended",
    COMPLETED: "Completed",
    UNAPPROVED: "Unapproved",
    UNDEFINED: "Undefined",
  };

  /** The focal plane of an observing mode, as Explore shows it. */
  static observingModeFpu = {
    GMOS_NORTH_LONG_SLIT: "LongSlit",
    GMOS_SOUTH_LONG_SLIT: "LongSlit",
    GMOS_NORTH_IMAGING: "Imaging",
    GMOS_SOUTH_IMAGING: "Imaging",
  };
}
