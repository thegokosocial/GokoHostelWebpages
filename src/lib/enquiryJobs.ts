import type { BookingEnquiryPayload } from "./bookingEnquiry";
import { sendRecipient } from "./enquiryMail";

interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(column?: string): Promise<T | null>;
  all<T>(): Promise<{results:T[]}>;
  run(): Promise<unknown>;
}
export type JobEnv = {
  DB: { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<unknown> };
  EMAIL: CloudflareEnv["EMAIL"];
  ENQUIRIES: { send(body: { version: 1; id: string }, options?: { delaySeconds: number }): Promise<void> };
  ENQUIRY_MODE?: string;
};
type Job = { id: string; recipient: "staff" | "guest"; state: string; attempts: number };
const now = () => Math.floor(Date.now()/1000);
const day = 86400;
async function hash(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
}

async function publish(env: JobEnv, id: string, delaySeconds = 0) {
  const time = now();
  const reserved = await env.DB.prepare(
    "UPDATE enquiry_jobs SET dispatched=? WHERE id=? AND state='pending' AND dispatched<=? RETURNING id"
  ).bind(time + delaySeconds + 300,id,time).first();
  if (!reserved) return;
  try {
    await env.ENQUIRIES.send({version:1,id}, {delaySeconds});
  } catch {
    console.error("enquiry publish failed", id);
    // Leave the reservation in place. The next eligible sweep recovers it.
  }
}

export async function deliver(env: JobEnv, id: string, queued = true) {
  const token = crypto.randomUUID();
  const job = await env.DB.prepare(`UPDATE enquiry_jobs SET state='sending', claim=?, updated=?, attempts=attempts+1
    WHERE id=? AND state='pending' AND due<=? AND receipt IN
    (SELECT id FROM enquiry_receipts WHERE queued=? AND payload IS NOT NULL)
    RETURNING recipient,attempts,receipt`).bind(token,now(),id,now(),Number(queued)).first<Job & {receipt:string}>();
  if (!job) return;
  const payload = await env.DB.prepare("SELECT payload FROM enquiry_receipts WHERE id=?").bind(job.receipt).first<string>("payload");
  if (!payload) throw Error("Missing enquiry payload");
  let state = "sent";
  let delay = 0;
  try {
    if (!env.EMAIL?.send) throw { status: 503, unavailable: true };
    await sendRecipient(env.EMAIL,JSON.parse(payload),job.recipient);
  } catch (error) {
    const status = (error as {status?:number})?.status;
    const retryable = status === 429 || (error as {unavailable?:boolean})?.unavailable;
    if (retryable && job.attempts < 4) {
      state = "pending";
      delay = [60,300,1800][job.attempts-1];
    } else {
      state = retryable || [400,401,403,422].includes(status ?? 0) ? "failed" : "unknown";
      console.error("enquiry requires review",id,state);
    }
  }
  const saved = await env.DB.prepare(`UPDATE enquiry_jobs SET state=?,updated=?,due=?,dispatched=0,claim=NULL,error=?
    WHERE id=? AND state='sending' AND claim=? RETURNING id`)
    .bind(state,now(),now()+delay,state==="sent"?null:state,id,token).first();
  if (saved && delay && queued) await publish(env,id,delay);
}

export async function accept(env: JobEnv, key: string, data: BookingEnquiryPayload, ip: string,
  defer: (task: Promise<void>) => void) {
  const payload = JSON.stringify(data);
  const time = now();
  const [digest,source] = await Promise.all([hash(payload), hash(ip+"-"+Math.floor(time/day))]);
  const percent = Number(env.ENQUIRY_MODE);
  const queued = [10,50,100].includes(percent) && parseInt(key.slice(0,8),16)/2**32 < percent/100;
  if (env.ENQUIRY_MODE !== "paused") {
    await env.DB.prepare(`INSERT INTO enquiry_receipts(id,digest,payload,queued,source_hash,created)
      SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM enquiry_receipts WHERE source_hash=? AND created>?)<5
      ON CONFLICT(id) DO NOTHING`).bind(key,digest,payload,Number(queued),source,time,source,time-600).run();
  }
  const receipt = await env.DB.prepare("SELECT digest,queued FROM enquiry_receipts WHERE id=?").bind(key)
    .first<{digest:string;queued:number}>();
  if (!receipt) return env.ENQUIRY_MODE==="paused" ? 503 : 429;
  if (receipt.digest !== digest) return 409;
  if (env.ENQUIRY_MODE==="paused") return 202;
  const jobs = () => env.DB.prepare("SELECT id,state FROM enquiry_jobs WHERE receipt=?").bind(key).all<Job>();
  const rows = (await jobs()).results;
  if (rows.length !== 2) throw Error("Invalid enquiry job count");
  if (receipt.queued) {
    defer(Promise.all(rows.filter(j=>j.state==="pending").map(j=>publish(env,j.id))).then(()=>{}));
    return 202;
  }
  await Promise.all(rows.filter(j=>j.state==="pending").map(j=>deliver(env,j.id,false)));
  const states = (await jobs()).results.map(j=>j.state);
  return states.every(s=>s==="sent") ? 200 : states.includes("sending") ? 202 : 503;
}

export async function sweep(env: JobEnv) {
  const time = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE enquiry_jobs SET state='unknown',error='expired',updated=? WHERE state='sending' AND updated<=?").bind(time,time-120),
    env.DB.prepare(`UPDATE enquiry_receipts SET payload=NULL WHERE created<? AND payload IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM enquiry_jobs WHERE receipt=enquiry_receipts.id AND state!='sent')`).bind(time-7*day),
    env.DB.prepare("DELETE FROM enquiry_receipts WHERE created<? AND payload IS NULL").bind(time-30*day)
  ]);
  const issues = await env.DB.prepare(`SELECT count(*) n FROM enquiry_jobs WHERE state IN ('unknown','failed')
    OR (state='pending' AND due<=? AND updated<?)`).bind(time,time-600).first<number>("n");
  if (issues) console.error("enquiry jobs require review",issues);
  const pending = await env.DB.prepare(`SELECT j.id FROM enquiry_jobs j JOIN enquiry_receipts r ON j.receipt=r.id
    WHERE r.queued=1 AND j.state='pending' AND j.due<=? AND j.dispatched<=? ORDER BY j.due LIMIT 15`)
    .bind(time,time).all<{id:string}>();
  await Promise.all(pending.results.map(row=>publish(env,row.id)));
}
