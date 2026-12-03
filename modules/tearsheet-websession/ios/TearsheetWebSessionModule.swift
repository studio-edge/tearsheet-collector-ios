import ExpoModulesCore
import WebKit

// The sign-in of the Instagram web view lives in the default WebKit data store of the app. The app code never reads it.
// This module can do two things only: remove ALL web site data (cookies, caches, storage), and count the cookies.
// It returns a number. It never returns the name or the value of a cookie.
public final class TearsheetWebSessionModule: Module {
    public func definition() -> ModuleDefinition {
        Name("TearsheetWebSession")

        // Removes every kind of web site data of the default store, then returns how many cookies are left (0 = done).
        AsyncFunction("removeAllSiteData") { (promise: Promise) in
            DispatchQueue.main.async {
                let store = WKWebsiteDataStore.default()
                store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: Date(timeIntervalSince1970: 0)) {
                    store.httpCookieStore.getAllCookies { cookies in
                        promise.resolve(cookies.count)
                    }
                }
            }
        }

        // The number of cookies in the default store (a count for the Share report).
        AsyncFunction("cookieCount") { (promise: Promise) in
            DispatchQueue.main.async {
                WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
                    promise.resolve(cookies.count)
                }
            }
        }
    }
}
