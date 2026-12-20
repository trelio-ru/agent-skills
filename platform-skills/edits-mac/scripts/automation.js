// Run with the macOS JavaScript for Automation interpreter. Only native AX
// attributes are used. No Apple Events, permission dialogs or simulated input.
// Read titles from Settings and the specific checkbox, never the token field.
ObjC.import('AppKit');
ObjC.import('ApplicationServices');

function attr(el, key) {
  const out = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(key), out) !== 0) return null;
  return ObjC.castRefToObject(out[0]);
}
function scalar(el, key) {
  const value = attr(el, key);
  return value === null ? null : ObjC.unwrap(value);
}
function children(el, key) {
  const items = attr(el, key);
  const elements = [];
  if (items !== null) {
    for (let i = 0; i < Number(items.count); i++) elements.push(items.objectAtIndex(i));
  }
  return elements;
}
function findSwitch(app) {
  const settings = children(app, 'AXWindows').filter(function(win) {
    return ['Settings', 'Настройки'].includes(scalar(win, 'AXTitle'));
  });
  const matches = [];
  while (settings.length) {
    const el = settings.pop();
    const role = scalar(el, 'AXRole');
    if (role === 'AXCheckBox' || role === 'AXSwitch') {
      const title = scalar(el, 'AXTitle') || scalar(el, 'AXDescription');
      if (['Enable Automation Server', 'Включить сервер автоматизации'].includes(title)) matches.push(el);
    } else if (['AXWindow','AXGroup','AXScrollArea','AXSplitGroup'].includes(role)) {
      settings.push.apply(settings, children(el, 'AXChildren'));
    }
  }
  return matches.length === 1 ? matches[0] : null;
}
function run() {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.burbn.basel.mac');
  if (Number(apps.count) !== 1) return 'open_edits';
  if (!$.AXIsProcessTrusted()) return 'manual_enable';
  const app = $.AXUIElementCreateApplication(apps.firstObject.processIdentifier);
  const toggle = findSwitch(app);
  if (!toggle) return 'open_automation_settings';
  const state = scalar(toggle, 'AXValue');
  if (Number(state) === 1) return 'already_enabled';
  // Setting an absolute value is safe against a concurrent human toggle.
  // AXPress would invert a changed value and could raise the editor.
  if (state === null || Number(state) !== 0) return 'manual_enable';
  const writable = Ref();
  if ($.AXUIElementIsAttributeSettable(toggle, $('AXValue'), writable) !== 0 || !writable[0])
    return 'manual_enable';
  if ($.AXUIElementSetAttributeValue(toggle, $('AXValue'), $(1)) !== 0) return 'manual_enable';
  return Number(scalar(toggle, 'AXValue')) === 1 ? 'enabled' : 'verify_switch';
}
