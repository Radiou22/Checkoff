FROM node:24-alpine AS workspace
WORKDIR /app
RUN npm install --global pnpm@12.15.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/articles/package.json apps/articles/
COPY apps/front/package.json apps/front/
COPY apps/job-runner/package.json apps/job-runner/
COPY apps/payment/package.json apps/payment/
COPY apps/receipt/package.json apps/receipt/
COPY apps/stock/package.json apps/stock/
COPY apps/users/package.json apps/users/
COPY packages/contracts/package.json packages/contracts/
COPY packages/eslint/package.json packages/eslint/
COPY packages/infra/package.json packages/infra/
COPY packages/service/package.json packages/service/
COPY packages/testing/package.json packages/testing/
COPY packages/tsconfig/package.json packages/tsconfig/
RUN pnpm install --frozen-lockfile
COPY apps apps
COPY packages packages
COPY scripts scripts
COPY infra/db/002-openfoodfacts.sql infra/db/003-store-settings.sql infra/db/004-product-photos.sql \
     infra/db/005-service-boundaries.sql infra/db/006-payment-references.sql \
     infra/db/007-article-deletion.sql infra/db/008-card-payments.sql \
     infra/db/009-checkout-resumption.sql infra/db/010-checkout-attempt.sql \
     infra/db/011-closing-reports.sql infra/db/012-register-closings.sql infra/db/013-loyalty-cards.sql \
     infra/db/014-weighed-articles.sql infra/db/015-account-management.sql \
     infra/db/016-store-roles.sql infra/db/
RUN pnpm build

FROM workspace AS server
ENV NODE_ENV=production
RUN mkdir /app/coverage-v8 && chown node:node /app/coverage-v8
USER node
CMD ["node", "apps/api/dist/main.js"]

FROM caddy:2-alpine AS front
COPY --from=workspace /app/apps/front/dist /srv
COPY apps/front/Caddyfile /etc/caddy/Caddyfile
