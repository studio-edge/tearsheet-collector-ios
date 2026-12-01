/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "share",
  name: "TearsheetShare",
  displayName: "TEARSHEET",
  // Build-time default only. The Swift code finds the real group at run time
  // (signature entitlements, provisioning profile), because the sideload tool changes it.
  entitlements: {
    "com.apple.security.application-groups":
      config.ios.entitlements["com.apple.security.application-groups"],
  },
  deploymentTarget: "16.0",
});
