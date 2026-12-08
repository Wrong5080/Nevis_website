# Vercel project guidance

## Project
- GitHub repository: Wrong5080/Nevis_website
- Vercel project: nevis_website
- Deployments must target the existing Vercel project; do not create duplicate projects.
- The application backend lives in `html/`. Keep the root `vercel.json` and its service configuration aligned with that directory.

## Deployment workflow
- Before deploying, inspect the latest deployment logs and verify the current Git commit.
- Prefer a clean production build; do not reuse a failed deployment as proof of success.
- Confirm the deployment reaches `Ready` and smoke-test the public routes and API before reporting success.
- Do not repeatedly retry when Vercel reports a usage or deployment-rate limit. Report the limit and wait for its reset or use an approved alternative host.

## Secrets and environment
- Never commit real credentials, connection strings, JWT secrets, email passwords, or populated env files.
- Use Vercel Environment Variables for secrets. Required runtime configuration includes `MONGO_URI`, `JWT_SECRET`, and `JWT_REFRESH_SECRET`.
- Keep access and refresh JWT secrets distinct and generated with a cryptographically secure random generator.
- Add email configuration only when email delivery is configured. Set `SITE_URL` to the verified production origin.
- If a credential has appeared in a screenshot, log, commit, or public file, rotate it before use.

## Repository hygiene
- Keep generated output, local dependencies, and local environment files out of deployments unless explicitly required.
- Preserve the root `.vercelignore` exclusion for the duplicate `Nevis Website/` directory unless the project structure is deliberately changed and deployment configuration is updated accordingly.
