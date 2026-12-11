# Chat SDK demo site

This static snapshot comes from demo source commit 2c1682a. It includes the developer guide, Aster
Trail storefront, product and planner routes, Morrow's fitting room, and the standalone Hearth &
Grain room. The snapshot contains browser assets and route indexes. Salesforce demo deployment
identifiers are client configuration. The build uses the demo org's anonymous messaging endpoints.

To publish, configure the repository's Pages source to **GitHub Actions** with **Private**
visibility. Run **Demo site** from the default branch. Open the deployment's **View deployment** link
to get the assigned private site URL. A Pages build can pass while live Salesforce chat fails if
the new site origin is absent from the demo org's CORS allowlist. Verify chat from the published site
before sharing that URL.

For a refresh, build the showcase with Node 24 and the Vite base `/__chat_sdk_demo_base__/` and prepare
the existing SPA route indexes. Keep the living-room index and relative assets, the font and SDK
license notices, and all Morrow image files needed by the catalog. Copy the resulting output into
demo-site/dist/ after reviewing the static artifact for credentials and internal-only files. The
snapshot omits internal brand assets and image-generation metadata. Run the staging check for both
the site root and a project subpath before opening the PR.

The staging script imports Node APIs explicitly to satisfy ESLint. If CI reports a `no-undef` error,
run `yarn lint` to catch undeclared Node globals such as `URL`. Then run both staging commands
from the Pages workflow to verify the generated site.
