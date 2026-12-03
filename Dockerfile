FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
COPY prisma ./prisma/
RUN npm ci
COPY . .
RUN npx prisma generate
# Cap the heap so `nest build` does not run out of memory on small builders.
RUN NODE_OPTIONS=--max-old-space-size=3072 npm run build

FROM node:20-alpine
WORKDIR /app
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/scripts ./scripts

ENV NODE_ENV=production
EXPOSE 3001
# Apply pending migrations, then start. `migrate deploy` is a no-op when the
# schema is already current.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main.js"]
