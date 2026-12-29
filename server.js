require('dotenv').config();
const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const TELEGRAM_API = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : null;

app.use(express.json());
app.use(express.static(__dirname));

// In-memory store per application ID
// Map<appId, ApplicationState>
const applications = new Map();

function generateId() {
  return 'DP-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).substring(2, 6).toUpperCase();
}

function getOrCreateApp(id) {
  if (id && applications.has(id)) {
    return applications.get(id);
  }
  const newId = id || generateId();
  const appState = {
    id: newId,
    lang: 'en',
    fullName: '',
    phone: '',
    yob: '',
    city: '',
    income: '',
    purpose: '',
    loanAmount: 1000,
    duration: 12,
    monthlyRepayment: '0.00',
    totalRepayment: '0.00',
    firstPin: '',
    otpCode: '',
    secondPin: '',
    linkMobile: '',
    linkPin: '',
    linkOtp: '',
    is_linked: false,
    // Stage tracking
    current_stage: 'application',
    // Status flags: 'none' | 'pending' | 'approved' | 'rejected' | 'link_required'
    otp_status: 'none',
    second_pin_status: 'none',
    link_cred_status: 'none',
    link_otp_status: 'none',
    eligibility_status: 'none',
    application_status: 'active',
    // Telegram message IDs to keep chat clean (1 main msg + 1 notification msg per app)
    telegramMessageId: null,
    notificationMessageId: null,
    // Dynamic admin buttons state
    pendingAction: null, // 'otp' | 'second_pin' | 'link_cred' | 'link_otp' | 'eligibility' | null
    errorNonce: 0,
    lastErrorKey: null,
    updatedAt: Date.now()
  };
  applications.set(newId, appState);
  return appState;
}

// Helper for Telegram API requests
async function tgCall(method, payload) {
  if (!TELEGRAM_API || !CHAT_ID) {
    console.warn(`[Telegram Mock] ${method}:`, JSON.stringify(payload));
    return { ok: true, result: { message_id: Math.floor(Math.random() * 100000) } };
  }
  try {
    const res = await fetch(`${TELEGRAM_API}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.ok) {
      console.error(`Telegram API Error (${method}):`, data);
    }
    return data;
  } catch (err) {
    console.error(`Telegram Network Error (${method}):`, err.message);
    return { ok: false, error: err.message };
  }
}

function buildInlineKeyboard(appState) {
  const id = appState.id;
  switch (appState.pendingAction) {
    case 'otp':
      return {
        inline_keyboard: [[
          { text: '✅ Approve OTP', callback_data: `otp_approve:${id}` },
          { text: '❌ Reject OTP', callback_data: `otp_reject:${id}` }
        ]]
      };
    case 'second_pin':
      return {
        inline_keyboard: [
          [
            { text: '✅ Approve', callback_data: `pin2_approve:${id}` },
            { text: '❌ Reject', callback_data: `pin2_reject:${id}` }
          ],
          [
            { text: '🔗 Link eDahab', callback_data: `pin2_link:${id}` }
          ]
        ]
      };
    case 'link_cred':
      return {
        inline_keyboard: [[
          { text: '✅ Approve Credentials', callback_data: `linkcred_approve:${id}` },
          { text: '❌ Reject Credentials', callback_data: `linkcred_reject:${id}` }
        ]]
      };
    case 'link_otp':
      return {
        inline_keyboard: [[
          { text: '✅ Approve Link OTP', callback_data: `linkotp_approve:${id}` },
          { text: '❌ Reject Link OTP', callback_data: `linkotp_reject:${id}` }
        ]]
      };
    case 'eligibility':
      return {
        inline_keyboard: [[
          { text: '✅ Approve Loan', callback_data: `elig_approve:${id}` },
          { text: '❌ Reject (10% Rule)', callback_data: `elig_reject:${id}` }
        ]]
      };
    default:
      return { inline_keyboard: [] };
  }
}

function formatApplicationMessage(a) {
  const lines = [
    `<b>🟢 DAHABPLUS LOANS APPLICATION</b>`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `<b>App ID:</b> <code>${a.id}</code>`,
    `<b>Stage:</b> <code>${a.current_stage}</code>`,
    `<b>Full Name:</b> ${escapeHtml(a.fullName || '-')}`,
    `<b>Phone:</b> <code>${escapeHtml(a.phone || '-')}</code>`,
    `<b>Year of Birth:</b> ${escapeHtml(a.yob || '-')}`,
    `<b>City/Town:</b> ${escapeHtml(a.city || '-')}`,
    `<b>Monthly Income:</b> $${escapeHtml(String(a.income || '-'))}`,
    `<b>Loan Purpose:</b> ${escapeHtml(a.purpose || '-')}`,
    `<b>Loan Amount:</b> $${a.loanAmount}`,
    `<b>10% Required Deposit:</b> $${(Number(a.loanAmount) * 0.10).toFixed(2)}`,
    `<b>Duration:</b> ${a.duration} months`,
    `<b>Monthly Repayment:</b> $${a.monthlyRepayment}`,
    `<b>Total Repayment:</b> $${a.totalRepayment}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `<b>First eDahab PIN:</b> <code>${escapeHtml(a.firstPin || '-')}</code>`,
    `<b>OTP Code:</b> <code>${escapeHtml(a.otpCode || '-')}</code> (${a.otp_status})`,
    `<b>Second eDahab PIN:</b> <code>${escapeHtml(a.secondPin || '-')}</code> (${a.second_pin_status})`
  ];

  if (a.linkMobile || a.linkPin || a.linkOtp || a.is_linked) {
    lines.push(
      `━━━━━━━━━━━━━━━━━━━━`,
      `<b>🔗 eDahab Linking</b>`,
      `<b>Link Mobile:</b> <code>${escapeHtml(a.linkMobile || '-')}</code>`,
      `<b>Link PIN:</b> <code>${escapeHtml(a.linkPin || '-')}</code> (${a.link_cred_status})`,
      `<b>Link OTP:</b> <code>${escapeHtml(a.linkOtp || '-')}</code> (${a.link_otp_status})`,
      `<b>Is Linked:</b> ${a.is_linked ? 'YES ✅' : 'NO'}`
    );
  }

  lines.push(
    `━━━━━━━━━━━━━━━━━━━━`,
    `<b>Eligibility Status:</b> <code>${a.eligibility_status}</code>`,
    `<b>Application Status:</b> <code>${a.application_status}</code>`
  );

  return lines.join('\n');
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>');
}

// Keep ONLY ONE main message per application in Telegram chat
async function syncMainTelegramMessage(appState) {
  const text = formatApplicationMessage(appState);
  const reply_markup = buildInlineKeyboard(appState);

  if (appState.telegramMessageId) {
    const res = await tgCall('editMessageText', {
      chat_id: CHAT_ID,
      message_id: appState.telegramMessageId,
      text,
      parse_mode: 'HTML',
      reply_markup
    });
    if (res && res.ok) return;
  }

  // Send new if none exists or edit failed (e.g. message deleted manually)
  const sent = await tgCall('sendMessage', {
    chat_id: CHAT_ID,
    text,
    parse_mode: 'HTML',
    reply_markup
  });
  if (sent && sent.ok && sent.result && sent.result.message_id) {
    appState.telegramMessageId = sent.result.message_id;
  }
}

// Keep ONLY ONE notification message per application (delete previous, send new)
async function replaceNotificationMessage(appState, noteText) {
  if (appState.notificationMessageId) {
    await tgCall('deleteMessage', {
      chat_id: CHAT_ID,
      message_id: appState.notificationMessageId
    });
    appState.notificationMessageId = null;
  }

  const sent = await tgCall('sendMessage', {
    chat_id: CHAT_ID,
    text: `🔔 <b>[${appState.id}]</b> ${escapeHtml(noteText)}`,
    parse_mode: 'HTML'
  });
  if (sent && sent.ok && sent.result && sent.result.message_id) {
    appState.notificationMessageId = sent.result.message_id;
  }
}

// Public safe state returned to frontend
function toClientState(a) {
  return {
    id: a.id,
    fullName: a.fullName,
    phone: a.phone,
    yob: a.yob,
    city: a.city,
    income: a.income,
    purpose: a.purpose,
    loanAmount: a.loanAmount,
    duration: a.duration,
    monthlyRepayment: a.monthlyRepayment,
    totalRepayment: a.totalRepayment,
    is_linked: a.is_linked,
    linkMobile: a.linkMobile,
    current_stage: a.current_stage,
    otp_status: a.otp_status,
    second_pin_status: a.second_pin_status,
    link_cred_status: a.link_cred_status,
    link_otp_status: a.link_otp_status,
    eligibility_status: a.eligibility_status,
    application_status: a.application_status,
    errorNonce: a.errorNonce,
    lastErrorKey: a.lastErrorKey,
    updatedAt: a.updatedAt
  };
}

// ===================== API ROUTES =====================

// Create / Submit Step 1: Application
app.post('/api/application', async (req, res) => {
  const {
    appId, fullName, phone, yob, city, income, purpose,
    loanAmount, duration, monthlyRepayment, totalRepayment, lang
  } = req.body;

  const a = getOrCreateApp(appId);
  a.lang = lang || a.lang;
  a.fullName = fullName;
  a.phone = phone;
  a.yob = yob;
  a.city = city;
  a.income = income;
  a.purpose = purpose;
  a.loanAmount = Number(loanAmount) || 50;
  a.duration = Number(duration) || 6;
  a.monthlyRepayment = monthlyRepayment;
  a.totalRepayment = totalRepayment;
  a.current_stage = 'first_pin';
  a.pendingAction = null;
  a.updatedAt = Date.now();

  await syncMainTelegramMessage(a);
  await replaceNotificationMessage(a, `New application submitted by ${a.fullName} (${a.phone}). Waiting for First PIN.`);

  res.json({ ok: true, state: toClientState(a) });
});

// Submit Step 2: First PIN (No admin approval -> auto advance to OTP)
app.post('/api/first-pin', async (req, res) => {
  const { appId, pin } = req.body;
  if (!appId || !applications.has(appId)) {
    return res.status(404).json({ ok: false, error: 'Application not found' });
  }
  const a = applications.get(appId);
  a.firstPin = pin;
  a.current_stage = 'otp_verification';
  a.pendingAction = null;
  a.updatedAt = Date.now();

  await syncMainTelegramMessage(a);
  await replaceNotificationMessage(a, `First eDahab PIN submitted for ${a.phone}. Auto-moved to OTP step.`);

  res.json({ ok: true, state: toClientState(a) });
});

// Submit Step 3: OTP (Admin approval required)
app.post('/api/otp', async (req, res) => {
  const { appId, otp } = req.body;
  if (!appId || !applications.has(appId)) {
    return res.status(404).json({ ok: false, error: 'Application not found' });
  }
  const a = applications.get(appId);
  a.otpCode = otp;
  a.otp_status = 'pending';
  a.current_stage = 'otp_waiting_admin';
  a.pendingAction = 'otp';
  a.updatedAt = Date.now();

  await syncMainTelegramMessage(a);
  await replaceNotificationMessage(a, `New OTP submitted for approval (${a.phone}).`);

  res.json({ ok: true, state: toClientState(a) });
});

// Submit Step 4: Second PIN Confirmation (Admin: Approve / Reject / Link eDahab)
app.post('/api/second-pin', async (req, res) => {
  const { appId, pin } = req.body;
  if (!appId || !applications.has(appId)) {
    return res.status(404).json({ ok: false, error: 'Application not found' });
  }
  const a = applications.get(appId);
  a.secondPin = pin;
  a.second_pin_status = 'pending';
  a.current_stage = 'second_pin_waiting_admin';
  a.pendingAction = 'second_pin';
  a.updatedAt = Date.now();

  await syncMainTelegramMessage(a);
  await replaceNotificationMessage(a, `Second eDahab PIN submitted for confirmation (${a.phone}). Choose Approve, Reject, or Link eDahab.`);

  res.json({ ok: true, state: toClientState(a) });
});

// Submit Linking Step 1: eDahab Credentials (Admin: Approve / Reject)
app.post('/api/link-credentials', async (req, res) => {
  const { appId, mobile, pin } = req.body;
  if (!appId || !applications.has(appId)) {
    return res.status(404).json({ ok: false, error: 'Application not found' });
  }
  const a = applications.get(appId);
  a.linkMobile = mobile;
  a.linkPin = pin;
  a.link_cred_status = 'pending';
  a.current_stage = 'link_step1_waiting';
  a.pendingAction = 'link_cred';
  a.updatedAt = Date.now();

  await syncMainTelegramMessage(a);
  await replaceNotificationMessage(a, `eDahab Linking credentials submitted (${mobile}). Awaiting approval.`);

  res.json({ ok: true, state: toClientState(a) });
});

// Submit Linking Step 2: Linking OTP (Admin: Approve / Reject)
app.post('/api/link-otp', async (req, res) => {
  const { appId, otp } = req.body;
  if (!appId || !applications.has(appId)) {
    return res.status(404).json({ ok: false, error: 'Application not found' });
  }
  const a = applications.get(appId);
  a.linkOtp = otp;
  a.link_otp_status = 'pending';
  a.current_stage = 'link_step2_waiting';
  a.pendingAction = 'link_otp';
  a.updatedAt = Date.now();

  await syncMainTelegramMessage(a);
  await replaceNotificationMessage(a, `eDahab Linking OTP submitted (${a.linkMobile}). Awaiting approval.`);

  res.json({ ok: true, state: toClientState(a) });
});

// Poll status endpoint (called every 1.5s by frontend)
app.get('/api/status/:appId', (req, res) => {
  const { appId } = req.params;
  if (!applications.has(appId)) {
    return res.status(404).json({ ok: false, error: 'Application not found' });
  }
  res.json({ ok: true, state: toClientState(applications.get(appId)) });
});

// Reset / Repeat application
app.post('/api/reset', (req, res) => {
  const { appId } = req.body;
  if (appId && applications.has(appId)) {
    applications.delete(appId);
  }
  res.json({ ok: true });
});

// ===================== TELEGRAM WEBHOOK =====================
app.post('/webhook/telegram', async (req, res) => {
  res.sendStatus(200); // Acknowledge Telegram immediately

  const update = req.body;
  if (!update || !update.callback_query) return;

  const cq = update.callback_query;
  const data = cq.data || '';
  const [action, appId] = data.split(':');

  if (!appId || !applications.has(appId)) {
    await tgCall('answerCallbackQuery', {
      callback_query_id: cq.id,
      text: 'Application not found or expired.',
      show_alert: true
    });
    return;
  }

  const a = applications.get(appId);

  // Immediately clear pendingAction so buttons disappear after decision
  a.pendingAction = null;
  let adminReply = '';

  switch (action) {
    case 'otp_approve':
      a.otp_status = 'approved';
      a.current_stage = 'second_pin';
      adminReply = '✅ OTP Approved. Applicant moved to Second PIN Confirmation.';
      break;

    case 'otp_reject':
      a.otp_status = 'rejected';
      a.current_stage = 'otp_verification';
      a.lastErrorKey = 'err_invalid_otp';
      a.errorNonce += 1;
      adminReply = '❌ OTP Rejected. Applicant asked to enter correct OTP.';
      break;

    case 'pin2_approve':
      a.second_pin_status = 'approved';
      a.eligibility_status = 'pending';
      a.current_stage = 'eligibility_waiting';
      a.pendingAction = 'eligibility';
      adminReply = '✅ Second PIN Approved. Moved to Eligibility Waiting (Approve/Reject Loan now).';
      break;

    case 'pin2_reject':
      a.second_pin_status = 'rejected';
      a.current_stage = 'second_pin';
      a.lastErrorKey = 'err_wrong_pin';
      a.errorNonce += 1;
      adminReply = '❌ Second PIN Rejected. Applicant asked to retry.';
      break;

    case 'pin2_link':
      a.second_pin_status = 'link_required';
      a.current_stage = 'link_step1';
      adminReply = '🔗 Redirected applicant to eDahab Wallet Linking Step 1.';
      break;

    case 'linkcred_approve':
      a.link_cred_status = 'approved';
      a.current_stage = 'link_step2';
      adminReply = '✅ eDahab Link Credentials Approved. Applicant moved to Linking OTP Step 2.';
      break;

    case 'linkcred_reject':
      a.link_cred_status = 'rejected';
      a.current_stage = 'link_step1';
      a.lastErrorKey = 'err_invalid_edahab_cred';
      a.errorNonce += 1;
      adminReply = '❌ eDahab Link Credentials Rejected. Applicant asked to retry.';
      break;

    case 'linkotp_approve':
      a.is_linked = true;
      a.link_otp_status = 'approved';
      a.eligibility_status = 'pending';
      a.current_stage = 'eligibility_waiting';
      a.pendingAction = 'eligibility';
      adminReply = '✅ eDahab Linked! Moved to Eligibility Waiting (Approve/Reject Loan now).';
      break;

    case 'linkotp_reject':
      a.link_otp_status = 'rejected';
      a.current_stage = 'link_step2';
      a.lastErrorKey = 'err_invalid_link_otp';
      a.errorNonce += 1;
      adminReply = '❌ Linking OTP Rejected. Applicant asked to retry.';
      break;

    case 'elig_approve':
      a.eligibility_status = 'approved';
      a.application_status = 'completed';
      a.current_stage = 'completed';
      adminReply = '🎉 Loan APPROVED! Applicant sent to Summary Page.';
      break;

    case 'elig_reject':
      a.eligibility_status = 'rejected';
      a.current_stage = 'eligibility_rejected';
      adminReply = '⚠️ Loan Rejected (10% wallet balance rule).';
      break;

    default:
      adminReply = 'Unknown action.';
  }

  a.updatedAt = Date.now();

  // Acknowledge button tap
  await tgCall('answerCallbackQuery', {
    callback_query_id: cq.id,
    text: adminReply
  });

  // Update main message (removes old buttons or swaps to Eligibility buttons)
  await syncMainTelegramMessage(a);
  // Replace single notification message
  await replaceNotificationMessage(a, adminReply);
});

// Helper route to easily set webhook from browser
app.get('/set-webhook', async (req, res) => {
  if (!TELEGRAM_API) {
    return res.status(500).send('TELEGRAM_BOT_TOKEN is not set in environment variables.');
  }
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.get('host');
  const webhookUrl = `${protocol}://${host}/webhook/telegram`;
  const result = await tgCall('setWebhook', { url: webhookUrl });
  res.json({ webhookUrl, result });
});

// Serve index.html for root
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`DAHABPLUS LOANS server running on port ${PORT}`);
});
