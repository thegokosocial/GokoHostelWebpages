import { NextRequest } from "next/server";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { POST } from "@/app/api/cron/enquiry-alert/route";

const mocks = vi.hoisted(()=>({push:vi.fn(),count:vi.fn()}));
vi.mock("@/lib/pushNotify",()=>({sendPushToRoles:mocks.push}));
vi.mock("@opennextjs/cloudflare",()=>({getCloudflareContext:()=>({
  env:{DB:{prepare:()=>({bind:()=>({first:mocks.count})})}}
})}));
const request = (authorization="Bearer fixture")=>new NextRequest("https://example.com/api/cron/enquiry-alert",{
  method:"POST",headers:{authorization}
});
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET","fixture");
});
afterEach(()=>{vi.unstubAllEnvs();});
it("rejects untrusted callers before reading jobs",async()=>{
  expect((await POST(request("Bearer bad"))).status).toBe(401);
  expect(mocks.count).not.toHaveBeenCalled();
});
it("does not notify for healthy queues",async()=>{
  mocks.count.mockResolvedValue(0);
  expect((await POST(request())).status).toBe(200);
  expect(mocks.push).not.toHaveBeenCalled();
});
it.each([[0,503],[1,200]])("reports %i push acceptances",async(delivered,status)=>{
  mocks.count.mockResolvedValue(2);
  mocks.push.mockResolvedValue({delivered});
  expect((await POST(request())).status).toBe(status);
  expect(mocks.push).toHaveBeenCalledWith(expect.objectContaining({
    notificationType:"operations.enquiry_delivery",body:expect.stringContaining("2 email")
  }),["admin"]);
});
