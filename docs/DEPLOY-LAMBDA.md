# Deploying the API to AWS Lambda

The Express server runs unchanged on Lambda, using the [AWS Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter). The adapter starts `run.sh`, waits for `/api/health` to answer, then passes each request from the function URL to Express on port 8080.

Locally nothing changes: `npm run dev` still starts the server with nodemon on port 5001.

## 1. Before the first deploy

1. **Apply database migrations.** Lambda doesn't include the Prisma CLI, so run them from your machine, pointing at the production database:
   ```sh
   cd server
   DATABASE_URL='<production connection string>' npx prisma migrate deploy
   ```
   `migrate deploy` only applies new migrations; it never resets data.
2. **Create an execution role** for the function. Lambda can create one for you; then add a policy so the function can use the photo bucket:
   - `s3:PutObject` and `s3:GetObject` on `arn:aws:s3:::<your-bucket>/*`. These are needed for upload permissions and photo links.
   - Optional: `s3:ListBucket` on `arn:aws:s3:::<your-bucket>`. With it, S3 answers "not found" instead of "access denied" for missing photos.

   The role replaces access keys: **don't** put `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` in the function's settings.

## 2. Build the package

```sh
cd server
npm run build:lambda
```

This creates `server/lambda.zip` and prints its size: about 32 MB zipped and 97 MB unzipped, under Lambda's 50 MB upload and 250 MB unzipped limits.

The zip contains `src/`, `run.sh`, `package.json`, the production dependencies and the generated Prisma client. It leaves out `.env`, `scripts/`, the Prisma schema, migrations and CLI, dev dependencies, and anything git ignores. Prisma 7 runs its query engine as WebAssembly, so a zip built on a Mac runs on Linux arm64.

## 3. Create the function (AWS console, region us-east-2)

**Lambda → Create function → Author from scratch**

| Setting | Value |
| --- | --- |
| Runtime | **Node.js 24.x** |
| Architecture | **arm64** |
| Execution role | the role from step 1 |

Then:

- **Code → Upload from → .zip file:** choose `server/lambda.zip`.
- **Code → Runtime settings → Edit → Handler:** `run.sh`
- **Configuration → General configuration → Edit:**
  - Memory: **512 MB**
  - Timeout: **60 seconds** (an Explore reply can take up to about 55 seconds when Claude checks the weather or looks up places)
- **Code → Layers → Add a layer → Specify an ARN:**
  ```
  arn:aws:lambda:us-east-2:753240598075:layer:LambdaAdapterLayerArm64:30
  ```
  Version 30 is the current one listed in the adapter's README. The console reports an error if a version doesn't exist; if so, check the README for the latest number. Use the **Arm64** layer; the X86 layer won't run on arm64.

## 4. Environment variables

**Configuration → Environment variables → Edit.** Never commit real values. The secret ones are encrypted at rest by Lambda, but anyone with access to the function in the console can read them.

### Lambda Web Adapter

| Name | Value | Secret |
| --- | --- | --- |
| `AWS_LAMBDA_EXEC_WRAPPER` | `/opt/bootstrap` | no |
| `PORT` | `8080` | no |
| `AWS_LWA_READINESS_CHECK_PATH` | `/api/health` | no |

`PORT` is used by both Express and the adapter. The adapter's own `AWS_LWA_PORT` defaults to 8080 and falls back to `PORT`, so it doesn't need setting.

### Required by the app

| Name | Value | Secret |
| --- | --- | --- |
| `DATABASE_URL` | Postgres connection string, e.g. Neon's **pooled** connection string with `sslmode=require` | **yes** |
| `JWT_SECRET` | long random string (e.g. `openssl rand -base64 48`) | **yes** |
| `ANTHROPIC_API_KEY` | your Anthropic API key | **yes** |
| `S3_BUCKET` | photo bucket name | no |
| `CLIENT_ORIGIN` | your website's address, e.g. `https://nomads.example`. Comma-separate several, no trailing slash | no |
| `TRUST_PROXY` | `1` | no |
| `APP_URL` | your website's address, e.g. `https://nomads.example`, no trailing slash. Used for links and the logo in emails; defaults to the first `CLIENT_ORIGIN` | no |
| `EMAIL_USER` | the Gmail address emails are sent from | no |
| `EMAIL_APP_PASSWORD` | a Google **app password** for that account (needs 2-Step Verification), not the account password | **yes** |
| `EMAIL_FROM_NAME` | sender name, e.g. `Nomads` | no |

- **Email:** without `EMAIL_USER` and `EMAIL_APP_PASSWORD` nothing is sent, and confirmation links only appear in the CloudWatch logs, so new users can't confirm their email. Gmail allows about 500 emails a day from a personal account.
- **`AWS_REGION`:** don't add it. Lambda sets it automatically to the function's region (us-east-2), and the console won't accept it. The bucket must be in the same region.
- **`TRUST_PROXY=1`:** a function URL adds the visitor's real IP as the **last** `X-Forwarded-For` entry; earlier entries come from the visitor and can be faked. `1` trusts exactly that last hop, so per-IP limits see the real address.
  - Without it, every request looks like it comes from the adapter, and per-IP limits apply to everyone together.
  - If you later put CloudFront in front of the function URL, use `2`.

### Optional

| Name | Default | Secret |
| --- | --- | --- |
| `NODE_ENV` | (unset); set `production` | no |
| `DB_POOL_MAX` | `3`: database connections per running instance | no |
| `LIMITS_HASH_SECRET` | uses `JWT_SECRET`: key for hashing IPs and emails in usage counters | **yes** |
| `LIMIT_EXPLORE_PER_USER_PER_DAY` | `30` | no |
| `LIMIT_EXPLORE_TOTAL_PER_DAY` | `150` | no |
| `LIMIT_FAILED_LOGINS_PER_EMAIL_IP_PER_15_MIN` | `10` | no |
| `LIMIT_FAILED_LOGINS_PER_IP_PER_15_MIN` | `50` | no |
| `LIMIT_SIGNUPS_PER_IP_PER_HOUR` | `5` | no |
| `LIMIT_SIGNUPS_TOTAL_PER_DAY` | `50` | no |
| `LIMIT_PHOTO_UPLOADS_PER_USER_PER_DAY` | `200` | no |
| `LIMIT_PLACE_LOOKUPS_PER_USER_PER_DAY` | `300` | no |
| `LIMIT_SHARED_TRIP_VIEWS_PER_IP_PER_HOUR` | `300` | no |
| `LIMIT_VERIFY_EMAILS_PER_USER_PER_HOUR` | `3`: confirmation emails per user (signup and resends) | no |
| `LIMIT_VERIFY_EMAILS_TOTAL_PER_DAY` | `80`: confirmation emails for the whole app | no |

**Don't set:** `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` or `AWS_REGION`, for the reasons above.

**Database connections:** each running instance opens up to `DB_POOL_MAX` connections. To cap the total, set **Configuration → Concurrency → Reserved concurrency** so that concurrency × `DB_POOL_MAX` stays within your database's connection limit.

## 5. Function URL

**Configuration → Function URL → Create function URL**

| Setting | Value |
| --- | --- |
| Auth type | **NONE**. The app does its own sign-in with tokens. |
| Invoke mode | **BUFFERED** (the default) |
| Configure cross-origin resource sharing (CORS) | **Leave off** |

**CORS must stay off on the function URL.** Express already sends the CORS headers, using `CLIENT_ORIGIN`. Turning on function-URL CORS as well adds a second set of headers, and browsers reject responses with conflicting CORS headers.

## 6. Check it and connect the website

1. Open `https://<your-function-url>/api/health`. It should show `{"status":"ok"}`.
2. Build the website with the API address:
   ```sh
   cd client
   VITE_API_URL='https://<your-function-url>/api' npm run build
   ```
3. Add the website's address to the **S3 bucket's CORS rules**, allowing `POST`, so browsers can upload photos directly.
4. Make sure `CLIENT_ORIGIN` matches the website's address exactly.

## Updating

Run `npm run build:lambda` again, then **Code → Upload from → .zip file**. If there are new migrations, run `npx prisma migrate deploy` against the production database first.

## Troubleshooting (CloudWatch logs)

- **"Missing required environment variable(s): …":** add the named setting.
- **The function times out on start, or the adapter keeps waiting for readiness:** check that `PORT=8080`, `AWS_LWA_READINESS_CHECK_PATH=/api/health` and `AWS_LAMBDA_EXEC_WRAPPER=/opt/bootstrap` are set, and that the handler is `run.sh`.
- **Photo uploads fail with "access denied":** the execution role is missing `s3:PutObject` or `s3:GetObject` on the bucket.
- **The browser reports CORS errors:** check `CLIENT_ORIGIN`, check that function-URL CORS is off, and check the bucket's CORS rules for uploads.
