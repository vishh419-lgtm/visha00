(() => {
  "use strict";

  const STORAGE_KEYS = {
    users: "medReminderUsers",
    session: "medReminderSession",
    medicines: "medReminderMedicines",
    alertSettings: "medReminderAlertSettings"
  };

  const DEFAULT_USERS = [
    { username: "nurse1", password: "1234" },
    { username: "nurse2", password: "5678" }
  ];

  const REMINDER_INTERVAL_MS = 30 * 1000;
  const SMS_API_ENDPOINT = "http://localhost:5001/api/send-sms";
  let reminderTimerId = null;
  let hasShownSmsFailure = false;

  function readJson(key, fallbackValue) {
    try {
      const rawValue = localStorage.getItem(key);
      return rawValue ? JSON.parse(rawValue) : fallbackValue;
    } catch (_error) {
      return fallbackValue;
    }
  }

  function writeJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function seedUsers() {
    const users = readJson(STORAGE_KEYS.users, null);
    if (!Array.isArray(users) || users.length === 0) {
      writeJson(STORAGE_KEYS.users, DEFAULT_USERS);
    }
  }

  function getUsers() {
    return readJson(STORAGE_KEYS.users, []);
  }

  function getSession() {
    return readJson(STORAGE_KEYS.session, null);
  }

  function setSession(username) {
    writeJson(STORAGE_KEYS.session, {
      username,
      loginAt: new Date().toISOString()
    });
  }

  function clearSession() {
    localStorage.removeItem(STORAGE_KEYS.session);
  }

  function getMedicines() {
    const medicines = readJson(STORAGE_KEYS.medicines, []);
    return Array.isArray(medicines) ? medicines : [];
  }

  function saveMedicines(medicines) {
    writeJson(STORAGE_KEYS.medicines, medicines);
  }

  function getAlertSettings() {
    const settings = readJson(STORAGE_KEYS.alertSettings, {
      phoneNumber: "",
      smsEnabled: false
    });

    return {
      phoneNumber: typeof settings.phoneNumber === "string" ? settings.phoneNumber : "",
      smsEnabled: Boolean(settings.smsEnabled)
    };
  }

  function saveAlertSettings(settings) {
    writeJson(STORAGE_KEYS.alertSettings, {
      phoneNumber: settings.phoneNumber,
      smsEnabled: settings.smsEnabled
    });
  }

  function isValidE164Phone(phoneNumber) {
    return /^\+[1-9]\d{7,14}$/.test(phoneNumber);
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTime(timeValue) {
    const [rawHour, rawMinute] = String(timeValue).split(":");
    const hour = Number(rawHour);
    const minute = Number(rawMinute);

    if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
      return "-";
    }

    const ampm = hour >= 12 ? "PM" : "AM";
    const hour12 = hour % 12 || 12;
    return `${hour12}:${String(minute).padStart(2, "0")} ${ampm}`;
  }

  function toMinutes(timeValue) {
    const [rawHour, rawMinute] = String(timeValue).split(":");
    const hour = Number(rawHour);
    const minute = Number(rawMinute);

    if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
      return null;
    }
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return null;
    }

    return hour * 60 + minute;
  }

  function getTodayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  function isDueNow(timeValue) {
    const dueMinutes = toMinutes(timeValue);
    if (dueMinutes === null) {
      return false;
    }

    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    return currentMinutes === dueMinutes;
  }

  function getTimingState(medicine) {
    if (medicine.status === "Taken") {
      return { label: "Completed", badgeClass: "taken" };
    }

    const dueMinutes = toMinutes(medicine.doseTime);
    if (dueMinutes === null) {
      return { label: "Unknown", badgeClass: "unknown" };
    }

    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    if (currentMinutes === dueMinutes) {
      return { label: "Due Now", badgeClass: "due" };
    }
    if (currentMinutes > dueMinutes) {
      return { label: "Overdue", badgeClass: "overdue" };
    }
    return { label: "Upcoming", badgeClass: "upcoming" };
  }

  function setNurseNameInUi(username) {
    const placeholders = document.querySelectorAll("[data-nurse-name]");
    placeholders.forEach((node) => {
      node.textContent = username;
    });
  }

  function requireSession() {
    const session = getSession();
    if (!session || !session.username) {
      window.location.href = "login.html";
      return null;
    }
    setNurseNameInUi(session.username);
    return session;
  }

  function logout() {
    clearSession();
    window.location.href = "login.html";
  }

  function isNotificationSupported() {
    return "Notification" in window && window.isSecureContext;
  }

  async function requestNotificationPermission() {
    if (!isNotificationSupported()) {
      return "unsupported";
    }
    if (Notification.permission === "granted" || Notification.permission === "denied") {
      return Notification.permission;
    }

    try {
      return await Notification.requestPermission();
    } catch (_error) {
      return "default";
    }
  }

  function updateNotificationButtonState() {
    const button = document.getElementById("enableNotificationsBtn");
    if (!button) {
      return;
    }

    if (!isNotificationSupported()) {
      button.textContent = "Notifications Unsupported";
      button.disabled = true;
      return;
    }

    if (Notification.permission === "granted") {
      button.textContent = "Notifications Enabled";
      button.disabled = true;
      return;
    }

    if (Notification.permission === "denied") {
      button.textContent = "Unblock Notifications";
      button.disabled = false;
      return;
    }

    button.textContent = "Enable Notifications";
    button.disabled = false;
  }

  function setupNotificationButton() {
    const button = document.getElementById("enableNotificationsBtn");
    if (!button) {
      return;
    }

    updateNotificationButtonState();
    window.addEventListener("focus", updateNotificationButtonState);

    button.addEventListener("click", async () => {
      if (!isNotificationSupported()) {
        alert("Browser notifications need HTTPS or localhost. Open this app from localhost to enable them.");
        return;
      }

      if (Notification.permission === "denied") {
        showNotificationUnblockHelp();
        return;
      }

      const permission = await requestNotificationPermission();
      updateNotificationButtonState();

      if (permission === "granted") {
        alert("Notification reminders are now enabled.");
        return;
      }

      if (permission === "denied") {
        showNotificationUnblockHelp();
      }
    });
  }

  function showNotificationUnblockHelp() {
    const host = window.location.hostname || "your site";
    const protocol = window.location.protocol;
    let browserSettingsUrl = "";
    const userAgent = navigator.userAgent;

    if (userAgent.includes("Edg/")) {
      browserSettingsUrl = "edge://settings/content/notifications";
    } else if (userAgent.includes("Chrome/")) {
      browserSettingsUrl = "chrome://settings/content/notifications";
    } else if (userAgent.includes("Firefox/")) {
      browserSettingsUrl = "about:preferences#privacy";
    }

    let message = `Notifications are blocked for ${host}.\n\nTo unblock:\n1) Click the lock icon near the address bar.\n2) Open Site settings.\n3) Set Notifications to Allow.\n4) Reload the page.`;
    if (protocol === "file:") {
      message += "\n\nAlso run the app on localhost, not file://, for reliable notifications.";
    }

    alert(message);

    if (browserSettingsUrl) {
      window.open(browserSettingsUrl, "_blank");
    }
  }

  function setupLoginPage() {
    const loginForm = document.getElementById("loginForm");
    if (!loginForm) {
      return;
    }

    const currentSession = getSession();
    if (currentSession && currentSession.username) {
      window.location.href = "index.html";
      return;
    }

    seedUsers();

    const errorNode = document.getElementById("loginError");
    loginForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      const username = document.getElementById("username").value.trim();
      const password = document.getElementById("password").value;

      if (!username || !password) {
        errorNode.textContent = "Enter both username and password.";
        return;
      }

      const isValidUser = getUsers().some(
        (user) => user.username === username && user.password === password
      );

      if (!isValidUser) {
        errorNode.textContent = "Invalid username or password.";
        return;
      }

      errorNode.textContent = "";
      setSession(username);
      await requestNotificationPermission();
      window.location.href = "index.html";
    });
  }

  function setupAlertSettingsForm() {
    const form = document.getElementById("alertSettingsForm");
    if (!form) {
      return;
    }

    const phoneInput = document.getElementById("smsNumberInput");
    const smsEnabledInput = document.getElementById("smsEnabledInput");
    const messageNode = document.getElementById("smsSettingsMessage");

    if (!phoneInput || !smsEnabledInput || !messageNode) {
      return;
    }

    const settings = getAlertSettings();
    phoneInput.value = settings.phoneNumber;
    smsEnabledInput.checked = settings.smsEnabled;

    form.addEventListener("submit", (event) => {
      event.preventDefault();

      const phoneNumber = phoneInput.value.trim();
      const smsEnabled = smsEnabledInput.checked;

      if (smsEnabled && !isValidE164Phone(phoneNumber)) {
        messageNode.textContent = "Enter a valid mobile number like +15551234567.";
        messageNode.className = "message error-text";
        return;
      }

      saveAlertSettings({ phoneNumber, smsEnabled });
      messageNode.textContent = smsEnabled
        ? `SMS reminders enabled for ${phoneNumber}.`
        : "SMS reminders disabled.";
      messageNode.className = "message success-text";
    });
  }

  async function sendSmsReminder(dueNow) {
    const settings = getAlertSettings();

    if (!settings.smsEnabled || !settings.phoneNumber) {
      return;
    }
    if (!isValidE164Phone(settings.phoneNumber)) {
      return;
    }

    const bodyText = dueNow
      .map(
        (medicine) =>
          `${medicine.patientName} (Room ${medicine.roomNumber}) - ${medicine.medicineName} now`
      )
      .join("; ");

    const smsMessage = `Medicine Reminder: ${bodyText}`;

    try {
      const response = await fetch(SMS_API_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: settings.phoneNumber,
          message: smsMessage
        })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || "Unable to send SMS.");
      }

      hasShownSmsFailure = false;
    } catch (error) {
      if (!hasShownSmsFailure) {
        alert(`SMS reminder failed: ${error.message} Start SMS server and check Twilio settings.`);
        hasShownSmsFailure = true;
      }
    }
  }

  function renderRecentList() {
    const listNode = document.getElementById("recentList");
    if (!listNode) {
      return;
    }

    const medicines = getMedicines()
      .slice()
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 8);

    if (medicines.length === 0) {
      listNode.innerHTML = '<p class="muted">No schedules yet.</p>';
      return;
    }

    listNode.innerHTML = medicines
      .map(
        (medicine) => `
          <article class="list-item">
            <div><strong>${escapeHtml(medicine.patientName)}</strong> (Room ${escapeHtml(medicine.roomNumber)})</div>
            <div>${escapeHtml(medicine.medicineName)} at ${formatTime(medicine.doseTime)}</div>
            <div class="small-note">Status: ${escapeHtml(medicine.status)}</div>
          </article>
        `
      )
      .join("");
  }

  function setupAddPage() {
    const form = document.getElementById("addMedicineForm");
    if (!form) {
      return;
    }

    const session = requireSession();
    if (!session) {
      return;
    }

    const logoutButton = document.getElementById("logoutBtn");
    if (logoutButton) {
      logoutButton.addEventListener("click", logout);
    }
    setupNotificationButton();
    setupAlertSettingsForm();
    startReminderService();

    const messageNode = document.getElementById("formMessage");

    form.addEventListener("submit", (event) => {
      event.preventDefault();

      const roomNumber = document.getElementById("roomNumber").value.trim();
      const patientName = document.getElementById("patientName").value.trim();
      const medicineName = document.getElementById("medicineName").value.trim();
      const doseTime = document.getElementById("doseTime").value;

      if (!roomNumber || !patientName || !medicineName || !doseTime) {
        messageNode.textContent = "Please fill all fields.";
        messageNode.className = "message error-text";
        return;
      }

      const medicines = getMedicines();
      medicines.push({
        id: `med-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        roomNumber,
        patientName,
        medicineName,
        doseTime,
        status: "Not Taken",
        takenAt: "",
        lastReminderKey: "",
        createdAt: new Date().toISOString()
      });

      saveMedicines(medicines);
      form.reset();
      messageNode.textContent = "Medicine schedule added.";
      messageNode.className = "message success-text";
      renderRecentList();
    });

    renderRecentList();
  }

  function updateMedicineStatus(id, nextStatus) {
    const medicines = getMedicines();
    const medicine = medicines.find((item) => item.id === id);
    if (!medicine) {
      return;
    }

    medicine.status = nextStatus;
    medicine.takenAt = nextStatus === "Taken" ? new Date().toISOString() : "";
    saveMedicines(medicines);
  }

  function deleteMedicine(id) {
    const medicines = getMedicines().filter((item) => item.id !== id);
    saveMedicines(medicines);
  }

  function renderStatusTable() {
    const tableBody = document.getElementById("statusTableBody");
    if (!tableBody) {
      return;
    }

    const medicines = getMedicines().slice().sort((a, b) => {
      const aMinutes = toMinutes(a.doseTime) ?? Number.MAX_SAFE_INTEGER;
      const bMinutes = toMinutes(b.doseTime) ?? Number.MAX_SAFE_INTEGER;
      return aMinutes - bMinutes;
    });

    if (medicines.length === 0) {
      tableBody.innerHTML = `
        <tr>
          <td colspan="7" class="empty-cell">No medicine schedules found.</td>
        </tr>
      `;
      return;
    }

    tableBody.innerHTML = medicines
      .map((medicine) => {
        const timing = getTimingState(medicine);
        const takenBadge = medicine.status === "Taken" ? "taken" : "not-taken";
        const actionButton =
          medicine.status === "Taken"
            ? `<button class="btn warning small" data-action="untake" data-id="${escapeHtml(medicine.id)}">Mark Not Taken</button>`
            : `<button class="btn primary small" data-action="take" data-id="${escapeHtml(medicine.id)}">Mark Taken</button>`;

        return `
          <tr>
            <td>${escapeHtml(medicine.roomNumber)}</td>
            <td>${escapeHtml(medicine.patientName)}</td>
            <td>${escapeHtml(medicine.medicineName)}</td>
            <td>${formatTime(medicine.doseTime)}</td>
            <td><span class="badge ${timing.badgeClass}">${timing.label}</span></td>
            <td><span class="badge ${takenBadge}">${escapeHtml(medicine.status)}</span></td>
            <td class="actions">
              ${actionButton}
              <button class="btn danger small" data-action="delete" data-id="${escapeHtml(medicine.id)}">Delete</button>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  async function checkReminders() {
    const medicines = getMedicines();
    if (medicines.length === 0) {
      return;
    }

    const todayKey = getTodayKey();
    const dueNow = [];
    let didUpdate = false;

    medicines.forEach((medicine) => {
      if (medicine.status === "Taken") {
        return;
      }
      if (!isDueNow(medicine.doseTime)) {
        return;
      }

      const reminderKey = `${todayKey}-${medicine.doseTime}`;
      if (medicine.lastReminderKey === reminderKey) {
        return;
      }

      medicine.lastReminderKey = reminderKey;
      dueNow.push(medicine);
      didUpdate = true;
    });

    if (didUpdate) {
      saveMedicines(medicines);
    }
    if (dueNow.length === 0) {
      return;
    }

    const message = dueNow
      .map(
        (medicine) =>
          `${medicine.patientName} (Room ${medicine.roomNumber}) - ${medicine.medicineName}`
      )
      .join("\n");

    if (isNotificationSupported() && Notification.permission === "granted") {
      dueNow.forEach((medicine) => {
        new Notification("Medicine Reminder", {
          body: `${medicine.patientName} in Room ${medicine.roomNumber}: ${medicine.medicineName} now.`,
          tag: `med-${medicine.id}-${todayKey}`,
          requireInteraction: true
        });
      });
    } else {
      alert(`Medicine reminder:\n${message}`);
    }

    await sendSmsReminder(dueNow);
    renderStatusTable();
  }

  function startReminderService() {
    checkReminders().catch((error) => {
      console.error("Reminder check failed:", error);
    });

    if (reminderTimerId) {
      clearInterval(reminderTimerId);
    }
    reminderTimerId = setInterval(() => {
      checkReminders().catch((error) => {
        console.error("Reminder check failed:", error);
      });
    }, REMINDER_INTERVAL_MS);
  }

  function setupStatusPage() {
    const tableBody = document.getElementById("statusTableBody");
    if (!tableBody) {
      return;
    }

    const session = requireSession();
    if (!session) {
      return;
    }

    const logoutButton = document.getElementById("logoutBtn");
    const refreshButton = document.getElementById("refreshBtn");

    if (logoutButton) {
      logoutButton.addEventListener("click", logout);
    }
    if (refreshButton) {
      refreshButton.addEventListener("click", renderStatusTable);
    }
    setupNotificationButton();
    setupAlertSettingsForm();

    tableBody.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-action]");
      if (!button) {
        return;
      }

      const action = button.getAttribute("data-action");
      const id = button.getAttribute("data-id");
      if (!id) {
        return;
      }

      if (action === "take") {
        updateMedicineStatus(id, "Taken");
      } else if (action === "untake") {
        updateMedicineStatus(id, "Not Taken");
      } else if (action === "delete") {
        deleteMedicine(id);
      }

      renderStatusTable();
    });

    renderStatusTable();
    startReminderService();
  }

  document.addEventListener("DOMContentLoaded", () => {
    setupLoginPage();
    setupAddPage();
    setupStatusPage();
  });
})();
