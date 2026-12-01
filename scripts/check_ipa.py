#!/usr/bin/env python3
"""Check an unsigned device .ipa: Payload/*.app, PlugIns/*.appex, Info.plist values,
extension point identifier, App Group entitlements inside the binaries, size.
Usage: py scripts/check_ipa.py <file.ipa> [report.json]
Exit code 0 = all checks passed, 1 = a check failed."""
import json
import plistlib
import re
import sys
import zipfile

POINTS = {"com.apple.share-services", "com.apple.Safari.web-extension"}
ENT_KEY = b"<key>com.apple.security.application-groups</key>"


def groups_in_binary(blob: bytes):
    """Find an application-groups array in an entitlements plist embedded in a binary."""
    out = []
    pos = 0
    while True:
        i = blob.find(ENT_KEY, pos)
        if i < 0:
            break
        start = blob.rfind(b"<?xml", 0, i)
        end = blob.find(b"</plist>", i)
        if start >= 0 and end >= 0:
            try:
                d = plistlib.loads(blob[start:end + 8])
                out.extend(d.get("com.apple.security.application-groups", []))
            except Exception:
                pass
        pos = i + len(ENT_KEY)
    return sorted(set(out))


def main():
    path = sys.argv[1]
    report = {"ipa": path, "checks": [], "ok": True}

    def check(name, ok, detail=""):
        report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
        if not ok:
            report["ok"] = False

    z = zipfile.ZipFile(path)
    names = z.namelist()
    report["size_bytes"] = sum(i.file_size for i in z.infolist())
    import os
    report["ipa_bytes"] = os.path.getsize(path)
    apps = sorted({n.split("/")[1] for n in names if re.match(r"^Payload/[^/]+\.app/", n)})
    check("Payload/*.app exists", len(apps) == 1, ", ".join(apps))
    if not apps:
        print(json.dumps(report, indent=2))
        sys.exit(1)
    app = f"Payload/{apps[0]}"
    plist = plistlib.loads(z.read(f"{app}/Info.plist"))
    report["app_info"] = {k: plist.get(k) for k in (
        "CFBundleIdentifier", "CFBundleName", "CFBundleDisplayName", "CFBundleShortVersionString",
        "CFBundleVersion", "CFBundleExecutable", "MinimumOSVersion", "DTPlatformName", "CFBundleSupportedPlatforms")}
    check("app bundle ID", plist.get("CFBundleIdentifier") == "net.studioedge.tearsheet.collector",
          str(plist.get("CFBundleIdentifier")))
    check("app built for iphoneos", plist.get("DTPlatformName") == "iphoneos", str(plist.get("DTPlatformName")))
    check("app name", plist.get("CFBundleDisplayName", plist.get("CFBundleName")) == "TEARSHEET Collector",
          str(plist.get("CFBundleDisplayName", plist.get("CFBundleName"))))

    appexes = sorted({n.split("/")[3] for n in names if re.match(rf"^{re.escape(app)}/PlugIns/[^/]+\.appex/", n)})
    check("PlugIns/*.appex exists", len(appexes) >= 1, ", ".join(appexes))
    found_points = set()
    for ax in appexes:
        pp = plistlib.loads(z.read(f"{app}/PlugIns/{ax}/Info.plist"))
        found_points.add(pp.get("NSExtension", {}).get("NSExtensionPointIdentifier"))
    check("Share Extension present", "com.apple.share-services" in found_points, "")
    check("Safari Web Extension present", "com.apple.Safari.web-extension" in found_points, "")
    check("app declares background mode processing", "processing" in (plist.get("UIBackgroundModes") or []), str(plist.get("UIBackgroundModes")))
    check("app declares the BGTask identifier", bool(plist.get("BGTaskSchedulerPermittedIdentifiers")), str(plist.get("BGTaskSchedulerPermittedIdentifiers")))
    report["extensions"] = []
    for ax in appexes:
        base = f"{app}/PlugIns/{ax}"
        p = plistlib.loads(z.read(f"{base}/Info.plist"))
        ext = p.get("NSExtension", {})
        point = ext.get("NSExtensionPointIdentifier")
        info = {
            "name": ax,
            "CFBundleIdentifier": p.get("CFBundleIdentifier"),
            "NSExtensionPointIdentifier": point,
            "NSExtensionPrincipalClass": ext.get("NSExtensionPrincipalClass"),
            "NSExtensionActivationRule": ext.get("NSExtensionAttributes", {}).get("NSExtensionActivationRule"),
            "MinimumOSVersion": p.get("MinimumOSVersion"),
        }
        exe = p.get("CFBundleExecutable")
        blob = z.read(f"{base}/{exe}") if exe and f"{base}/{exe}" in names else b""
        info["executable_bytes"] = len(blob)
        info["entitlement_app_groups"] = groups_in_binary(blob)
        report["extensions"].append(info)
        check(f"{ax} extension point", point in POINTS, str(point))
        if point == "com.apple.Safari.web-extension":
            check(f"{ax} has manifest.json", f"{base}/manifest.json" in names, "")
            check(f"{ax} has popup.html and background.js", f"{base}/popup.html" in names and f"{base}/background.js" in names, "")
        check(f"{ax} bundle ID is under the app ID",
              str(p.get("CFBundleIdentifier", "")).startswith(plist.get("CFBundleIdentifier", "#") + "."),
              str(p.get("CFBundleIdentifier")))
        check(f"{ax} has App Group entitlement in binary", len(info["entitlement_app_groups"]) >= 1,
              ", ".join(info["entitlement_app_groups"]))

    exe = plist.get("CFBundleExecutable")
    blob = z.read(f"{app}/{exe}") if exe and f"{app}/{exe}" in names else b""
    groups = groups_in_binary(blob)
    report["app_entitlement_app_groups"] = groups
    check("app binary or frameworks contain the TearsheetBackground module",
          b"TearsheetBackground" in blob or any("TearsheetBackground" in n for n in names), "")
    check("app has App Group entitlement in binary", len(groups) >= 1, ", ".join(groups))
    check("no code signature folder (unsigned)", f"{app}/_CodeSignature/CodeResources" not in names,
          "_CodeSignature present" if f"{app}/_CodeSignature/CodeResources" in names else "none")
    check("ipa size under 200 MB", report["ipa_bytes"] < 200 * 1024 * 1024, f"{report['ipa_bytes']} bytes")

    print(json.dumps(report, indent=2))
    if len(sys.argv) > 2:
        with open(sys.argv[2], "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
    sys.exit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()
