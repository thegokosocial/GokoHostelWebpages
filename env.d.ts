/// <reference types="@cloudflare/workers-types" />

interface CloudflareEnv {
  ENQUIRIES: Queue<{ version: 1; id: string }>;
  ENQUIRY_MODE?: string;
  DB: D1Database;
  ASSETS: Fetcher;
  EMAIL: SendEmail;
}
