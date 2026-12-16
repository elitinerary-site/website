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
    latest[email] = accepted; // later rows win
  }
  var extra = String(PropertiesService.getScriptProperties().getProperty('EXTRA_MEMBERS') || '')
    .split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String);
  extra.forEach(function (e) { latest[e] = true; });
  return Object.keys(latest).filter(function (e) { return latest[e]; });
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
