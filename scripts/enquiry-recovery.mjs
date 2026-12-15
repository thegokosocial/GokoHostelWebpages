import { execFileSync } from "node:child_process";

const [action, id, actor, reason] = process.argv.slice(2);
const run = sql => execFileSync("npx", ["wrangler", "d1", "execute", "goko-hostel-db",
  "--remote", "--command", sql], {stdio:"inherit"});

if (action === "list") {
  run(`SELECT j.id,j.recipient,j.state,j.attempts,j.updated,j.error,r.queued
       FROM enquiry_jobs j JOIN enquiry_receipts r ON j.receipt=r.id
       WHERE j.state!='sent' ORDER BY j.updated LIMIT 50`);
} else {
  const transitions = new Map([
    ["confirm-sent", ["unknown","sent"]],
    ["confirm-rejected", ["unknown","failed"]],
    ["replay", ["failed","pending"]],
  ]);
  const transition = transitions.get(action);
  if (!transition || !/^[a-f0-9]{32}$/.test(id ?? "") ||
      !/^[a-zA-Z0-9._-]{2,48}$/.test(actor ?? "") || !/^[a-zA-Z0-9._-]{3,64}$/.test(reason ?? "")) {
    throw Error("Expected list or <confirm-sent|confirm-rejected|replay> <job id> <operator> <incident reference>");
  }
  const [from,to] = transition;
  const guard = `id='${id}' AND state='${from}' AND receipt IN
    (SELECT id FROM enquiry_receipts WHERE queued=1 AND payload IS NOT NULL)`;
  // Fail closed on audit failure. Audit records intent, RETURNING confirms the transition.
  run(`INSERT INTO system_logs(timestamp,level,source,message,details)
       SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now'),'warn','enquiry-recovery',
       '${action} requested by ${actor}','${id} ${reason}' FROM enquiry_jobs WHERE ${guard};
       UPDATE enquiry_jobs SET state='${to}',updated=unixepoch(),claim=NULL,
       attempts=0,dispatched=0,due=0,error=NULL WHERE ${guard}
       RETURNING id,state;`);
}
