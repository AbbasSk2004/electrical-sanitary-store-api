# Skaiki Store release runbook (historical Cloud Run)

Historical instructions for the former Cloud Run deployment. The store Cloud Run service, Cloud Build trigger and image package were removed on November 18, 2026. Use [RENDER-DEPLOYMENT.md](RENDER-DEPLOYMENT.md) for current production releases. The commands and settings below are retained as audit evidence of the former process; do not use them as the current release procedure.

## What each action does

```text
Backend code on your PC
  -> Git commit: save a local version
  -> Git push: upload that version to GitHub
  -> Run Cloud Build manually: build and publish its Docker image
  -> Deploy a Cloud Run preview: start the new code at a test URL, with 0% normal traffic
  -> Verify the preview
  -> Manage traffic manually: send 100% to the verified revision
```

GitHub stores the code. Cloud Build turns backend code into a container image. Cloud Run runs that image. A Cloud Run revision is an immutable version of the image plus its runtime configuration. Traffic routing selects which revision customers use.

The frontend is a separate repository hosted by Vercel. A backend push does not update the frontend, and a frontend push does not update Cloud Run. Check Vercel's Git settings for its connected repository and production branch before relying on automatic frontend deployment.

## Project settings

| Item | Value |
| --- | --- |
| Backend local repository | `E:\Work\Coding\system\backend` |
| Backend GitHub repository | `AbbasSk2004/store-backend` |
| Frontend local repository | `E:\Work\Coding\system\frontend` |
| Frontend GitHub repository | `AbbasSk2004/store-frontend` |
| Working branch in both repositories | `main` |
| Google Cloud project | `data-frame-462208-h3` |
| Cloud Build trigger | `d0288be3-4bfd-4534-b827-31f56a9e02c6` |
| Cloud Build trigger name | `rmgpgab-store-backend-us-central1-AbbasSk2004-store-backend-tnl` |
| Cloud Build trigger region | `global` |
| Build configuration | Repository file `cloudbuild.yaml` |
| Container repository | `gcr.io/data-frame-462208-h3/github.com/abbassk2004/store-backend` |
| Cloud Run service / region | `store-backend` / `us-central1` |
| PostgreSQL production revision at cutover | `store-backend-pg-5e9f0ad` |
| Backend production origin | `https://store-backend-1075263690538.us-central1.run.app` |
| Frontend origin | `https://skaiki-store.vercel.app` |

The live Cloud Build console was checked on November 18, 2026: this trigger is enabled with event **Manual**, region **global**, repository `AbbasSk2004/store-backend` and configuration `cloudbuild.yaml`. The local `cloudbuild.yaml` has one Docker build step and an `images` entry, which publishes the image tagged with the full commit SHA. It has no Cloud Run deploy or traffic step. Recheck the live trigger before each release; a later configuration change can change this behavior.

With this manual trigger, pushing to `main` does not start this backend build. A human running the trigger, or a separately authorized automation calling it, starts the build. GitHub Actions can still run independently according to their own workflow events. Keep production promotion manual.

## 1. Review and push the backend change yourself

Open PowerShell in the backend repository. Review the changes, then run checks relevant to the change. For an ordinary backend code change:

```powershell
Set-Location 'E:\Work\Coding\system\backend'
git status --short
git diff
npm run typecheck
npm run lint
npm test -- --runInBand
npm run build
```

Stage the specific files you intend to release. Replace the example path with your real changed files. Review the staged diff before committing:

```powershell
git add -- src/path/to/changed-file.ts
git diff --cached
git commit -m "Describe the actual change"
git push origin main
git rev-parse HEAD
```

Record the full commit SHA. Check that GitHub shows that same commit on `main`. If push is rejected because the remote has newer commits, review and integrate those commits locally before pushing; resolve any conflicts and rerun the relevant checks. Keep `.env` files, credentials, certificates and database backups out of commits; both repositories already ignore their private environment files.

The parent `system` folder is not a Git repository. Run Git commands inside `backend` or `frontend` according to which application changed.

## 2. Build that exact GitHub commit

Open [Cloud Build triggers](https://console.cloud.google.com/cloud-build/triggers?project=data-frame-462208-h3), choose the `store-backend` manual trigger, and inspect its configuration before running it:

- Event is **Manual**.
- Source repository is `AbbasSk2004/store-backend`.
- Configuration is the repository's `cloudbuild.yaml`.

Click **Run**, select the intended commit if the dialog supports it, or choose `main` after verifying its current commit. Wait for **Success** in Cloud Build History. Open the build and verify that its resolved source commit equals the SHA you recorded. Record the build ID, image URL and `sha256:` image digest from the build results. A successful build has published an image; production still runs its existing revision.

For precise commit selection, Google Cloud CLI provides this alternative. Use it from a shell where `gcloud` is already installed and authenticated, or translate the variables to Bash in Google Cloud Shell:

```powershell
$releaseProject = 'data-frame-462208-h3'
$releaseTrigger = 'd0288be3-4bfd-4534-b827-31f56a9e02c6'
$releaseCommit = (git rev-parse HEAD).Trim()
gcloud builds triggers run $releaseTrigger --project=$releaseProject --region=global --sha=$releaseCommit
```

Copy the resulting build ID and inspect the completed build:

```powershell
$releaseBuildId = 'COPY_THE_BUILD_ID'
gcloud builds describe $releaseBuildId --project=$releaseProject --region=global --format='yaml(id,status,sourceProvenance.resolvedRepoSource.commitSha,substitutions.COMMIT_SHA,results.images)'
```

Stop if the build failed, the source SHA differs, or the image digest is missing. The digest identifies the actual immutable image; prefer deploying `repository@sha256:...` rather than a mutable tag.

## 3. Deploy a preview revision with no normal traffic

Open [the Cloud Run service](https://console.cloud.google.com/run/detail/us-central1/store-backend/revisions?project=data-frame-462208-h3). Record the current revision receiving 100% traffic so you can roll back. Before creating a revision, verify that the service's deployment template uses the current PostgreSQL configuration. Cloud Run's latest template and the revision receiving production traffic can differ after a preview deployment.

Click **Edit & deploy new revision**. Set the container image to the verified digest from the build. Keep the existing PostgreSQL environment, TLS CA, secrets, service account, ingress, port and scaling configuration. For a code-only release you do not need to re-enter database credentials or upload a backup.

Preserve the current limits: request-based billing, minimum instances 0, maximum instances 1, concurrency 1, CPU 333m, memory 512 MiB and PostgreSQL pool maximum 5 with minimum idle 0. The preview and production revisions can both make database connections while preview requests are being served.

**Uncheck “Serve this revision immediately.”** Deploy, then assign a traffic tag such as `release-preview` to the new revision without allocating normal service traffic to it. The revision should be Ready and receive **0%** normal traffic. Copy the tag's URL from the Revisions tab; do not guess its hostname.

Equivalent CLI deployment, after verifying the current deployment template:

```powershell
$releaseRegion = 'us-central1'
$releaseService = 'store-backend'
$releaseSuffix = "rel-$($releaseCommit.Substring(0, 7))"
$releaseRevision = "$releaseService-$releaseSuffix"
$releaseImage = 'gcr.io/data-frame-462208-h3/github.com/abbassk2004/store-backend@sha256:COPY_THE_64_HEX_DIGEST'
gcloud run deploy $releaseService --project=$releaseProject --region=$releaseRegion --image=$releaseImage --revision-suffix=$releaseSuffix --no-traffic --tag=release-preview
gcloud run revisions describe $releaseRevision --project=$releaseProject --region=$releaseRegion --format='yaml(metadata.name,status.conditions,status.imageDigest)'
gcloud run services describe $releaseService --project=$releaseProject --region=$releaseRegion --format='yaml(status.traffic)'
```

Use a fresh suffix if the same commit needs another deployment; revision names are immutable and cannot be reused for a different configuration. Compare `status.imageDigest` with the digest you built. Confirm the old production revision still has 100% and use the `release-preview` URL returned in `status.traffic` for testing.

## 4. Verify the preview

A 0% preview still runs against the real production PostgreSQL database. Use read-only smoke checks. The existing `scripts/verify-api.mjs` creates business records and belongs on a disposable test database; do not point it at production or this preview.

```powershell
$releasePreviewUrl = 'COPY_THE_ACTUAL_RELEASE_PREVIEW_ORIGIN'
$releaseHealth = Invoke-RestMethod "$releasePreviewUrl/api/health"
if ($releaseHealth.success -ne $true -or $releaseHealth.data.status -ne 'ok' -or $releaseHealth.data.database -ne 'connected') {
    throw 'Preview database readiness check failed'
}
$releaseCatalogResponse = Invoke-WebRequest "$releasePreviewUrl/api/public/products?page=1&limit=1"
if ($releaseCatalogResponse.StatusCode -ne 200) { throw 'Preview catalog check failed' }
$releaseCorsResponse = Invoke-WebRequest "$releasePreviewUrl/api/health" -Headers @{Origin='https://skaiki-store.vercel.app'}
if ($releaseCorsResponse.Headers['Access-Control-Allow-Origin'] -ne 'https://skaiki-store.vercel.app') {
    throw 'Preview frontend CORS check failed'
}
```

The health handler performs a real database query but currently reports a degraded database in the response body while still returning HTTP 200. The body checks above therefore matter.

Also check the actual feature changed, review Cloud Run logs for startup/runtime errors, and confirm catalog pages, images, authentication and protected report reads as appropriate. Authentication on a revision's tag URL can have different cookie behavior; keep the established origin/cookie settings and verify them explicitly. Use a disposable database for tests that create sales, purchases, returns or stock adjustments. Promote only when the relevant checks pass.

If a future release changes the Prisma database schema, create a separate reviewed PostgreSQL migration and recovery plan before promotion. Ordinary image deployment does not run schema migrations. The MySQL-to-PostgreSQL cutover is already complete and should not be repeated for normal code releases.

## 5. Promote manually and verify production

In Cloud Run **Revisions → Manage traffic**, choose the exact verified new revision, set it to **100%**, and set the previous revision to **0%**. Save. Avoid choosing a floating “latest” target; the verified revision name should stay pinned.

CLI alternative:

```powershell
gcloud run services update-traffic $releaseService --project=$releaseProject --region=$releaseRegion --to-revisions="$releaseRevision=100"
gcloud run services describe $releaseService --project=$releaseProject --region=$releaseRegion --format='yaml(status.traffic)'
$releaseProductionUrl = 'https://store-backend-1075263690538.us-central1.run.app'
$releaseProductionHealth = Invoke-RestMethod "$releaseProductionUrl/api/health"
if ($releaseProductionHealth.success -ne $true -or $releaseProductionHealth.data.status -ne 'ok' -or $releaseProductionHealth.data.database -ne 'connected') {
    throw 'Production database readiness check failed'
}
```

Check `https://skaiki-store.vercel.app` and the changed feature, then review production errors. Record the release commit, build ID, digest, revision name, smoke results and previous PostgreSQL revision. The stable backend URL and frontend API URL stay the same when traffic moves between revisions.

## Roll back a code release

In **Manage traffic**, put 100% back on the previous working PostgreSQL revision recorded before deployment. Or:

```powershell
$releasePreviousRevision = 'COPY_THE_PREVIOUS_WORKING_POSTGRESQL_REVISION'
gcloud run services update-traffic $releaseService --project=$releaseProject --region=$releaseRegion --to-revisions="$releasePreviousRevision=100"
```

This rolls back application code/configuration, not database writes or schema changes. After deleting the application's old MySQL `store_db`, old MySQL revisions are not valid rollback targets. Keep a known working PostgreSQL revision available. The shared Aiven MySQL service and its unrelated databases are separate from this application's retirement.

## If only the frontend changed

Review and commit/push from `E:\Work\Coding\system\frontend` to `AbbasSk2004/store-frontend`. Check Vercel **Settings → Git** for the connected repository and production branch. If automatic Git deployments are enabled, the push to that production branch starts the Vercel deployment; review its build result and test the published site. Cloud Run requires no release for a frontend-only change.

Keep the production `NEXT_PUBLIC_API_URL` at `https://store-backend-1075263690538.us-central1.run.app` and `NEXT_PUBLIC_SITE_URL` at `https://skaiki-store.vercel.app`. These public variables are embedded when Next.js builds; an intended change requires a fresh build. For a coordinated release, publish backward-compatible backend support first, then the frontend that uses it.

## Official command references

- [Run a manual Cloud Build trigger](https://docs.cloud.google.com/sdk/gcloud/reference/builds/triggers/run)
- [Deploy a Cloud Run container image](https://docs.cloud.google.com/sdk/gcloud/reference/run/deploy)
- [Manage traffic and roll back](https://docs.cloud.google.com/sdk/gcloud/reference/run/services/update-traffic)
- [Cloud Run traffic tags and preview revisions](https://docs.cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration)
