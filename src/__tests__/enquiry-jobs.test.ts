import { beforeAll, afterAll, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { NextRequest } from "next/server";
import { deliver, sweep, type JobEnv } from "@/lib/enquiryJobs";
import { POST } from "@/app/api/booking-enquiry/route";

const context = vi.hoisted(()=>vi.fn());
vi.mock("@opennextjs/cloudflare",()=>({getCloudflareContext:context}));
let runtime: Miniflare;
let env: JobEnv;
const send = vi.fn();
const publish = vi.fn();
const tasks: Promise<void>[] = [];
const key = crypto.randomUUID();
const submit = (name="Guest")=>POST(new NextRequest("https://example.org/api/booking-enquiry",{
  method:"POST",headers:{"Idempotency-Key":key},
  body:JSON.stringify({name,phone:"987654321",email:"test@example.com",message:"Test availability"})
}));
beforeAll(async()=>{
  runtime = new Miniflare({modules:true,script:"export default {}",d1Databases:["DB"]});
  const DB = await runtime.getD1Database("DB");
  const sql = readFileSync("migrations/0096_enquiry_outbox.sql","utf8");
  for (const stmt of sql.trim().split(/;\n(?=CREATE)/)) await DB.prepare(stmt).run();
  env = {DB,EMAIL:{send},ENQUIRIES:{send:publish},ENQUIRY_MODE:"100"} as JobEnv;
});
afterAll(async()=>runtime.dispose());
beforeEach(async()=>{
  await env.DB.prepare("DELETE FROM enquiry_receipts").run();
  env.ENQUIRY_MODE="100";
  publish.mockReset();
  send.mockReset();
  context.mockReturnValue({env,ctx:{waitUntil:(p:Promise<void>)=>tasks.push(p)}});
});
it("retains routing across rollback and protects recipient claims",async()=>{
  expect((await submit()).status).toBe(202);
  await Promise.all(tasks);
  env.ENQUIRY_MODE="drain";
  expect((await submit()).status).toBe(202);
  expect((await submit("Changed")).status).toBe(409);
  await Promise.all(tasks);
  expect(publish).toHaveBeenCalledTimes(2);
  for(const [job] of publish.mock.calls) await Promise.all([deliver(env,job.id),deliver(env,job.id)]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(new Set(send.mock.calls.map(([m])=>m.to)).size).toBe(2);
});
it("recovers missed publishes and isolates uncertain outcomes",async()=>{
  publish.mockRejectedValueOnce(Error("offline"));
  await submit();
  await Promise.all(tasks);
  await env.DB.prepare("UPDATE enquiry_jobs SET dispatched=0").run();
  publish.mockClear();
  await sweep(env);
  expect(publish).toHaveBeenCalledTimes(2);
  send.mockRejectedValueOnce(Error("timeout"));
  const id=publish.mock.calls[0][0].id;
  await deliver(env,id);
  await deliver(env,id);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await env.DB.prepare("SELECT state FROM enquiry_jobs WHERE id=?").bind(id).first("state")).toBe("unknown");
});
it("retries a definite rate rejection without sending before due",async()=>{
  await submit();
  await Promise.all(tasks);
  send.mockRejectedValueOnce({status:429});
  const id=publish.mock.calls[0][0].id;
  await deliver(env,id);
  expect(publish.mock.calls.at(-1)?.[1]).toEqual({delaySeconds:60});
  await deliver(env,id);
  expect(send).toHaveBeenCalledTimes(1);
});
it("sends inline only once in drain mode",async()=>{
  env.ENQUIRY_MODE="drain";
  expect((await submit()).status).toBe(200);
  expect((await submit()).status).toBe(200);
  expect(send).toHaveBeenCalledTimes(2);
  expect(publish).not.toHaveBeenCalled();
});
