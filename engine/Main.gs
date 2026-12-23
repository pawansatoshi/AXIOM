/**
 * Universal AI Workspace: the part you install once in Google Apps Script.
 * It downloads the engine from your own workspace, checks its SHA-256 and keeps it in this script's
 * private properties. Later versions arrive the same way, and the previous one is kept as a fallback.
 * The permissions of this project cannot grow by an update: only you can change them.
 */
function props_() { return PropertiesService.getScriptProperties(); }
function digest_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}
function read_(all, slot) {
  var code = '';
  for (var i = 0; i < Number(all[slot + ':parts'] || 0); i++) code += all[slot + ':' + i];
  return code && digest_(code) === all[slot + ':sha'] ? code : null;
}
function start_(code) { return new Function(code + '\nreturn Engine;')(); }
function store_(slot, code) {
  var put = {}, n = Math.ceil(code.length / 8000);
  for (var i = 0; i < n; i++) put[slot + ':' + i] = code.substr(i * 8000, 8000);
  put[slot + ':parts'] = String(n);
  put[slot + ':sha'] = digest_(code);
  props_().setProperties(put);
}
/** Called by the running engine after it verified a signed update. */
function install_(code, sha) {
  if (digest_(code) !== sha) throw new Error('The engine download is damaged');
  if (typeof start_(code).handle !== 'function') throw new Error('The new engine does not start');
  var old = read_(props_().getProperties(), 'engine');
  if (old) store_('previous', old);
  store_('engine', code);
}
function engine_() {
  var all = props_().getProperties();
  var slots = ['engine', 'previous'];
  for (var i = 0; i < 2; i++) {
    var code = read_(all, slots[i]);
    if (code) try { return start_(code); } catch (e) { console.error(slots[i] + ' engine did not start: ' + e); }
  }
  throw new Error('No working engine is installed. Open the web app address again.');
}

function doGet() {
  var message = 'Your workspace engine is connected and running.\nYou can close this page.';
  try {
    // Pasting fresh code from the workspace page brings a new pairing code, which renews the connection.
    if (props_().getProperty('paired') !== CONFIG.pairingCode) {
      var r = UrlFetchApp.fetch(CONFIG.gateway + '/engine/code?code=' + encodeURIComponent(CONFIG.pairingCode), { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) throw new Error('This setup code is not valid any more. Copy the code again from your workspace page.');
      var j = JSON.parse(r.getContentText());
      install_(j.code, j.sha);
      engine_().setup(CONFIG, ScriptApp.getService().getUrl());
      props_().setProperty('paired', CONFIG.pairingCode);
    }
  } catch (e) { message = 'Setup did not finish: ' + e.message; }
  return ContentService.createTextOutput(message);
}
function doPost(e) {
  return ContentService.createTextOutput(engine_().handle(e && e.postData ? e.postData.contents : '')).setMimeType(ContentService.MimeType.JSON);
}
/** Time trigger, every 5 minutes. Google runs it, whether or not any device is on. */
function onSchedule() { engine_().tick('trigger', 300000); }
