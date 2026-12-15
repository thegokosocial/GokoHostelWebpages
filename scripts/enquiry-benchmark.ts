import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { accept, type JobEnv } from "../src/lib/enquiryJobs";
import { sendRecipient } from "../src/lib/enquiryMail";

async function benchmark() {
  const runtime = new Miniflare({ modules:true, script:"export default {}", d1Databases:["DB"] });
  try {
    const DB = await runtime.getD1Database("DB");
    const sql = readFileSync("migrations/0096_enquiry_outbox.sql","utf8");
    for (const statement of sql.trim().split(/;\n(?=CREATE)/)) await DB.prepare(statement).run();
    const payload = {name:"Test guest",email:"test@example.com",phone:"0000000000",message:"Synthetic benchmark"};
    for (const delay of [0, 50, 200]) {
      const env = {
        DB, ENQUIRY_MODE:"100", ENQUIRIES:{send:async()=>{}},
        EMAIL:{send:async()=>{if(delay) await new Promise(resolve=>setTimeout(resolve,delay));}}
      } as JobEnv;
      const legacy:number[] = [], queued:number[] = [];
      for(let i=0;i<33;i++) {
        const start = performance.now();
        await sendRecipient(env.EMAIL,payload,"staff");
        await sendRecipient(env.EMAIL,payload,"guest");
        const split = performance.now();
        const tasks:Promise<void>[] = [];
        const status = await accept(env,crypto.randomUUID(),payload,crypto.randomUUID(),task=>tasks.push(task));
        const end = performance.now();
        if(status!==202) throw Error("Unexpected acceptance result");
        await Promise.all(tasks);
        if(i>=3) {
          legacy.push(split-start);
          queued.push(end-split);
        }
      }
      const p95 = (ms:number[])=>ms.sort((a,b)=>a-b)[Math.ceil(ms.length*.95)-1].toFixed(2);
      console.log({simulatedSendMs:delay, samples:legacy.length, legacyP95:p95(legacy),queuedP95:p95(queued)});
    }
  } finally { await runtime.dispose(); }
}
void benchmark();
