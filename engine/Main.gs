/**
 * Entry points of the Universal AI Workspace engine. The code itself is in Engine.gs, which is
 * generated from the repository (npm run build). Installed once, it runs in the owner's Google
 * account: Google stores the data (Drive) and runs the schedule (time trigger).
 */
function doGet() {
  var message;
  try {
    if (!PropertiesService.getScriptProperties().getProperty('key')) Engine.setup(CONFIG, ScriptApp.getService().getUrl());
    message = 'Your workspace engine is connected and running.\nYou can close this page.';
  } catch (e) {
    message = 'Setup did not finish: ' + e.message;
  }
  return ContentService.createTextOutput(message);
}
function doPost(e) {
  return ContentService.createTextOutput(Engine.handle(e && e.postData ? e.postData.contents : '')).setMimeType(ContentService.MimeType.JSON);
}
/** Time trigger, every 5 minutes. */
function onSchedule() { Engine.tick('trigger', 300000); }
