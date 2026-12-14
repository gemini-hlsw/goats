/**
 * Shows the number of active downloads on the navbar icon, as the bell does.
 *
 * @param {number} activeDownloads - The number of active downloads.
 */
const updateNavbarDownloadLink = (activeDownloads) => {
  const downloadBadge = document.getElementById("downloadBadge");
  if (!downloadBadge) return;

  downloadBadge.textContent = activeDownloads > 9 ? "9+" : activeDownloads;
  downloadBadge.classList.toggle("d-none", activeDownloads === 0);
};

/**
 * Shows the empty message while the downloads panel has no rows.
 */
const updateDownloadsEmpty = () => {
  const container = document.getElementById("downloadTasksBanner");
  const empty = document.getElementById("noDownloadsMessage");
  if (!container || !empty) return;

  empty.classList.toggle("d-none", container.childElementCount > 0);
};

/** Raw ids of the downloads still running, from the WebSocket and the server. */
const activeDownloadIds = new Set();

/** Raw ids of the downloads this page saw finish, so an old snapshot cannot revive them. */
const finishedDownloadIds = new Set();

/**
 * Updates or creates a download progress item in the DOM.
 * A missing item is created first; then the same update applies to every item, so one
 * that arrives already finished is coloured and removed after some seconds.
 * Newly created items are prepended to the container.
 *
 * @param {Object} downloadProgress - The download progress information.
 */
const sanitizeDomId = (value) => String(value || "").replace(/[^A-Za-z0-9\-_:.]/g, "_");

const updateDownloadProgress = (downloadProgress) => {
  const container = document.getElementById("downloadTasksBanner");
  const rawUniqueId = String(downloadProgress.unique_id);
  const safeUniqueId = sanitizeDomId(downloadProgress.unique_id);
  let downloadItem = document.getElementById(safeUniqueId);
  const finished = downloadProgress.done || downloadProgress.error;

  if (finished) {
    activeDownloadIds.delete(rawUniqueId);
    finishedDownloadIds.add(rawUniqueId);
  } else {
    activeDownloadIds.add(rawUniqueId);
  }
  updateNavbarDownloadLink(activeDownloadIds.size);

  // If the item doesn't exist, create it.
  if (!downloadItem) {
    downloadItem = document.createElement("div");
    downloadItem.setAttribute("id", safeUniqueId);
    downloadItem.className = "download-row";

    const kind = document.createElement("span");
    kind.className = "download-kind kind-info";
    kind.setAttribute("aria-hidden", "true");
    const icon = document.createElement("i");
    icon.className = "fa-solid fa-file-arrow-down";
    kind.appendChild(icon);

    const body = document.createElement("div");
    body.className = "download-body";

    const title = document.createElement("div");
    title.className = "download-title";
    title.textContent = downloadProgress.label || "";

    const progress = document.createElement("div");
    progress.className = "progress download-progress";
    progress.setAttribute("aria-label", "Downloading");
    progress.setAttribute("aria-valuenow", "100");
    progress.setAttribute("aria-valuemin", "0");
    progress.setAttribute("aria-valuemax", "100");
    progress.setAttribute("role", "status");

    const progressBar = document.createElement("div");
    progressBar.id = `${safeUniqueId}-progressBar`;
    progressBar.className = "progress-bar placeholder-wave text-bg-primary";
    progressBar.style.width = "100%";
    progress.appendChild(progressBar);

    const meta = document.createElement("div");
    meta.className = "download-meta";

    const downloadedBytesSmall = document.createElement("span");
    downloadedBytesSmall.id = `${safeUniqueId}-downloadedBytes`;

    const statusSmall = document.createElement("span");
    statusSmall.id = `${safeUniqueId}-status`;

    meta.appendChild(downloadedBytesSmall);
    meta.appendChild(statusSmall);

    body.appendChild(title);
    body.appendChild(progress);
    body.appendChild(meta);

    downloadItem.appendChild(kind);
    downloadItem.appendChild(body);

    container.prepend(downloadItem);
    updateDownloadsEmpty();
  }

  if (downloadProgress.downloaded_bytes != null) {
    document.getElementById(`${safeUniqueId}-downloadedBytes`).textContent =
      downloadProgress.downloaded_bytes;
  }
  if (downloadProgress.status != null) {
    document.getElementById(`${safeUniqueId}-status`).textContent = downloadProgress.status;
  }

  // Colour the progress bar once finished.
  if (finished) {
    const progressBarDiv = document.getElementById(`${safeUniqueId}-progressBar`);
    progressBarDiv.classList.replace(
      "text-bg-primary",
      downloadProgress.error ? "text-bg-danger" : "text-bg-secondary"
    );
    progressBarDiv.classList.remove("placeholder-wave");

    // Remove after 5 seconds.
    setTimeout(() => {
      downloadItem.remove();
      updateDownloadsEmpty();
    }, 5000);
  }
};

/**
 * Loads the state of the user's downloads from the server, which saves every update
 * before sending it. Called whenever the WebSocket (re)connects, so the panel is
 * complete after a page load or a dropped connection, and shows how the downloads
 * shown as running ended while the page was not listening.
 */
const fetchOngoingTasks = async () => {
  if (!document.getElementById("downloadTasksBanner")) return;

  try {
    const params = new URLSearchParams();
    activeDownloadIds.forEach((id) => params.append("unique_id", id));
    const response = await fetch(`/api/ongoing-tasks/?${params}`);

    // An expired session is redirected to the login page, not refused.
    if (!response.ok || response.redirected) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const tasks = await response.json();
    tasks.forEach((task) => {
      // Already seen finishing; the snapshot may be older than that.
      if (finishedDownloadIds.has(String(task.unique_id))) return;
      const shown = document.getElementById(sanitizeDomId(task.unique_id));
      // The WebSocket keeps shown rows up to date.
      if (shown && !task.done && !task.error) return;
      updateDownloadProgress(task);
    });
  } catch (error) {
    console.error("Error:", error);
  }
};
