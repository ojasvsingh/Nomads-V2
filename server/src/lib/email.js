// Sending email. This is the only file that knows how email is sent.
//
// Gmail SMTP, signed in with EMAIL_USER and EMAIL_APP_PASSWORD (a Google
// "app password", not the account password), from "EMAIL_FROM_NAME <EMAIL_USER>".
// Without EMAIL_USER or EMAIL_APP_PASSWORD nothing is sent: the email and its
// link are printed to the terminal instead, so local development works.
//
// Every send is awaited by the caller (Lambda pauses as soon as it has
// responded) and gives up after 10 seconds. A send never throws: it resolves
// to { sent: true }, { sent: false, logged: true } (printed instead) or
// { sent: false, error }, and failures are logged. The password is never logged.

const nodemailer = require('nodemailer')
const { APP_URL } = require('../config')

const SEND_TIMEOUT_MS = 10_000
const LOGO_URL = `${APP_URL}/email-logo.png`

// The site's colours (client/src/index.css).
const C = {
  cream: '#f7efdf', paper: '#fdf8ee', paperDark: '#f1e4cd', ink: '#4a3428', inkLight: '#8a7460',
  terracotta: '#c2664a', terracottaDark: '#a8503a', border: '#e0d2bc'
}

const emailUser = () => (process.env.EMAIL_USER || '').trim()
const configured = () => Boolean(emailUser() && (process.env.EMAIL_APP_PASSWORD || '').trim())

// One transport, reused while this server (or Lambda container) lives. Not
// pooled: a kept-open connection doesn't survive Lambda pausing between requests.
let transport = null
function getTransport() {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: { user: emailUser(), pass: (process.env.EMAIL_APP_PASSWORD || '').trim() },
      connectionTimeout: SEND_TIMEOUT_MS,
      greetingTimeout: SEND_TIMEOUT_MS,
      socketTimeout: SEND_TIMEOUT_MS
    })
  }
  return transport
}

const withTimeout = (promise, ms) => {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`timed out after ${ms / 1000} s`), { code: 'ETIMEDOUT' })), ms) })
  ]).finally(() => clearTimeout(timer))
}

async function send({ to, subject, html, text, kind }) {
  if (!configured()) {
    console.log([
      '',
      `---------- email not sent (EMAIL_USER / EMAIL_APP_PASSWORD not set): ${kind} ----------`,
      `To: ${to}`,
      `Subject: ${subject}`,
      '',
      text,
      '-------------------------------------------------------------------------------',
      ''
    ].join('\n'))
    return { sent: false, logged: true }
  }
  try {
    await withTimeout(getTransport().sendMail({
      from: { name: process.env.EMAIL_FROM_NAME || 'Nomads', address: emailUser() },
      to,
      subject,
      text,
      html
    }), SEND_TIMEOUT_MS)
    console.log(JSON.stringify({ event: 'email_sent', kind }))
    return { sent: true }
  } catch (err) {
    // Only the code and message: never the transport options (they hold the password).
    console.error(JSON.stringify({ event: 'email_failed', kind, code: err.code || null, message: String(err.message || err).slice(0, 300) }))
    return { sent: false, error: err }
  }
}

// ---- templates ----

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const nameOf = (user) => (user.displayName && user.displayName.trim()) || user.username

const FONT = "Georgia, 'Times New Roman', serif"
const BODY_FONT = "Arial, Helvetica, sans-serif"

// A table layout with inline styles: what Gmail and Outlook both render.
function layout({ preheader, title, bodyHtml }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:${C.cream};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.cream};">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${C.cream};">
  <tr>
    <td align="center" style="padding:32px 16px;">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background-color:${C.paper};border:1px solid ${C.border};border-radius:10px;">
        <tr>
          <td align="center" style="padding:28px 32px 8px 32px;">
            <img src="${LOGO_URL}" width="115" height="93" alt="Nomads" style="display:block;border:0;outline:none;text-decoration:none;width:115px;height:93px;">
          </td>
        </tr>
        <tr>
          <td style="padding:8px 32px 32px 32px;font-family:${BODY_FONT};font-size:16px;line-height:1.6;color:${C.ink};">
            ${bodyHtml}
          </td>
        </tr>
      </table>
      <p style="margin:16px 0 0 0;font-family:${BODY_FONT};font-size:12px;color:${C.inkLight};">Nomads · your travel scrapbook</p>
    </td>
  </tr>
</table>
</body>
</html>`
}

const heading = (text) =>
  `<h1 style="margin:0 0 16px 0;font-family:${FONT};font-size:26px;line-height:1.3;font-weight:normal;color:${C.ink};">${escapeHtml(text)}</h1>`
const para = (html, extra = '') => `<p style="margin:0 0 16px 0;${extra}">${html}</p>`

// A button that works in Outlook too (a padded table cell, not just a styled link).
const button = (href, label) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;">
  <tr>
    <td align="center" bgcolor="${C.terracotta}" style="border-radius:6px;background-color:${C.terracotta};">
      <a href="${escapeHtml(href)}" target="_blank" style="display:inline-block;padding:12px 28px;font-family:${BODY_FONT};font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(label)}</a>
    </td>
  </tr>
</table>`

// ---- the emails ----

async function sendVerificationEmail(user, link) {
  const name = nameOf(user)
  const subject = 'Confirm your email for Nomads'
  const text = [
    `Hi ${name},`,
    '',
    'Thanks for joining Nomads! Please confirm your email address by opening this link:',
    '',
    link,
    '',
    'The link expires in 24 hours.',
    '',
    "If you didn't create a Nomads account, you can ignore this email.",
    '',
    'The Nomads team'
  ].join('\n')
  const html = layout({
    title: subject,
    preheader: 'Confirm your email to unlock Explore and sharing.',
    bodyHtml: [
      heading('Confirm your email'),
      para(`Hi ${escapeHtml(name)},`),
      para('Thanks for joining Nomads! Please confirm your email address to unlock Explore and sharing.'),
      button(link, 'Verify my email'),
      para('Or copy this link into your browser:', `font-size:14px;color:${C.inkLight};margin-bottom:4px;`),
      para(`<a href="${escapeHtml(link)}" target="_blank" style="color:${C.terracottaDark};word-break:break-all;">${escapeHtml(link)}</a>`, 'font-size:14px;'),
      para('This link expires in 24 hours.', `font-size:14px;color:${C.inkLight};`),
      para("If you didn't create a Nomads account, you can ignore this email.", `font-size:14px;color:${C.inkLight};margin:0;`)
    ].join('\n')
  })
  return send({ to: user.email, subject, html, text, kind: 'verification' })
}

async function sendWelcomeEmail(user) {
  const name = nameOf(user)
  const subject = 'Welcome to Nomads 🧭'
  const openUrl = `${APP_URL}/dashboard`
  const ideas = [
    ['Create a trip', 'and gather your memories from it in one place.'],
    ['Import from photos', 'and Nomads sorts them into days and places for you.'],
    ['Play a trip on the map', 'to watch your route unfold stop by stop.'],
    ['Plan with Explore', 'by chatting about where to go next.']
  ]
  const text = [
    `Hi ${name},`,
    '',
    "Your email is confirmed. Welcome to Nomads! Here's what you can do:",
    '',
    ...ideas.map(([what, how]) => `- ${what} ${how}`),
    '',
    `Open Nomads: ${openUrl}`,
    '',
    'Happy travels,',
    'The Nomads team'
  ].join('\n')
  const list = ideas.map(([what, how]) =>
    `<tr><td valign="top" style="padding:0 10px 10px 0;color:${C.terracotta};font-size:16px;">&#9679;</td><td style="padding:0 0 10px 0;"><strong>${escapeHtml(what)}</strong> ${escapeHtml(how)}</td></tr>`).join('\n')
  const html = layout({
    title: subject,
    preheader: "Your email is confirmed. Here's how to get started.",
    bodyHtml: [
      heading('Welcome to Nomads'),
      para(`Hi ${escapeHtml(name)},`),
      para("Your email is confirmed. Here's what you can do:"),
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px 0;font-family:${BODY_FONT};font-size:16px;line-height:1.5;color:${C.ink};">${list}</table>`,
      button(openUrl, 'Open Nomads'),
      para('Happy travels,<br>The Nomads team', 'margin:0;')
    ].join('\n')
  })
  return send({ to: user.email, subject, html, text, kind: 'welcome' })
}

module.exports = { sendVerificationEmail, sendWelcomeEmail, _internals: { configured, layout } }
