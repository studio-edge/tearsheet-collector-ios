# TEARSHEET Collector (iOS)

Phone app of the TEARSHEET asset library: it saves pictures, videos and links from the iOS Share sheet, Photos, Files and
Safari and sends them to the library server.

- App: Expo (React Native, TypeScript). Native parts: a Swift Share Extension, a Safari Web Extension and a local Expo module for
  background transfers (`modules/tearsheet-background`).
- Checks: `npm ci`, `npm run typecheck`, `npm test`. The GitHub workflow builds an unsigned `.ipa` and runs simulator tests.
- This is not an open-source project. See `NOTICE`.
