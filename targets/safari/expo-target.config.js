/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "safari",
  name: "TearsheetSafari",
  displayName: "Save to TEARSHEET",
  // Build-time default only. The Swift code finds the real group at run time (same as the Share Extension).
  entitlements: {
    "com.apple.security.application-groups":
      config.ios.entitlements["com.apple.security.application-groups"],
  },
  deploymentTarget: "16.4",
});
