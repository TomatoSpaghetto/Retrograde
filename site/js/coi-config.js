(function () {
  var want = false;
  try { want = !!JSON.parse(localStorage.getItem('retrograde.engine.v1') || '{}').isolate; } catch (e) {}
  var top = false;
  try { top = window.top === window; } catch (e) {}
  window.coi = {
    shouldRegister: function () { return want && top; },
    shouldDeregister: function () { return !want; },
    coepCredentialless: function () { return false; },
    doReload: function () { window.location.reload(); },
    quiet: true,
  };
})();
