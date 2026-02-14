const express = require("express");
const cors = require("cors");
const twilio = require("twilio");
const path = require("path");
require("dotenv").config();

const app = express();
const port = Number(process.env.PORT || 5001);

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

function isValidE164Phone(phoneNumber) {
  return /^\+[1-9]\d{7,14}$/.test(String(phoneNumber || ""));
}

function getTwilioConfig() {
  return {
    accountSid: process.env.TWILIO_ACCOUNT_SID,
    authToken: process.env.TWILIO_AUTH_TOKEN,
    fromNumber: process.env.TWILIO_FROM_NUMBER
  };
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "sms-reminder-server" });
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "login.html"));
});

app.post("/api/send-sms", async (req, res) => {
  const { to, message } = req.body || {};

  if (!to || !message) {
    return res.status(400).json({ ok: false, error: "Both 'to' and 'message' are required." });
  }
  if (!isValidE164Phone(to)) {
    return res.status(400).json({ ok: false, error: "Phone number must be E.164 format like +15551234567." });
  }

  const { accountSid, authToken, fromNumber } = getTwilioConfig();
  if (!accountSid || !authToken || !fromNumber) {
    return res.status(500).json({
      ok: false,
      error: "Twilio is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER."
    });
  }

  try {
    const client = twilio(accountSid, authToken);
    const sms = await client.messages.create({
      to,
      from: fromNumber,
      body: String(message).slice(0, 1500)
    });

    return res.json({ ok: true, sid: sms.sid });
  } catch (error) {
    const errorMessage =
      error && typeof error.message === "string" ? error.message : "Failed to send SMS.";
    return res.status(500).json({ ok: false, error: errorMessage });
  }
});

app.listen(port, () => {
  console.log(`SMS server running on http://localhost:${port}`);
});
