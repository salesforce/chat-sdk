# Changesets

Add a changeset to every pull request that changes a published package:

```sh
yarn changeset
```

All `@salesforce/chat-sdk-*` packages share one version (lockstep). The release workflow opens a
"Version Packages" pull request. Merging it STAGES the packages on npm (`npm stage publish`). A
staged version is a draft and is not installable. A maintainer with npm publish access must approve
it with 2FA (`npm stage approve <stage-id>`, or the "Staged Packages" tab on npmjs.com). Then run
`yarn changeset tag` and push the tags. A package that is new to npm first shows a public
`0.0.0-stage` placeholder. See `.github/workflows/release.yml`.
