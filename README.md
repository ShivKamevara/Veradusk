# Veradusk

Veradusk is an open-source, local-first Progressive Web App for roleplay and
novel writing, developer workflows, and browser-native 3D creation. It is
licensed under AGPL-3.0.

## Privacy-first design

- There is no Veradusk account, application backend, telemetry, or tracking.
- Profiles, API endpoint credentials, characters, chats, and workspace records
  are stored in the browser's IndexedDB only after encryption with AES-GCM.
- The vault key is derived in the browser from the user's passphrase using
  PBKDF2. The passphrase and derived key are not persisted.
- LLM requests are sent directly from the browser to the endpoint the user
  configures. A provider may receive the requests and credentials sent to it;
  review that provider's terms and privacy policy.
- Portable save files are encrypted with a passphrase chosen for that export.
  Keep both the file and passphrase safe; Veradusk cannot recover lost data.

Veradusk is a client-side BYOK tool. Users are responsible for API usage,
provider terms, their local data, and content they create or import. The
application does not host a public character gallery.

## Development

Requirements: Node.js 18+ and npm.

```sh
npm install
npm run dev
npm run build
```

The PWA is served as a static client application. All vault operations require
a browser with IndexedDB and Web Crypto support; use a secure context (HTTPS or
localhost).

## Support

If you find Veradusk useful, you can optionally support development via
[Buy Me a Coffee](https://www.buymeacoffee.com/).
