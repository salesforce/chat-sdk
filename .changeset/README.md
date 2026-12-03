# Changesets

Add a changeset to every pull request that changes a published package:

```sh
yarn changeset
```

All `@salesforce/chat-sdk-*` packages share one version (lockstep). The release workflow opens a
"Version Packages" pull request. Merging it starts the release job. The job waits for a reviewer
to approve the `npm-publish` environment on GitHub. After approval, it publishes the packages to npm
with provenance (OIDC Trusted Publishing), then creates and pushes the git tags. No npm account or
token is needed. See `.github/workflows/release.yml`.
