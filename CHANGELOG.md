# Changelog

## 0.1.0-alpha.2

## 0.1.0-alpha.1

- Bring along the config plugins a mounted app uses: a plugin that lists itself on the app's config, as `withLocalization` does, is applied to the monolith's config once instead of its options being refused; and an app's config function is passed `mount`, the app's own folders ([#9](https://github.com/fairgarden/monolith/pull/9))
- Each app is told what the apps mounted beside it say about themselves — `MONOLITH_APPS`, each one's mount and the `fairgarden` part of its package.json — so they can wire themselves to one another, an identity service enrolling the apps that sign in with it ([#3](https://github.com/fairgarden/monolith/pull/3))
- Deploys to Vercel: an app's `public/` assets are real files while `next build` runs, so they are no longer copied as broken links ([#1](https://github.com/fairgarden/monolith/pull/1))
- Update dependencies, among them `@babel/parser` 8, which needs Node 22.18 or later ([#5](https://github.com/fairgarden/monolith/pull/5))
- Don't install a second workspace before `pnpm run` inside a distribution ([#6](https://github.com/fairgarden/monolith/pull/6))
- Commit a deduped `pnpm-lock.yaml`, so CI and releases install exactly what was resolved ([#7](https://github.com/fairgarden/monolith/pull/7))
- An app with both a Pages Router and an App Router API has each `/api` path in its config mounted where a route can answer it, the App Router's when both could, so a tenant segment's `/api/:path*` rewrite reaches `app/api/[tenant]/`; and `MONOLITH_APPS` says which apps have a tenant segment (`tenant`), whose tenant comes after their mount on a preview ([#8](https://github.com/fairgarden/monolith/pull/8))
- Build the docs on `@fairgarden/design` 0.1.0-alpha.4 ([#10](https://github.com/fairgarden/monolith/pull/10))

## 0.1.0-alpha.0
