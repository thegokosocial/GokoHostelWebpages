import { accept, deliver, sweep, type JobEnv } from "../src/lib/enquiryJobs";

type Stage = JobEnv & { STAGING_INBOX?: string; SMOKE_KEY?: string; RECOVERY_KEY?: string };
export default {
  async scheduled(_: unknown, env: Stage) {
    if (env.RECOVERY_KEY) {
      // Intentionally drop the immediate publish to exercise the actual scheduled sweep.
      const tasks: Promise<void>[] = [];
      const result = await accept({...env, ENQUIRY_MODE:"100", ENQUIRIES:{send:async()=>{}}}, env.RECOVERY_KEY, {
        name:"Recovery probe", email:"test@example.com", phone:"0000000000",
        message:"Synthetic recovery check, no external delivery."
      }, "recovery", task=>tasks.push(task));
      await Promise.all(tasks);
      if (result !== 202) throw Error("Recovery probe failed");
      await env.DB.prepare("UPDATE enquiry_jobs SET dispatched=0 WHERE receipt=? AND state='pending'")
        .bind(env.RECOVERY_KEY).run();
      await sweep(env);
      return;
    }
    if (!env.SMOKE_KEY || !env.STAGING_INBOX) return;
    const tasks: Promise<void>[] = [];
    await accept({...env, ENQUIRY_MODE:"100"}, env.SMOKE_KEY, {
      name:"Staging Test", email:"test@example.com", phone:"0000000000",
      message:"Synthetic queue check only. No booking requested."
    }, "staging", task => tasks.push(task));
    await Promise.all(tasks);
    await sweep(env);
  },
  async queue(batch: {messages:{body:{id:string;version:1};ack():void}[]},env:Stage) {
    const target = env.STAGING_INBOX;
    for (const message of batch.messages) {
      if(message.body.version !== 1) throw Error("Unexpected message");
      // A binding round trip uses reserved non-job IDs and never touches Email.
      if (message.body.id === "binding-probe") {
        await env.ENQUIRIES.send({version:1,id:"binding-result"});
        message.ack();
        continue;
      }
      if (message.body.id === "binding-result") {
        console.log("Staging queue binding round trip passed");
        message.ack();
        continue;
      }
      if (env.RECOVERY_KEY) {
        const owned = await env.DB.prepare("SELECT id FROM enquiry_jobs WHERE id=? AND receipt=?")
          .bind(message.body.id,env.RECOVERY_KEY).first();
        if (!owned) throw Error("Unexpected recovery job");
        await deliver({...env, EMAIL: {send:async()=>({messageId:"simulation"})}},message.body.id);
        message.ack();
        continue;
      }
      if (!target) throw Error("Staging inbox is disabled");
      await deliver({...env, EMAIL: {
        send: (mail: {from:unknown;subject:string;text:string}) => env.EMAIL.send({
          from:mail.from, to:target, subject:"[STAGING TEST] "+mail.subject,
          text:"Test only. No action needed.\n\n"+mail.text
        })
      }},message.body.id);
      message.ack();
    }
  }
};
