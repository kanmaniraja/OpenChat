// Prisma 7 CLI configuration.
//
// Prisma 7 moved the datasource URL out of schema.prisma: CLI commands
// (db push, migrate, studio) read the connection string from here instead.
// The runtime client gets its connection via the driver adapter in src/db.ts.
//
// `process.env.DATABASE_URL` is used (instead of Prisma's env() helper) so that
// schema-only commands like `prisma generate` work before a .env file exists.
import "dotenv/config";

export default {
  schema: "prisma/schema.prisma",
  datasource: {
    url: process.env.DATABASE_URL,
  },
} satisfies import("prisma/config").PrismaConfig.InputConfig;
