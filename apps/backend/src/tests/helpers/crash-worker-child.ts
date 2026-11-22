import "dotenv/config";
import { connectMongo } from "../../lib/mongodb.js";
import { LifecycleRecoveryTask } from "../../models/LifecycleRecoveryTask.js";
import { processRecoveryTasks } from "../../services/lifecycle-reconciliation.js";

async function main() {
  await connectMongo();

  const targetTaskId = process.argv[2];
  if (!targetTaskId) {
    console.error("Missing targetTaskId argument");
    process.exit(1);
  }

  // Poll for the target task and claim it
  const now = new Date();
  const workerId = `WRK-CHILD-${process.pid}`;

  const claimed = await LifecycleRecoveryTask.findOneAndUpdate(
    {
      taskId: targetTaskId,
      status: "PENDING",
    },
    {
      $set: {
        status: "PROCESSING",
        lockedAt: now,
        lockedBy: workerId,
      },
    },
    { returnDocument: "after" },
  );

  if (!claimed) {
    console.error("Failed to claim target task in child process");
    process.exit(2);
  }

  // Notify parent process that lease is locked and processing is in-flight
  if (process.send) {
    process.send({
      event: "LEASE_ACQUIRED",
      taskId: targetTaskId,
      workerId,
      pid: process.pid,
    });
  }

  // Hang indefinitely until killed by SIGKILL from parent
  await new Promise(() => {});
}

main().catch((err) => {
  console.error("Error in crash worker child:", err);
  process.exit(1);
});
