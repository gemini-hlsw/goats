/**
 * A static utility class that provides basic string formatting helpers
 * commonly used to convert enum-style keys into human-readable labels.
 *
 * These methods are used to display labels in forms and UI components
 * with proper capitalization and spacing.
 */

class Formatters {
  /** Joins filter names: en space, middle dot, en space. */
  static FILTER_SEPARATOR = "\u2002\u00b7\u2002";

  /**
   * The short name of a filter.
   *
   * @param {string} filter - The GPP filter value.
   * @param {Object} [labels] - Display name by filter value.
   * @returns {string} The label, else the title-cased value.
   */
  static filterName(filter, labels) {
    return labels?.[filter] ?? Formatters.titleCaseFromUnderscore(String(filter));
  }

  /**
   * Replaces all underscores in the string with spaces.
   *
   * @param {string} text - The input string.
   * @returns {string} The transformed string with spaces.
   */
  static replaceUnderscore(text) {
    return text.replace(/_/g, " ");
  }

  /**
   * Capitalizes the first letter of the string and lowercases the rest.
   *
   * @param {string} text - The input string.
   * @returns {string} The transformed string.
   */
  static capitalizeFirstLetter(text) {
    return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
  }

  /**
   * Extracts the discovery survey suffix from a GOATS subtitle.
   * Subtitles written by GOATS look like "GOATS:<version>[:<survey>]".
   *
   * @param {*} subtitle - The observation subtitle.
   * @returns {string} The survey, or an empty string when there is none.
   */
  static discoverySurveyFromSubtitle(subtitle) {
    if (typeof subtitle !== "string") return "";
    const parts = subtitle.split(":");
    if (parts[0] !== "GOATS" || parts.length < 3) return "";
    return parts.slice(2).join(":").trim();
  }

  /**
   * Converts an underscore-separated string to title case.
   * Capitalizes the first letter of each word and lowercases the rest.
   *
   * @param {string} text - The input string.
   * @returns {string} The title-cased string.
   */
  static titleCaseFromUnderscore(text) {
    return text
      .split("_")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(" ");
  }

  /**
   * Names an observing mode as people write it, e.g. "GMOS_NORTH_IFU" as
   * "GMOS North IFU": the instrument and focal plane acronyms keep their
   * capitals.
   *
   * @param {string} mode - The observing mode, as GPP names it.
   * @returns {string} The name of the mode.
   */
  static observingModeName(mode) {
    const acronyms = new Set(["GMOS", "GNIRS", "GHOST", "IGRINS", "IFU", "MOS"]);
    return String(mode ?? "")
      .split("_")
      .map((word) =>
        acronyms.has(word) ? word : word.charAt(0) + word.slice(1).toLowerCase(),
      )
      .join(" ");
  }
}
