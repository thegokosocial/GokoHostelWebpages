CREATE TABLE enquiry_receipts (
  id TEXT PRIMARY KEY NOT NULL,
  digest TEXT NOT NULL,
  payload TEXT,
  queued INTEGER NOT NULL,
  source_hash TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX enquiry_source ON enquiry_receipts(source_hash, created);
CREATE INDEX enquiry_age ON enquiry_receipts(created);
CREATE TABLE enquiry_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  receipt TEXT NOT NULL REFERENCES enquiry_receipts(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL CHECK(recipient IN ('staff','guest')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','sent','unknown','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  due INTEGER NOT NULL DEFAULT 0,
  dispatched INTEGER NOT NULL DEFAULT 0,
  claim TEXT,
  updated INTEGER NOT NULL,
  error TEXT,
  UNIQUE(receipt,recipient)
);
CREATE INDEX enquiry_due ON enquiry_jobs(state,due);
CREATE TRIGGER enquiry_pair AFTER INSERT ON enquiry_receipts BEGIN
  INSERT INTO enquiry_jobs(id,receipt,recipient,updated) VALUES
    (lower(hex(randomblob(16))),NEW.id,'staff',NEW.created),
    (lower(hex(randomblob(16))),NEW.id,'guest',NEW.created);
END;
