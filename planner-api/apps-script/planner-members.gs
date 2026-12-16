/**
 * Elitinerary planner: member list and sign-in codes.
 *
 * Install (as members@elitinerary.com):
 * 1. Open the sheet "Elitinerary – Applications" > Extensions > Apps Script.
 * 2. Paste this file in, replacing the empty Code.gs.
 * 3. Project Settings > Script properties > add:
 *      PLANNER_KEY    a long random string (the same value goes into the Worker secret MEMBERS_KEY)
 *      EXTRA_MEMBERS  optional, comma-separated emails that are members without an application row
 *                     (for example Rick's and Caroline's own addresses)
 * 4. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *    Copy the /exec URL into the Worker secret MEMBERS_URL.
 *
 * Who is an accepted member: the latest row for each email in the Applications tab where
 *  - "Your decision" is Invite, or
 *  - "Your decision" is empty, "Agent recommendation" is Invite and "Status" shows the invite
 *    was sent (Replied, Invited, Sent or Handled).
 * Setting "Your decision" to Decline (or anything other than Invite) removes access within 5 minutes.
 *
 * Addresses that can't receive email are handled automatically:
 *  - Brevo reports hard bounces, invalid addresses, blocks and spam complaints to the Worker, which
 *    calls action "bounce" here.
 *  - scanBounces() runs every hour (run installBounceTrigger() once to set that up) and picks up
 *    bounce notices in this mailbox for codes sent from here.
 * Either way the member's latest row gets "Email status" = "Bounced ..." and they are left out of the
 * member list, so no more codes go to that address. Clear the cell to give them access again.
 * Addresses without a row (EXTRA_MEMBERS) go into the script property BOUNCED instead.
 *
 * The web app only answers requests that carry PLANNER_KEY, and only emails a code to accepted members.
 */

var SHEET_ID = '12ezjK1hiDwYEA_eJYucPYkaHYX-AZsf1vnwRrDyAhjg';
var TAB = 'Applications';

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'bad request' }); }
  var key = PropertiesService.getScriptProperties().getProperty('PLANNER_KEY');
  if (!key || req.key !== key) return out_({ ok: false, error: 'unauthorized' });

  if (req.action === 'members') return out_({ ok: true, emails: acceptedEmails_() });

  if (req.action === 'bounce') {
    markBounced_(String(req.email || ''), String(req.event || 'bounce'), String(req.reason || ''));
    return out_({ ok: true });
  }

  if (req.action === 'sendCode') {
    var email = String(req.email || '').trim().toLowerCase();
    var code = String(req.code || '');
    if (!/^\d{6}$/.test(code)) return out_({ ok: false, error: 'bad code' });
    if (acceptedEmails_().indexOf(email) < 0) return out_({ ok: false, error: 'not a member' });
    MailApp.sendEmail({
      to: email,
      subject: 'Your Elitinerary sign-in code: ' + code,
      name: 'Elitinerary',
      replyTo: 'members@elitinerary.com',
      htmlBody: '<p>Hi,</p><p>Your code to sign in to the Elitinerary trip planner is:</p>' +
        '<p style="font-size:24px;font-weight:bold;letter-spacing:4px">' + code + '</p>' +
        '<p>It works for 10 minutes. If you didn\'t ask for it, you can ignore this email.</p>' +
        '<p>Rick &amp; Caroline<br>Elitinerary is a private, non-profit initiative for friends and family. ' +
        '<a href="https://elitinerary.com/disclaimer.html">Disclaimer</a></p>',
      body: 'Hi,\n\nYour code to sign in to the Elitinerary trip planner is:\n\n    ' + code + '\n\n' +
        'It works for 10 minutes. If you didn\'t ask for it, you can ignore this email.\n\n' +
        'Rick & Caroline\n--\nElitinerary is a private, non-profit initiative for friends and family. ' +
        'Disclaimer: https://elitinerary.com/disclaimer.html'
    });
    return out_({ ok: true });
  }
  return out_({ ok: false, error: 'unknown action' });
}

function acceptedEmails_() {
  var rows = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB).getDataRange().getValues();
  var head = rows[0].map(function (h) { return String(h).trim().toLowerCase(); });
  var col = function (name) { return head.indexOf(name); };
  var cEmail = col('email'), cDecision = col('your decision'), cRec = col('agent recommendation'), cStatus = col('status');
  var cMail = col('email status');
  var latest = {};
  for (var i = 1; i < rows.length; i++) {
    var email = String(rows[i][cEmail] || '').trim().toLowerCase();
    if (!email) continue;
    var decision = String(rows[i][cDecision] || '').trim();
    var rec = String(rows[i][cRec] || '').trim();
    var status = String(rows[i][cStatus] || '').trim();
    var accepted = decision
      ? /^invite/i.test(decision)
      : /^invite/i.test(rec) && /replied|invited|sent|handled/i.test(status);
    if (cMail >= 0 && /^bounced/i.test(String(rows[i][cMail] || '').trim())) accepted = false;
    latest[email] = accepted; // later rows win
  }
  var extra = String(PropertiesService.getScriptProperties().getProperty('EXTRA_MEMBERS') || '')
    .split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String);
  extra.forEach(function (e) { latest[e] = true; });
  bouncedList_().forEach(function (e) { latest[e] = false; });
  return Object.keys(latest).filter(function (e) { return latest[e]; });
}

// Marks an address that can't receive email, so it gets no more codes.
function markBounced_(email, event, reason) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return;
  var sheet = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB);
  var rows = sheet.getDataRange().getValues();
  var head = rows[0].map(function (h) { return String(h).trim().toLowerCase(); });
  var cEmail = head.indexOf('email');
  var cMail = head.indexOf('email status');
  var last = -1;
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][cEmail] || '').trim().toLowerCase() === email) last = i;
  }
  var note = 'Bounced (' + event + ') ' + Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'yyyy-MM-dd') +
    (reason ? ': ' + reason.slice(0, 120) : '');
  if (last < 0) {
    var props = PropertiesService.getScriptProperties();
    var list = bouncedList_();
    if (list.indexOf(email) < 0) list.push(email);
    props.setProperty('BOUNCED', list.join(','));
    return;
  }
  if (cMail < 0) {
    cMail = rows[0].length;
    sheet.getRange(1, cMail + 1).setValue('Email status');
  }
  sheet.getRange(last + 1, cMail + 1).setValue(note);
}

function bouncedList_() {
  return String(PropertiesService.getScriptProperties().getProperty('BOUNCED') || '')
    .split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String);
}

// Looks for bounce notices of sign-in codes sent from this mailbox, and marks those addresses.
function scanBounces() {
  var label = GmailApp.getUserLabelByName('Elitinerary/bounce handled') || GmailApp.createLabel('Elitinerary/bounce handled');
  var threads = GmailApp.search('from:(mailer-daemon OR postmaster) "Elitinerary sign-in code" newer_than:7d -label:elitinerary-bounce-handled', 0, 50);
  threads.forEach(function (t) {
    t.getMessages().forEach(function (m) {
      var raw = m.getRawContent();
      var failed = (raw.match(/^X-Failed-Recipients:\s*(.+)$/mi) || [])[1] ||
        (raw.match(/^Final-Recipient:\s*rfc822;\s*(\S+)/mi) || [])[1] || '';
      failed.split(',').forEach(function (e) {
        e = e.trim().toLowerCase();
        if (e && e !== 'members@elitinerary.com') markBounced_(e, 'gmail_bounce', '');
      });
    });
    t.addLabel(label);
  });
}

// Run once by hand: checks for bounce notices every hour.
function installBounceTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'scanBounces') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('scanBounces').timeBased().everyHours(1).create();
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
