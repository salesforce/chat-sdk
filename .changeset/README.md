# Changesets

Add a changeset to every pull request that changes a published package:

```sh
yarn changeset
```

All `@salesforce/chat-sdk-*` packages share one version (lockstep). The release workflow opens a
"Version Packages" pull request. Merging it publishes to npm. See `.github/workflows/release.yml`.
